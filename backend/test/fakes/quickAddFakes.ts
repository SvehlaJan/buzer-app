import type { Classification, Extraction, TaskClassifier, TaskExtractor } from "../../src/quickadd/quickAddTypes.js";

const OWNER_ID = "user-me";

/** Adds whole days to a "YYYY-MM-DDTHH:mm" local value and sets the clock time. */
function localAt(nowLocal: string, days: number, time: string): string {
  const date = new Date(`${nowLocal.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.toISOString().slice(0, 10)}T${time}`;
}

/** Keyword-driven extractor for e2e tests: never calls Google. */
export const e2eQuickAddExtractor: TaskExtractor = {
  async extract({ text, nowLocal }): Promise<Extraction> {
    const lower = text.toLowerCase();
    if (lower.includes("fail")) {
      throw new Error("e2e fake extractor failure");
    }
    if (lower.includes("dentist")) {
      return { isTask: true, title: "Call the dentist", startLocal: localAt(nowLocal, 1, "09:00"), startStatus: "explicit", statedDurationMinutes: null, recurrencePreset: "never" };
    }
    if (lower.includes("report")) {
      return { isTask: true, title: "Prepare the quarterly report", startLocal: localAt(nowLocal, 2, "08:00"), startStatus: "explicit", statedDurationMinutes: null, recurrencePreset: "never" };
    }
    return { isTask: false, title: "", startLocal: null, startStatus: "missing", statedDurationMinutes: null, recurrencePreset: "never" };
  }
};

/** Keyword-driven classifier for e2e tests: "dentist" is confident, "report" is not. */
export const e2eQuickAddClassifier: TaskClassifier = {
  async classify({ input }): Promise<Classification> {
    const newTask = input.slice(input.lastIndexOf("New task:")).toLowerCase();
    if (newTask.includes("report")) {
      return {
        project: { value: "project-test", probability: 0.97 },
        duration: { value: 120, probability: 0.41 },
        assignee: { value: OWNER_ID, probability: 0.95 }
      };
    }
    return {
      project: { value: "project-personal", probability: 0.91 },
      duration: { value: 15, probability: 0.72 },
      assignee: { value: OWNER_ID, probability: 0.97 }
    };
  }
};
