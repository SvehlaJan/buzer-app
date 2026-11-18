import type { RecurrencePreset } from "../domain/taskRecurrence.js";

export const DURATION_BUCKETS = [15, 30, 45, 60, 90, 120, 180, 240] as const;

export interface Extraction {
  isTask: boolean;
  title: string;
  /** "YYYY-MM-DDTHH:mm" in the owner's time zone. */
  startLocal: string | null;
  startStatus: "explicit" | "missing" | "ambiguous";
  statedDurationMinutes: number | null;
  recurrencePreset: RecurrencePreset;
}

export interface Scored<T> {
  value: T;
  probability: number;
}

export interface Option {
  id: string;
  name: string;
}

export interface Classification {
  /** null when there are no active projects. */
  project: Scored<string> | null;
  duration: Scored<number>;
  assignee: Scored<string>;
}

export interface TaskExtractor {
  extract(input: { text: string; nowLocal: string; weekday: string; timeZone: string; signal: AbortSignal }): Promise<Extraction>;
}

export interface TaskClassifier {
  /** `input` is the shared Decision 1 text; `assignees[0]` is the owner. */
  classify(input: { input: string; projects: Option[]; assignees: Option[]; signal: AbortSignal }): Promise<Classification>;
}

/** A Gemini call failed. Carries only the HTTP status (null for transport/parse failures), never a body. */
export class QuickAddUpstreamError extends Error {
  constructor(readonly status: number | null, message = `Gemini request failed (status ${status ?? "none"})`) {
    super(message);
    this.name = "QuickAddUpstreamError";
  }
}
