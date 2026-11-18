import { describe, expect, it, vi } from "vitest";
import { GeminiTaskClassifier } from "../../src/quickadd/geminiTaskClassifier.js";
import { QuickAddUpstreamError } from "../../src/quickadd/quickAddTypes.js";

const KEY = "test-key-123";
const PROJECTS = [{ id: "proj-personal", name: "Personal" }, { id: "proj-work", name: "Work" }];
const ASSIGNEES = [{ id: "owner", name: "me, the person dictating" }, { id: "petra", name: "Petra" }];

function choice(choiceKey: string, probabilities: Record<string, number>) {
  return { type: "choice", choice: choiceKey, probabilities, confidence: probabilities[choiceKey] };
}

const ANSWERS = {
  answers: {
    project: choice("p001", { p000: 0.1, p001: 0.9 }),
    duration: choice("m030", { m015: 0.2, m030: 0.7, m060: 0.1 }),
    assignee: choice("u001", { u000: 0.05, u001: 0.95 })
  },
  usage: { total_input_tokens: 100, total_output_tokens: 0 }
};

function stubFetch(body: unknown, status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

function classifier(fetchImpl: ReturnType<typeof stubFetch>) {
  return new GeminiTaskClassifier({ apiKey: KEY, fetch: fetchImpl as unknown as typeof fetch });
}

function sentBody(fetchImpl: ReturnType<typeof stubFetch>) {
  return JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body));
}

describe("GeminiTaskClassifier", () => {
  it("posts three zero-padded choice questions to the Decisions API", async () => {
    const fetchImpl = stubFetch(ANSWERS);
    await classifier(fetchImpl).classify({ input: "Today is…\nNew task: x", projects: PROJECTS, assignees: ASSIGNEES, signal: new AbortController().signal });

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(String(url)).not.toContain(KEY);
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);

    const body = sentBody(fetchImpl);
    expect(body.model).toBe("gemini-decision-1");
    expect(body.input).toBe("Today is…\nNew task: x");
    expect(body.questions.project).toMatchObject({ type: "choice", criteria: { p000: "Personal", p001: "Work" } });
    expect(Object.keys(body.questions.duration.criteria)).toEqual(["m015", "m030", "m045", "m060", "m090", "m120", "m180", "m240"]);
    expect(body.questions.assignee.criteria).toEqual({ u000: "me, the person dictating", u001: "Petra" });
  });

  it("maps chosen keys back to ids and minutes with their probabilities", async () => {
    const result = await classifier(stubFetch(ANSWERS))
      .classify({ input: "x", projects: PROJECTS, assignees: ASSIGNEES, signal: new AbortController().signal });
    expect(result).toEqual({
      project: { value: "proj-work", probability: 0.9 },
      duration: { value: 30, probability: 0.7 },
      assignee: { value: "petra", probability: 0.95 }
    });
  });

  it("omits questions with fewer than two options", async () => {
    const fetchImpl = stubFetch({ answers: { duration: ANSWERS.answers.duration } });
    const result = await classifier(fetchImpl)
      .classify({ input: "x", projects: [PROJECTS[0]!], assignees: [ASSIGNEES[0]!], signal: new AbortController().signal });
    expect(Object.keys(sentBody(fetchImpl).questions)).toEqual(["duration"]);
    expect(result.project).toEqual({ value: "proj-personal", probability: 1 });
    expect(result.assignee).toEqual({ value: "owner", probability: 1 });
  });

  it("returns a null project when there are no projects", async () => {
    const result = await classifier(stubFetch({ answers: { duration: ANSWERS.answers.duration } }))
      .classify({ input: "x", projects: [], assignees: [ASSIGNEES[0]!], signal: new AbortController().signal });
    expect(result.project).toBeNull();
  });

  it.each([
    ["non-2xx", stubFetch({ error: { code: "safety", message: "blocked" } }, 400), 400],
    ["missing answer", stubFetch({ answers: { project: ANSWERS.answers.project } }), null],
    ["unknown choice key", stubFetch({ answers: { ...ANSWERS.answers, duration: choice("m999", { m999: 1 }) } }), null]
  ])("throws QuickAddUpstreamError on %s", async (_name, fetchImpl, status) => {
    const error = await classifier(fetchImpl)
      .classify({ input: "x", projects: PROJECTS, assignees: ASSIGNEES, signal: new AbortController().signal })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuickAddUpstreamError);
    expect((error as QuickAddUpstreamError).status).toBe(status);
  });

  it("passes the abort signal to fetch", async () => {
    const fetchImpl = stubFetch(ANSWERS);
    const controller = new AbortController();
    await classifier(fetchImpl).classify({ input: "x", projects: PROJECTS, assignees: ASSIGNEES, signal: controller.signal });
    expect(fetchImpl.mock.calls[0]![1]!.signal).toBe(controller.signal);
  });
});
