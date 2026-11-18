import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/db/migrations.js";
import type { Classification, Extraction, TaskClassifier, TaskExtractor } from "../../src/quickadd/quickAddTypes.js";
import { ProjectRepository } from "../../src/repositories/projectRepository.js";
import { buildServer } from "../../src/server.js";
import { FakeTodoistAdapter } from "../fakes/fakeTodoistAdapter.js";
import { RecordingBackendObservability } from "../fakes/recordingBackendObservability.js";

const EXTRACTION: Extraction = {
  isTask: true,
  title: "Call the dentist",
  startLocal: "2099-11-19T09:00",
  startStatus: "explicit",
  statedDurationMinutes: null,
  recurrencePreset: "never"
};

const CLASSIFICATION: Classification = {
  project: { value: "project-personal", probability: 0.91 },
  duration: { value: 15, probability: 0.72 },
  assignee: { value: "user-self", probability: 0.97 }
};

function server(quickAdd: { extractor?: TaskExtractor; classifier?: TaskClassifier } | null) {
  const db = new Database(":memory:");
  migrate(db);
  new ProjectRepository(db).upsertProject({
    todoistProjectId: "project-personal",
    name: "Personal",
    shared: false,
    canAssignTasks: false,
    isInboxProject: false,
    isDeleted: false,
    isArchived: false,
    rawJson: "{}",
    updatedAt: "2026-11-18T10:00:00Z"
  });
  return buildServer({
    db,
    currentUserId: "user-self",
    androidApiToken: "secret",
    todoist: new FakeTodoistAdapter(),
    logger: false,
    observability: new RecordingBackendObservability(),
    ...(quickAdd === null ? {} : {
      quickAdd: {
        extractor: quickAdd.extractor ?? { extract: async () => EXTRACTION },
        classifier: quickAdd.classifier ?? { classify: async () => CLASSIFICATION },
        timeoutMs: 1_000
      }
    })
  });
}

async function post(app: ReturnType<typeof buildServer>, payload: unknown, auth = true) {
  const response = await app.inject({
    method: "POST",
    url: "/quick-add/draft",
    payload: payload as Record<string, unknown>,
    headers: auth ? { authorization: "Bearer secret" } : {}
  });
  await app.close();
  return response;
}

const BODY = { text: "Call the dentist tomorrow at nine", timeZone: "Europe/Prague" };

describe("POST /quick-add/draft", () => {
  it("requires the bearer token", async () => {
    expect((await post(server({}), BODY, false)).statusCode).toBe(401);
  });

  it.each([
    ["empty text", { ...BODY, text: "   " }],
    ["1001-char text", { ...BODY, text: "x".repeat(1001) }],
    ["bad time zone", { ...BODY, timeZone: "Mars/Olympus" }],
    ["unknown field", { ...BODY, extra: true }]
  ])("rejects %s with 400", async (_name, payload) => {
    const response = await post(server({}), payload);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("validation_error");
  });

  it("answers 503 quick_add_unavailable when quick add is not configured", async () => {
    const response = await post(server(null), BODY);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: "quick_add_unavailable" });
  });

  it("answers 503 quick_add_unavailable when extraction fails", async () => {
    const response = await post(server({ extractor: { extract: async () => { throw new Error("gemini down"); } } }), BODY);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: "quick_add_unavailable" });
  });

  it("returns the spec's 200 shape", async () => {
    const response = await post(server({}), BODY);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "ready",
      draft: {
        title: "Call the dentist",
        dueDatetime: "2099-11-19T08:00:00.000Z",
        durationMinutes: 15,
        recurrencePreset: "never",
        projectId: "project-personal",
        projectName: "Personal",
        assignee: null,
        timeZone: "Europe/Prague"
      }
    });
  });
});
