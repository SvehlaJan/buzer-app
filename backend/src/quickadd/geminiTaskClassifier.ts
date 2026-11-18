import { z } from "zod";
import { postGemini } from "./geminiHttp.js";
import {
  DURATION_BUCKETS,
  QuickAddUpstreamError,
  type Classification,
  type Option,
  type Scored,
  type TaskClassifier
} from "./quickAddTypes.js";

export const DECISION_MODEL = "gemini-decision-1";
const MAX_OPTIONS = 255;

const answerSchema = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number())
});
const decisionSchema = z.object({ answers: z.record(z.string(), answerSchema) });

export interface GeminiTaskClassifierOptions {
  apiKey: string;
  fetch?: typeof fetch;
}

/**
 * Picks project, duration and assignee with Gemini Decision 1. Option keys are zero-padded
 * because the API sorts them alphabetically and breaks ties to the first key.
 */
export class GeminiTaskClassifier implements TaskClassifier {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GeminiTaskClassifierOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async classify(input: { input: string; projects: Option[]; assignees: Option[]; signal: AbortSignal }): Promise<Classification> {
    const projects = keyed("p", input.projects.slice(0, MAX_OPTIONS));
    const assignees = keyed("u", input.assignees.slice(0, MAX_OPTIONS));
    const durations = new Map(DURATION_BUCKETS.map((minutes) => [`m${pad(minutes)}`, minutes]));

    const questions: Record<string, unknown> = {};
    if (projects.size >= 2) {
      questions.project = question("Which of the owner's Todoist projects does this new task belong in?", projects);
    }
    questions.duration = {
      type: "choice",
      instructions: "How long will doing this new task most likely take?",
      criteria: Object.fromEntries([...durations].map(([key, minutes]) => [key, durationLabel(minutes)]))
    };
    if (assignees.size >= 2) {
      questions.assignee = question("Who should do this new task?", assignees);
    }

    const response = await postGemini(this.fetchImpl, "/v1beta/decisions", this.options.apiKey, {
      model: DECISION_MODEL,
      input: input.input,
      questions
    }, input.signal);
    const parsed = decisionSchema.safeParse(response);
    if (!parsed.success) {
      throw new QuickAddUpstreamError(null, "Decision response did not match the expected shape");
    }
    const answers = parsed.data.answers;

    return {
      project: projects.size >= 2 ? pick(answers.project, projects, (o) => o.id) : single(input.projects[0]),
      duration: pick(answers.duration, durations, (minutes) => minutes),
      assignee: assignees.size >= 2 ? pick(answers.assignee, assignees, (o) => o.id) : required(single(input.assignees[0]))
    };
  }
}

function keyed(prefix: string, options: Option[]): Map<string, Option> {
  return new Map(options.map((option, index) => [`${prefix}${pad(index)}`, option]));
}

function pad(value: number): string {
  return String(value).padStart(3, "0");
}

function question(instructions: string, options: Map<string, Option>) {
  return {
    type: "choice",
    instructions,
    criteria: Object.fromEntries([...options].map(([key, option]) => [key, option.name]))
  };
}

function pick<T, V>(answer: z.infer<typeof answerSchema> | undefined, options: Map<string, T>, value: (option: T) => V): Scored<V> {
  const option = answer === undefined ? undefined : options.get(answer.choice);
  const probability = answer?.probabilities[answer.choice];
  if (option === undefined || probability === undefined) {
    throw new QuickAddUpstreamError(null, "Decision answer missing or used an unknown option");
  }
  return { value: value(option), probability };
}

function single(option: Option | undefined): Scored<string> | null {
  return option === undefined ? null : { value: option.id, probability: 1 };
}

function required<T>(value: T | null): T {
  if (value === null) throw new Error("assignees must include the owner");
  return value;
}

function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}
