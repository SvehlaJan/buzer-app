import { describe, expect, it, vi } from "vitest";
import { GeminiTaskExtractor } from "../../src/quickadd/geminiTaskExtractor.js";
import { QuickAddUpstreamError } from "../../src/quickadd/quickAddTypes.js";

const KEY = "test-key-123";
const INPUT = { text: "Call the dentist tomorrow at nine", nowLocal: "2026-11-18T22:30", weekday: "Wednesday", timeZone: "Europe/Prague" };

function interaction(text: string, status = "completed") {
  return {
    status,
    steps: [
      { type: "thought", signature: "opaque" },
      { type: "model_output", content: [{ type: "text", text }] }
    ]
  };
}

const VALID = {
  isTask: true,
  title: "Call the dentist",
  startLocal: "2026-11-19T09:00",
  startStatus: "explicit",
  statedDurationMinutes: null,
  recurrencePreset: "never"
};

function stubFetch(body: unknown, status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

function extractor(fetchImpl: ReturnType<typeof stubFetch>, thinkingLevel = "minimal") {
  return new GeminiTaskExtractor({ apiKey: KEY, model: "gemini-3.5-flash-lite", thinkingLevel, fetch: fetchImpl as unknown as typeof fetch });
}

describe("GeminiTaskExtractor", () => {
  it("posts to the Interactions API with the key in the header only", async () => {
    const fetchImpl = stubFetch(interaction(JSON.stringify(VALID)));
    await extractor(fetchImpl).extract({ ...INPUT, signal: new AbortController().signal });

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(String(url)).not.toContain(KEY);
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(init!.method).toBe("POST");

    const body = JSON.parse(String(init!.body));
    expect(body.model).toBe("gemini-3.5-flash-lite");
    expect(body.input).toBe(INPUT.text);
    expect(body.generation_config).toEqual({ thinking_level: "minimal" });
    expect(body.system_instruction).toContain("2026-11-18T22:30");
    expect(body.system_instruction).toContain("Wednesday");
    expect(body.system_instruction).toContain("Europe/Prague");
    expect(body.response_format).toMatchObject({ type: "text", mime_type: "application/json" });
    expect(body.response_format.schema.required).toContain("startStatus");
    for (const sampling of ["temperature", "top_p", "top_k"]) {
      expect(JSON.stringify(body)).not.toContain(sampling);
    }
  });

  it("returns the parsed extraction from the last model_output step", async () => {
    const result = await extractor(stubFetch(interaction(JSON.stringify(VALID, null, 2))))
      .extract({ ...INPUT, signal: new AbortController().signal });
    expect(result).toEqual(VALID);
  });

  it("trims the title to 120 characters", async () => {
    const long = { ...VALID, title: "x".repeat(200) };
    const result = await extractor(stubFetch(interaction(JSON.stringify(long)))).extract({ ...INPUT, signal: new AbortController().signal });
    expect(result.title).toHaveLength(120);
  });

  it.each([
    ["non-2xx", stubFetch({ error: { code: "service_unavailable", message: "busy" } }, 503), 503],
    ["status not completed", stubFetch(interaction(JSON.stringify(VALID), "failed")), 200],
    ["invalid JSON text", stubFetch(interaction("not json")), 200],
    ["unknown startStatus", stubFetch(interaction(JSON.stringify({ ...VALID, startStatus: "soon" }))), 200],
    ["bad startLocal format", stubFetch(interaction(JSON.stringify({ ...VALID, startLocal: "tomorrow 9" }))), 200],
    ["no model_output", stubFetch({ status: "completed", steps: [] }), 200]
  ])("throws QuickAddUpstreamError on %s", async (_name, fetchImpl, status) => {
    const error = await extractor(fetchImpl).extract({ ...INPUT, signal: new AbortController().signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuickAddUpstreamError);
    expect((error as QuickAddUpstreamError).status).toBe(status === 200 ? null : status);
    expect((error as Error).message).not.toContain("busy");
  });

  it("passes the abort signal to fetch", async () => {
    const fetchImpl = stubFetch(interaction(JSON.stringify(VALID)));
    const controller = new AbortController();
    await extractor(fetchImpl).extract({ ...INPUT, signal: controller.signal });
    expect(fetchImpl.mock.calls[0]![1]!.signal).toBe(controller.signal);
  });
});
