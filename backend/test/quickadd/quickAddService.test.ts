import { describe, expect, it } from "vitest";
import { QuickAddService, QuickAddUnavailableError } from "../../src/quickadd/quickAddService.js";
import type { Classification, Extraction, Option, TaskClassifier, TaskExtractor } from "../../src/quickadd/quickAddTypes.js";
import { RecordingBackendObservability } from "../fakes/recordingBackendObservability.js";

const NOW = new Date("2026-11-18T20:00:00.000Z"); // 21:00 Wednesday in Prague
const OWNER = "owner";

const EXTRACTION: Extraction = {
  isTask: true,
  title: "Call the dentist",
  startLocal: "2026-11-19T09:00",
  startStatus: "explicit",
  statedDurationMinutes: null,
  recurrencePreset: "never"
};

const CLASSIFICATION: Classification = {
  project: { value: "proj-personal", probability: 0.91 },
  duration: { value: 15, probability: 0.72 },
  assignee: { value: OWNER, probability: 0.97 }
};

const PROJECTS = [
  { todoistProjectId: "proj-personal", name: "Personal", canAssignTasks: false, shared: false },
  { todoistProjectId: "proj-family", name: "Family", canAssignTasks: true, shared: true }
];

interface Deferred<T> { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup(overrides: {
  extract?: TaskExtractor["extract"];
  classify?: TaskClassifier["classify"];
  timeoutMs?: number;
} = {}) {
  const calls: { extract: Parameters<TaskExtractor["extract"]>[0][]; classify: { input: string; projects: Option[]; assignees: Option[]; signal: AbortSignal }[] } = { extract: [], classify: [] };
  const observability = new RecordingBackendObservability();
  const service = new QuickAddService({
    extractor: { extract: async (input) => { calls.extract.push(input); return overrides.extract ? overrides.extract(input) : EXTRACTION; } },
    classifier: { classify: async (input) => { calls.classify.push(input); return overrides.classify ? overrides.classify(input) : CLASSIFICATION; } },
    tasks: {
      listRecentExamples: () => [
        { title: "Call the plumber", projectId: "proj-personal", durationMinutes: 15, assigneeId: null },
        { title: "Buy groceries", projectId: "proj-family", durationMinutes: 30, assigneeId: "petra" },
        { title: "Archived thing", projectId: "proj-gone", durationMinutes: 60, assigneeId: null }
      ]
    },
    projects: { listActive: () => PROJECTS.map((p) => ({ ...p, isInboxProject: false, isDeleted: false, isArchived: false, rawJson: "{}", updatedAt: "x" })) },
    collaborators: {
      listActiveForProject: (projectId) => projectId === "proj-family"
        ? [{ todoistUserId: OWNER, fullName: "Owner", email: null }, { todoistUserId: "petra", fullName: "Petra", email: null }]
        : [],
      isActiveMember: (projectId, userId) => projectId === "proj-family" && (userId === "petra" || userId === OWNER)
    },
    ownerId: OWNER,
    timeoutMs: overrides.timeoutMs ?? 15_000,
    observability,
    now: () => NOW
  });
  return { service, calls, observability };
}

const REQUEST = { text: "Call the dentist tomorrow at nine", timeZone: "Europe/Prague", requestId: "req-1" };

describe("QuickAddService", () => {
  it("returns a ready draft shaped like the spec", async () => {
    const { service } = setup();
    const { response } = await service.draft(REQUEST);
    expect(response).toEqual({
      status: "ready",
      draft: {
        title: "Call the dentist",
        dueDatetime: "2026-11-19T08:00:00.000Z",
        durationMinutes: 15,
        recurrencePreset: "never",
        projectId: "proj-personal",
        projectName: "Personal",
        assignee: null,
        timeZone: "Europe/Prague"
      }
    });
  });

  it("passes local time context to the extractor", async () => {
    const { service, calls } = setup();
    await service.draft(REQUEST);
    expect(calls.extract[0]).toMatchObject({ text: REQUEST.text, nowLocal: "2026-11-18T21:00", weekday: "Wednesday", timeZone: "Europe/Prague" });
  });

  it("builds the Decision 1 input, projects and assignees", async () => {
    const { service, calls } = setup();
    await service.draft(REQUEST);
    const call = calls.classify[0]!;
    expect(call.input).toBe([
      "Today is Wednesday, 2026-11-18 (Europe/Prague).",
      "Recent tasks (title | project | duration | assignee):",
      "- Call the plumber | Personal | 15 min | me",
      "- Buy groceries | Family | 30 min | Petra",
      `New task: ${REQUEST.text}`
    ].join("\n"));
    expect(call.projects).toEqual([{ id: "proj-personal", name: "Personal" }, { id: "proj-family", name: "Family" }]);
    expect(call.assignees).toEqual([{ id: OWNER, name: "me, the person dictating" }, { id: "petra", name: "Petra" }]);
  });

  it("starts both calls before either resolves", async () => {
    const extraction = deferred<Extraction>();
    const classification = deferred<Classification>();
    const { service, calls } = setup({ extract: () => extraction.promise, classify: () => classification.promise });
    const pending = service.draft(REQUEST);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.extract).toHaveLength(1);
    expect(calls.classify).toHaveLength(1);
    extraction.resolve(EXTRACTION);
    classification.resolve(CLASSIFICATION);
    expect((await pending).response.status).toBe("ready");
  });

  it("aborts both calls at the deadline and reports unavailable", async () => {
    const { service, calls, observability } = setup({
      timeoutMs: 20,
      extract: (input) => new Promise((_resolve, reject) => input.signal.addEventListener("abort", () => reject(new Error("aborted")))),
      classify: (input) => new Promise((_resolve, reject) => input.signal.addEventListener("abort", () => reject(new Error("aborted"))))
    });
    await expect(service.draft(REQUEST)).rejects.toBeInstanceOf(QuickAddUnavailableError);
    expect(calls.extract[0]!.signal.aborted).toBe(true);
    expect(calls.classify[0]!.signal.aborted).toBe(true);
    expect(observability.exceptions.map((e) => e.context?.marker)).toEqual(["quick_add_extract_failed"]);
  });

  it("reports only the extraction failure when extraction fails fast and aborts the classifier", async () => {
    const { service, observability } = setup({
      extract: async () => { throw new Error("gemini 503"); },
      classify: (input) => new Promise((_resolve, reject) => input.signal.addEventListener("abort", () => reject(new Error("aborted"))))
    });
    await expect(service.draft(REQUEST)).rejects.toBeInstanceOf(QuickAddUnavailableError);
    expect(observability.exceptions.map((e) => e.context?.marker)).toEqual(["quick_add_extract_failed"]);
  });

  it("returns review when extraction succeeds but the classifier hits the deadline", async () => {
    const { service, observability } = setup({
      timeoutMs: 20,
      classify: (input) => new Promise((_resolve, reject) => input.signal.addEventListener("abort", () => reject(new Error("aborted"))))
    });
    const { response } = await service.draft(REQUEST);
    expect(response.status).toBe("review");
    expect(observability.exceptions.map((e) => e.context?.marker)).toEqual(["quick_add_classify_failed"]);
  });

  it("classifier failure gives a review draft from the extraction only", async () => {
    const { service, observability } = setup({ classify: async () => { throw new Error("decision down"); } });
    const { response } = await service.draft(REQUEST);
    expect(response.status).toBe("review");
    expect(response.draft).toMatchObject({ title: "Call the dentist", projectId: null, projectName: null, assignee: null, durationMinutes: null });
    expect(observability.exceptions.map((e) => e.context?.marker)).toContain("quick_add_classify_failed");
  });

  it("ignores the classification when the sentence is not a task", async () => {
    const { service } = setup({ extract: async () => ({ ...EXTRACTION, isTask: false, title: "" }) });
    const { response } = await service.draft({ ...REQUEST, text: "Uh, the thing" });
    expect(response).toMatchObject({ status: "review", draft: { title: "Uh, the thing", projectId: null, assignee: null } });
  });

  it("assigns a delegated task to the collaborator on an assignable project", async () => {
    const { service } = setup({
      extract: async () => ({ ...EXTRACTION, title: "Buy milk", startLocal: null, startStatus: "missing" }),
      classify: async () => ({ project: { value: "proj-family", probability: 0.9 }, duration: { value: 30, probability: 0.5 }, assignee: { value: "petra", probability: 0.93 } })
    });
    const { response } = await service.draft({ ...REQUEST, text: "Petra should buy milk" });
    expect(response).toEqual({
      status: "ready",
      draft: {
        title: "Buy milk",
        dueDatetime: null,
        durationMinutes: null,
        recurrencePreset: "never",
        projectId: "proj-family",
        projectName: "Family",
        assignee: { id: "petra", displayName: "Petra", isCurrentUser: false },
        timeZone: "Europe/Prague"
      }
    });
  });

  it("uses the owner as assignee on an assignable project", async () => {
    const { service } = setup({ classify: async () => ({ ...CLASSIFICATION, project: { value: "proj-family", probability: 0.95 } }) });
    const { response } = await service.draft(REQUEST);
    expect(response.draft.assignee).toEqual({ id: OWNER, displayName: "Me", isCurrentUser: true });
  });

  it("returns one log line with text, status, probabilities and latencies", async () => {
    const { service } = setup();
    const { log } = await service.draft(REQUEST);
    expect(log).toMatchObject({
      event: "quick_add_draft",
      requestId: "req-1",
      text: REQUEST.text,
      status: "ready",
      probabilities: { project: 0.91, duration: 0.72, assignee: 0.97 },
      latencyMs: { extract: expect.any(Number), classify: expect.any(Number), total: expect.any(Number) }
    });
  });
});
