import type { Classification, Extraction } from "./quickAddTypes.js";

export const PROJECT_THRESHOLD = 0.8;
export const DURATION_THRESHOLD = 0.6;
export const ASSIGNEE_THRESHOLD = 0.8;
export const START_PAST_TOLERANCE_MS = 5 * 60_000;

export interface EvaluateDraftInput {
  text: string;
  extraction: Extraction;
  classification: Classification | null;
  startInstant: Date | null;
  now: Date;
  ownerId: string;
  isProjectMember: (projectId: string, userId: string) => boolean;
}

export interface EvaluatedDraft {
  status: "ready" | "review";
  title: string;
  startInstant: Date | null;
  durationMinutes: number | null;
  projectId: string | null;
  assigneeId: string | null;
}

/** Decides ready/review from the extraction and Decision 1 scores (spec "Policy"). Pure. */
export function evaluateDraft(input: EvaluateDraftInput): EvaluatedDraft {
  const { extraction, classification } = input;
  const title = extraction.title.trim();
  const hasTitle = extraction.isTask && title.length > 0;
  const start = extraction.startStatus === "explicit" ? input.startInstant : null;
  const durationMinutes = start === null
    ? null
    : extraction.statedDurationMinutes ?? classification?.duration.value ?? null;

  const draft = {
    title: hasTitle ? title : input.text.trim(),
    startInstant: start,
    durationMinutes,
    projectId: classification?.project?.value ?? null,
    assigneeId: classification?.assignee.value ?? null
  };

  return { status: isReady(input, hasTitle, start) ? "ready" : "review", ...draft };
}

function isReady(input: EvaluateDraftInput, hasTitle: boolean, start: Date | null): boolean {
  const { extraction, classification } = input;
  if (!hasTitle || classification === null || classification.project === null) return false;
  if (classification.project.probability < PROJECT_THRESHOLD) return false;

  const assignee = classification.assignee;
  const owner = assignee.value === input.ownerId;
  if (assignee.probability < ASSIGNEE_THRESHOLD) return false;
  if (!owner && !input.isProjectMember(classification.project.value, assignee.value)) return false;

  const startOk = start !== null && start.getTime() >= input.now.getTime() - START_PAST_TOLERANCE_MS;
  const unscheduledDelegation = !owner && extraction.startStatus === "missing" && extraction.recurrencePreset === "never";
  if (!startOk && !unscheduledDelegation) return false;

  if (start !== null && extraction.statedDurationMinutes === null && classification.duration.probability < DURATION_THRESHOLD) {
    return false;
  }
  return true;
}
