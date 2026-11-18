import { z } from "zod";
import { postGemini } from "./geminiHttp.js";
import { QuickAddUpstreamError, type Extraction, type TaskExtractor } from "./quickAddTypes.js";

const MAX_TITLE_LENGTH = 120;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    isTask: { type: "boolean", description: "False when the sentence is not a task." },
    title: { type: "string", description: "Imperative task title in the language spoken, without date, time, duration or assignee words." },
    startLocal: { type: ["string", "null"], description: "Start as YYYY-MM-DDTHH:mm in the local time zone, or null." },
    startStatus: { type: "string", enum: ["explicit", "missing", "ambiguous"] },
    statedDurationMinutes: { type: ["integer", "null"], description: "Only when the speaker said a duration." },
    recurrencePreset: { type: "string", enum: ["never", "daily", "weekdays", "weekly", "monthly", "yearly"] }
  },
  required: ["isTask", "title", "startLocal", "startStatus", "statedDurationMinutes", "recurrencePreset"]
} as const;

const extractionSchema = z.object({
  isTask: z.boolean(),
  title: z.string().transform((title) => title.trim().slice(0, MAX_TITLE_LENGTH)),
  startLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).nullable(),
  startStatus: z.enum(["explicit", "missing", "ambiguous"]),
  statedDurationMinutes: z.number().int().positive().nullable(),
  recurrencePreset: z.enum(["never", "daily", "weekdays", "weekly", "monthly", "yearly"])
});

const interactionSchema = z.object({
  status: z.string(),
  steps: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional()
  }))
});

export interface GeminiTaskExtractorOptions {
  apiKey: string;
  model: string;
  thinkingLevel: string;
  fetch?: typeof fetch;
}

/** Extracts title, start, stated duration and repeat with Gemini through the Interactions API. */
export class GeminiTaskExtractor implements TaskExtractor {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GeminiTaskExtractorOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async extract(input: { text: string; nowLocal: string; weekday: string; timeZone: string; signal: AbortSignal }): Promise<Extraction> {
    const response = await postGemini(this.fetchImpl, "/v1/interactions", this.options.apiKey, {
      model: this.options.model,
      system_instruction: systemInstruction(input.nowLocal, input.weekday, input.timeZone),
      input: input.text,
      generation_config: { thinking_level: this.options.thinkingLevel },
      response_format: { type: "text", mime_type: "application/json", schema: RESPONSE_SCHEMA }
    }, input.signal);

    const interaction = interactionSchema.safeParse(response);
    if (!interaction.success || interaction.data.status !== "completed") {
      throw new QuickAddUpstreamError(null, "Gemini interaction did not complete");
    }
    const text = interaction.data.steps
      .filter((step) => step.type === "model_output")
      .at(-1)?.content?.find((part) => part.type === "text")?.text;
    if (text === undefined) {
      throw new QuickAddUpstreamError(null, "Gemini interaction had no text output");
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new QuickAddUpstreamError(null, "Gemini output was not JSON");
    }
    const extraction = extractionSchema.safeParse(json);
    if (!extraction.success) {
      throw new QuickAddUpstreamError(null, "Gemini output did not match the extraction schema");
    }
    return extraction.data;
  }
}

function systemInstruction(nowLocal: string, weekday: string, timeZone: string): string {
  return [
    "You turn one dictated sentence into a task draft.",
    `Current local time: ${nowLocal} (${weekday}), time zone ${timeZone}.`,
    "Rules:",
    "- The sentence can be in any language. Keep the title in the language spoken, imperative, without date, time, duration or assignee words (\"Petra should buy milk\" -> \"Buy milk\").",
    "- startLocal is YYYY-MM-DDTHH:mm in the local time zone.",
    "- A date without a clock time is ambiguous. Morning, afternoon, evening or later without a clock time is ambiguous.",
    "- A bare clock time means its next occurrence today or tomorrow.",
    "- Set statedDurationMinutes only if a duration was said.",
    "- Never invent values. isTask is false when the sentence is not a task."
  ].join("\n");
}
