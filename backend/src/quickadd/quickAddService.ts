import type { BackendObservability } from "../diagnostics/backendObservability.js";
import { resolveDueInstant } from "../domain/time.js";
import type { CollaboratorRepository } from "../repositories/collaboratorRepository.js";
import type { ProjectRepository, TodoistProject } from "../repositories/projectRepository.js";
import type { TaskRepository } from "../repositories/taskRepository.js";
import { evaluateDraft } from "./quickAddPolicy.js";
import type { Classification, Extraction, Option, TaskClassifier, TaskExtractor } from "./quickAddTypes.js";

const RECENT_EXAMPLES = 100;
const MAX_OPTIONS = 255;
const OWNER_OPTION_NAME = "me, the person dictating";

export interface QuickAddAssignee {
  id: string;
  displayName: string;
  isCurrentUser: boolean;
}

export interface QuickAddDraftResponse {
  status: "ready" | "review";
  draft: {
    title: string;
    dueDatetime: string | null;
    durationMinutes: number | null;
    recurrencePreset: Extraction["recurrencePreset"];
    projectId: string | null;
    projectName: string | null;
    assignee: QuickAddAssignee | null;
    timeZone: string;
  };
}

export class QuickAddUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "quick_add_unavailable";
  constructor(message = "Quick add is unavailable") {
    super(message);
    this.name = "QuickAddUnavailableError";
  }
}

export interface QuickAddServiceDeps {
  extractor: TaskExtractor;
  classifier: TaskClassifier;
  tasks: Pick<TaskRepository, "listRecentExamples">;
  projects: Pick<ProjectRepository, "listActive">;
  collaborators: Pick<CollaboratorRepository, "listActiveForProject" | "isActiveMember">;
  ownerId: string;
  timeoutMs: number;
  observability: Pick<BackendObservability, "captureException">;
  now?: () => Date;
}

/** Drafts a task from one dictated sentence: Gemini extraction + Decision 1 in parallel, then the policy. */
export class QuickAddService {
  constructor(private readonly deps: QuickAddServiceDeps) {}

  async draft(request: { text: string; timeZone: string; requestId: string }): Promise<{ response: QuickAddDraftResponse; log: Record<string, unknown> }> {
    const { deps } = this;
    const now = deps.now?.() ?? new Date();
    const local = localParts(now, request.timeZone);
    const projects = deps.projects.listActive().slice(0, MAX_OPTIONS);
    const collaboratorNames = this.collaboratorNames(projects);
    const assignees: Option[] = [
      { id: deps.ownerId, name: OWNER_OPTION_NAME },
      ...[...collaboratorNames].map(([id, name]) => ({ id, name }))
    ].slice(0, MAX_OPTIONS);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
    const started = Date.now();
    const latency = { extract: 0, classify: 0, total: 0 };
    // Reported only when extraction succeeded: if extraction failed, the classifier was aborted with it.
    let classifyError: unknown = null;

    const classificationPromise = deps.classifier.classify({
      input: decisionInput(request.text, local, request.timeZone, projects, collaboratorNames, deps.tasks, deps.ownerId),
      projects: projects.map((project) => ({ id: project.todoistProjectId, name: project.name })),
      assignees,
      signal: controller.signal
    }).then(
      (value): Classification | null => { latency.classify = Date.now() - started; return value; },
      (error: unknown): null => {
        latency.classify = Date.now() - started;
        classifyError = error;
        return null;
      }
    );

    let extraction: Extraction;
    try {
      extraction = await deps.extractor.extract({
        text: request.text,
        nowLocal: local.dateTime,
        weekday: local.weekday,
        timeZone: request.timeZone,
        signal: controller.signal
      });
      latency.extract = Date.now() - started;
    } catch (error) {
      controller.abort();
      clearTimeout(timer);
      await classificationPromise;
      deps.observability.captureException(error, { marker: "quick_add_extract_failed", requestId: request.requestId });
      throw new QuickAddUnavailableError();
    }

    const rawClassification = await classificationPromise;
    clearTimeout(timer);
    if (classifyError !== null) {
      deps.observability.captureException(classifyError, { marker: "quick_add_classify_failed", requestId: request.requestId });
    }
    latency.total = Date.now() - started;
    const classification = extraction.isTask ? rawClassification : null;

    const evaluated = evaluateDraft({
      text: request.text,
      extraction,
      classification,
      startInstant: startInstant(extraction.startLocal, request.timeZone),
      now,
      ownerId: deps.ownerId,
      isProjectMember: (projectId, userId) => deps.collaborators.isActiveMember(projectId, userId)
    });

    const project = projects.find((candidate) => candidate.todoistProjectId === evaluated.projectId) ?? null;
    const assignee = this.draftAssignee(project, evaluated.assigneeId, collaboratorNames);
    const delegationLost = evaluated.assigneeId !== null && evaluated.assigneeId !== deps.ownerId && assignee?.id !== evaluated.assigneeId;
    const status = evaluated.status === "ready" && !delegationLost ? "ready" : "review";

    const response: QuickAddDraftResponse = {
      status,
      draft: {
        title: evaluated.title,
        dueDatetime: evaluated.startInstant?.toISOString() ?? null,
        durationMinutes: evaluated.durationMinutes,
        recurrencePreset: extraction.recurrencePreset,
        projectId: project?.todoistProjectId ?? null,
        projectName: project?.name ?? null,
        assignee,
        timeZone: request.timeZone
      }
    };
    const log = {
      event: "quick_add_draft",
      requestId: request.requestId,
      text: request.text,
      status,
      draft: response.draft,
      probabilities: {
        project: classification?.project?.probability ?? null,
        duration: classification?.duration.probability ?? null,
        assignee: classification?.assignee.probability ?? null
      },
      latencyMs: latency
    };
    return { response, log };
  }

