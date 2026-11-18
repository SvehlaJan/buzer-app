import { describe, expect, it } from "vitest";
import { evaluateDraft } from "../../src/quickadd/quickAddPolicy.js";
import type { Classification, Extraction } from "../../src/quickadd/quickAddTypes.js";

const NOW = new Date("2026-11-18T20:00:00.000Z");
const OWNER = "owner";
const PETRA = "petra";
const TOMORROW_9 = new Date("2026-11-19T08:00:00.000Z");

function extraction(overrides: Partial<Extraction> = {}): Extraction {
  return {
    isTask: true,
    title: "Call the dentist",
    startLocal: "2026-11-19T09:00",
    startStatus: "explicit",
    statedDurationMinutes: null,
    recurrencePreset: "never",
    ...overrides
  };
}

function classification(overrides: Partial<{ project: number; duration: number; durationMinutes: number; assignee: number; assigneeId: string; projectId: string | null }> = {}): Classification {
  const projectId = overrides.projectId === undefined ? "personal" : overrides.projectId;
  return {
    project: projectId === null ? null : { value: projectId, probability: overrides.project ?? 0.91 },
    duration: { value: overrides.durationMinutes ?? 15, probability: overrides.duration ?? 0.72 },
    assignee: { value: overrides.assigneeId ?? OWNER, probability: overrides.assignee ?? 0.97 }
  };
}

function evaluate(input: {
  extraction?: Extraction;
  classification?: Classification | null;
  startInstant?: Date | null;
  members?: string[];
  text?: string;
}) {
  return evaluateDraft({
    text: input.text ?? "Call the dentist tomorrow at nine",
    extraction: input.extraction ?? extraction(),
    classification: input.classification === undefined ? classification() : input.classification,
    startInstant: input.startInstant === undefined ? TOMORROW_9 : input.startInstant,
    now: NOW,
    ownerId: OWNER,
    isProjectMember: (_projectId, userId) => (input.members ?? [OWNER]).includes(userId)
  });
}

describe("evaluateDraft — spec examples", () => {
  it("dentist tomorrow at nine → ready", () => {
    expect(evaluate({})).toEqual({
      status: "ready",
      title: "Call the dentist",
      startInstant: TOMORROW_9,
      durationMinutes: 15,
      projectId: "personal",
      assigneeId: OWNER
    });
  });

  it("quarterly report with duration 0.41 → review", () => {
    const result = evaluate({ classification: classification({ projectId: "work", project: 0.97, durationMinutes: 120, duration: 0.41 }) });
    expect(result.status).toBe("review");
    expect(result.durationMinutes).toBe(120);
    expect(result.projectId).toBe("work");
  });

  it("gym with stated 90 minutes, weekly → ready, stated duration wins", () => {
    const result = evaluate({
      extraction: extraction({ title: "Gym", statedDurationMinutes: 90, recurrencePreset: "weekly" }),
      classification: classification({ projectId: "health", project: 0.88, durationMinutes: 60, duration: 0.3 })
    });
    expect(result.status).toBe("ready");
    expect(result.durationMinutes).toBe(90);
  });

  it("Petra should buy milk → ready, unscheduled, assigned to Petra", () => {
    const result = evaluate({
      extraction: extraction({ title: "Buy milk", startLocal: null, startStatus: "missing" }),
      classification: classification({ projectId: "family", project: 0.9, assigneeId: PETRA, assignee: 0.93, duration: 0.2 }),
      startInstant: null,
      members: [OWNER, PETRA]
    });
    expect(result).toEqual({ status: "ready", title: "Buy milk", startInstant: null, durationMinutes: null, projectId: "family", assigneeId: PETRA });
  });

  it("owner task without a start → review", () => {
    const result = evaluate({ extraction: extraction({ title: "Buy a gift for mum", startLocal: null, startStatus: "missing" }), startInstant: null });
    expect(result.status).toBe("review");
    expect(result.durationMinutes).toBeNull();
  });

  it("ambiguous start → review", () => {
    expect(evaluate({ extraction: extraction({ startLocal: null, startStatus: "ambiguous" }), startInstant: null }).status).toBe("review");
  });

  it("not a task → review with the dictated text as title", () => {
    const result = evaluate({ extraction: extraction({ isTask: false, title: "" }), classification: null, text: "Uh, the thing, you know" });
    expect(result.status).toBe("review");
    expect(result.title).toBe("Uh, the thing, you know");
  });
});

describe("evaluateDraft — thresholds and rules", () => {
  it.each([
    [0.8, "ready"],
    [0.79, "review"]
  ])("project probability %s → %s", (probability, status) => {
    expect(evaluate({ classification: classification({ project: probability }) }).status).toBe(status);
  });

  it.each([
    [0.6, "ready"],
    [0.59, "review"]
  ])("duration probability %s → %s", (probability, status) => {
    expect(evaluate({ classification: classification({ duration: probability }) }).status).toBe(status);
  });

  it.each([
    [0.8, "ready"],
    [0.79, "review"]
  ])("assignee probability %s → %s", (probability, status) => {
    expect(evaluate({ classification: classification({ assignee: probability }) }).status).toBe(status);
  });

  it("collaborator who is not a project member → review", () => {
    const result = evaluate({ classification: classification({ assigneeId: PETRA }), members: [OWNER] });
    expect(result.status).toBe("review");
  });

  it("delegated task with an ambiguous start → review", () => {
    const result = evaluate({
      extraction: extraction({ startLocal: null, startStatus: "ambiguous" }),
      classification: classification({ assigneeId: PETRA }),
      startInstant: null,
      members: [OWNER, PETRA]
    });
    expect(result.status).toBe("review");
  });

  it("repeat without a start → review", () => {
    const result = evaluate({
      extraction: extraction({ startLocal: null, startStatus: "missing", recurrencePreset: "weekly" }),
      classification: classification({ assigneeId: PETRA }),
      startInstant: null,
      members: [OWNER, PETRA]
    });
    expect(result.status).toBe("review");
  });

  it("classification failed → review without project or assignee", () => {
    const result = evaluate({ classification: null });
    expect(result).toMatchObject({ status: "review", projectId: null, assigneeId: null, durationMinutes: null });
  });

  it("no active projects → review", () => {
    expect(evaluate({ classification: classification({ projectId: null }) }).status).toBe("review");
  });

  it("start 4 minutes in the past → ready; 6 minutes → review", () => {
    expect(evaluate({ startInstant: new Date(NOW.getTime() - 4 * 60_000) }).status).toBe("ready");
    expect(evaluate({ startInstant: new Date(NOW.getTime() - 6 * 60_000) }).status).toBe("review");
  });

  it("blank title → review with the dictated text as title", () => {
    const result = evaluate({ extraction: extraction({ title: "   " }), text: "do the thing" });
    expect(result).toMatchObject({ status: "review", title: "do the thing" });
  });
});