  private collaboratorNames(projects: TodoistProject[]): Map<string, string> {
    const names = new Map<string, string>();
    for (const project of projects) {
      for (const collaborator of this.deps.collaborators.listActiveForProject(project.todoistProjectId)) {
        if (collaborator.todoistUserId !== this.deps.ownerId && !names.has(collaborator.todoistUserId)) {
          names.set(collaborator.todoistUserId, collaborator.fullName);
        }
      }
    }
    return names;
  }

  private draftAssignee(project: TodoistProject | null, assigneeId: string | null, names: Map<string, string>): QuickAddAssignee | null {
    if (project === null || !project.canAssignTasks) return null;
    const owner = { id: this.deps.ownerId, displayName: "Me", isCurrentUser: true };
    if (assigneeId === null || assigneeId === this.deps.ownerId) return owner;
    if (!this.deps.collaborators.isActiveMember(project.todoistProjectId, assigneeId)) return owner;
    return { id: assigneeId, displayName: names.get(assigneeId) ?? assigneeId, isCurrentUser: false };
  }
}

interface LocalParts { date: string; dateTime: string; weekday: string }

function localParts(now: Date, timeZone: string): LocalParts {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "long"
  }).formatToParts(now).map((part) => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, dateTime: `${date}T${parts.hour}:${parts.minute}`, weekday: parts.weekday ?? "" };
}

function startInstant(startLocal: string | null, timeZone: string): Date | null {
  if (startLocal === null) return null;
  try {
    return resolveDueInstant(startLocal, timeZone);
  } catch {
    return null;
  }
}

function decisionInput(
  text: string,
  local: LocalParts,
  timeZone: string,
  projects: TodoistProject[],
  collaboratorNames: Map<string, string>,
  tasks: Pick<TaskRepository, "listRecentExamples">,
  ownerId: string
): string {
  const projectNames = new Map(projects.map((project) => [project.todoistProjectId, project.name]));
  const rows = tasks.listRecentExamples(RECENT_EXAMPLES).flatMap((task) => {
    const projectName = task.projectId === null ? undefined : projectNames.get(task.projectId);
    if (projectName === undefined) return [];
    const duration = task.durationMinutes === null ? "no duration" : `${task.durationMinutes} min`;
    const assignee = task.assigneeId === null || task.assigneeId === ownerId
      ? "me"
      : collaboratorNames.get(task.assigneeId) ?? "someone else";
    return [`- ${task.title} | ${projectName} | ${duration} | ${assignee}`];
  });
  return [
    `Today is ${local.weekday}, ${local.date} (${timeZone}).`,
    "Recent tasks (title | project | duration | assignee):",
    ...rows,
    `New task: ${text}`
  ].join("\n");
}
