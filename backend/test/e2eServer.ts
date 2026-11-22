import Database from "better-sqlite3";
import { DryRunSender } from "../src/accountability/dryRunSender.js";
import { migrate } from "../src/db/migrations.js";
import { buildServer, createBackendCore } from "../src/server.js";
import type { TaskSnapshotService } from "../src/services/taskSnapshotService.js";
import type { TodoistRuntime } from "../src/services/todoistRuntime.js";
import {
  e2eFixtureSeed,
  e2eMorningReviewScenarioSeed,
  type E2EMorningReviewScenario
} from "./fakes/e2eFixtures.js";
import { E2E_SCENARIOS, E2ETodoistAdapter, type E2EScenario } from "./fakes/e2eTodoistAdapter.js";
import { e2eQuickAddClassifier, e2eQuickAddExtractor } from "./fakes/quickAddFakes.js";
import { RecordingBackendObservability } from "./fakes/recordingBackendObservability.js";

const CURRENT_USER_ID = "user-me";
const ANDROID_API_TOKEN = "test-token";

export interface RecordedCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
  at: string;
  responseCompletedAt: string | null;
  responseStatusCode: number | null;
  responseAuthority: RecordedResponseAuthority | null;
}

export interface RecordedResponseAuthority {
  serverTime: string;
  snapshotGeneration: number;
}

interface RecordedFullCall extends RecordedCall {
  payload: Record<string, unknown>;
}

export interface E2EServer {
  app: ReturnType<typeof buildServer>;
  adapter: E2ETodoistAdapter;
  db: Database.Database;
  observability: RecordingBackendObservability;
  reset: (morningReviewScenario?: E2EMorningReviewScenario) => Promise<void>;
}

type SyncHoldState = "armed" | "waiting" | "released";

interface SyncHold {
  state: SyncHoldState;
  waiting: Promise<void>;
  release: () => void;
}

interface QueueBlock {
  release: () => Promise<void>;
}

export async function buildE2EServer(): Promise<E2EServer> {
  const db = new Database(":memory:");
  migrate(db);

  const adapter = new E2ETodoistAdapter(CURRENT_USER_ID);
  const observability = new RecordingBackendObservability();
  const core = createBackendCore({
    db,
    currentUserId: CURRENT_USER_ID,
    todoist: adapter,
    quickAdd: { extractor: e2eQuickAddExtractor, classifier: e2eQuickAddClassifier, timeoutMs: 5_000 },
    whatsapp: { sender: new DryRunSender(), recipientId: "e2e-recipient" },
    observability
  });
  const app = buildServer({
    db,
    currentUserId: CURRENT_USER_ID,
    androidApiToken: ANDROID_API_TOKEN,
    todoist: adapter,
    core,
    rateLimit: { max: 100_000, timeWindowMs: 60_000 },
    observability,
    logger: false
  });

  const calls: RecordedCall[] = [];
  const fullCalls: RecordedFullCall[] = [];
  let queueBlock: QueueBlock | null = null;
  const controls = {
    failActions: false,
    failSnapshot: false,
    failProjects: false,
    failNextChildAdd: false,
    syncHold: null as SyncHold | null
  };

  const releaseQueueBlock = async (): Promise<void> => {
    if (queueBlock === null) {
      adapter.releaseHeldSync();
      return;
    }
    const active = queueBlock;
    queueBlock = null;
    await active.release();
  };

  const seed = async (morningReviewScenario?: E2EMorningReviewScenario): Promise<void> => {
    const fixture = morningReviewScenario === undefined
      ? e2eFixtureSeed(new Date())
      : e2eMorningReviewScenarioSeed(new Date(), morningReviewScenario);
    adapter.world.load({
      tasks: fixture.tasks.map((task) => task.mirror),
      projects: fixture.projects,
      collaborators: fixture.collaborators,
      collaboratorStates: fixture.collaboratorStates
    });

    for (const { id, mirror } of fixture.tasks) {
      core.tasks.upsertTodoistTask({ ...mirror, id, rawJson: JSON.stringify(mirror.rawJson) });
    }
    await core.todoistRuntime.pollOnce();

    const nowIso = new Date().toISOString();
    for (const nudge of fixture.nudges) {
      if (nudge.kind === "started") {
        core.tasks.updateCommitmentState(nudge.id, {
          state: "started",
          startedAt: nudge.startedAt ?? nowIso,
          incrementScheduleVersion: true,
          updatedAt: nowIso
        });
      }
    }

    const pinOccurrence = db.prepare("update commitment_states set occurrence_key = ? where task_id = ?");
    for (const pin of fixture.occurrencePins) {
      pinOccurrence.run(pin.occurrenceKey, pin.id);
    }
  };

  const reset = async (morningReviewScenario?: E2EMorningReviewScenario): Promise<void> => {
    controls.syncHold?.release();
    controls.syncHold = null;
    await releaseQueueBlock();
    db.transaction(() => {
      for (const table of [
        "whatsapp_escalations",
        "devices",
        "commitment_states",
        "todoist_tasks",
        "todoist_projects",
        "todoist_project_collaborators",
        "todoist_collaborators",
        "todoist_sync_state"
      ]) {
        db.prepare(`delete from ${table}`).run();
      }
    })();
    calls.splice(0);
    fullCalls.splice(0);
    observability.clear();
    controls.failActions = false;
    controls.failSnapshot = false;
    controls.failProjects = false;
    controls.failNextChildAdd = false;
    adapter.setScenario("none");
    adapter.setFailNextChildAdd(false);
    await seed(morningReviewScenario);
  };

  app.addHook("onClose", async () => {
    controls.syncHold?.release();
    controls.syncHold = null;
    await releaseQueueBlock();
  });

  registerDebugSurface(app, {
    adapter,
    calls,
    fullCalls,
    controls,
    snapshots: core.snapshots,
    observability,
    todoistRuntime: core.todoistRuntime,
    getQueueBlock: () => queueBlock,
    setQueueBlock: (block) => { queueBlock = block; },
    releaseQueueBlock,
    reset
  });
  await seed();
  return { app, adapter, db, observability, reset };
}

interface DebugSurfaceOptions {
  adapter: E2ETodoistAdapter;
  calls: RecordedCall[];
  fullCalls: RecordedFullCall[];
  controls: {
    failActions: boolean;
    failSnapshot: boolean;
    failProjects: boolean;
    failNextChildAdd: boolean;
    syncHold: SyncHold | null;
  };
  snapshots: TaskSnapshotService;
  observability: RecordingBackendObservability;
  todoistRuntime: TodoistRuntime;
  getQueueBlock: () => QueueBlock | null;
  setQueueBlock: (block: QueueBlock | null) => void;
  releaseQueueBlock: () => Promise<void>;
  reset: (morningReviewScenario?: E2EMorningReviewScenario) => Promise<void>;
}

const ACTION_METADATA_KEYS = [
  "expectedOccurrenceKey",
  "expectedTaskRevision",
  "expectedChildRevision",
  "clientMutationId"
] as const;

function isMorningReviewScenario(value: unknown): value is E2EMorningReviewScenario {
  return value === "clean" || value === "invalid" || value === "overdue" || value === "today" ||
    value === "blockingMix" || value === "pendingOnly" || value === "unassigned";
}

function registerDebugSurface(app: ReturnType<typeof buildServer>, options: DebugSurfaceOptions): void {
  const {
    adapter,
    calls,
    fullCalls,
    controls,
    snapshots,
    observability,
    todoistRuntime,
    getQueueBlock,
    setQueueBlock,
    releaseQueueBlock,
    reset
  } = options;
  const correlatedCalls = new Map<string, RecordedCall>();

  app.addHook("preHandler", async (request, reply) => {
    const path = request.url.split("?")[0] ?? request.url;
    if (path.startsWith("/__")) return;

    const query = typeof request.query === "object" && request.query !== null
      ? (request.query as Record<string, unknown>)
      : {};

    if (request.method === "POST" && path.startsWith("/tasks")) {
      const body = typeof request.body === "object" && request.body !== null
        ? request.body as Record<string, unknown>
        : {};
      // Update requests nest expectedTaskRevision under rootPatch rather than at the top level
      // (predates this simplification); fall back to it so metadata extraction still finds it.
      const nestedRootPatch = typeof body.rootPatch === "object" && body.rootPatch !== null
        ? body.rootPatch as Record<string, unknown>
        : {};
      const call: RecordedCall = {
        method: request.method,
        path,
        body: Object.fromEntries(
          ACTION_METADATA_KEYS
            .map((key) => [key, body[key] ?? nestedRootPatch[key]])
            .filter(([, value]) => value !== undefined)
        ),
        at: new Date().toISOString(),
        responseCompletedAt: null,
        responseStatusCode: null,
        responseAuthority: null
      };
      calls.push(call);
      fullCalls.push({ ...call, payload: structuredClone(body) });
      correlatedCalls.set(request.id, call);
      if (controls.failActions) {
        return reply.code(500).send({
          code: "forced_failure",
          snapshot: snapshots.getSnapshot(new Date().toISOString())
        });
      }
    }

    // GET /tasks/snapshot?forceRefresh=true is Android's explicit refresh/sync mechanism; tests
    // assert it was actually called the same way they assert a POST mutation was, so it needs
    // the same call/correlation recording. The default (non-forced) read is routine background
    // polling, not a tracked "call" -- recording it too would make every incidental snapshot
    // fetch (including this file's own test helpers) show up as a spurious recorded call.
    if (request.method === "GET" && path === "/tasks/snapshot" && query.forceRefresh === "true") {
      const call: RecordedCall = {
        method: request.method,
        path,
        body: { forceRefresh: query.forceRefresh },
        at: new Date().toISOString(),
        responseCompletedAt: null,
        responseStatusCode: null,
        responseAuthority: null
      };
      calls.push(call);
      fullCalls.push({ ...call, payload: structuredClone(query) });
      correlatedCalls.set(request.id, call);
    }

    if (request.method === "GET" && path === "/tasks/snapshot" && query.forceRefresh === "true" && controls.syncHold?.state === "armed") {
      const hold = controls.syncHold;
      hold.state = "waiting";
      await hold.waiting;
    }

    if (controls.failSnapshot && request.method === "GET" && path === "/tasks/snapshot") {
      return reply.code(500).send({ error: "forced_snapshot_failure" });
    }
    if (controls.failProjects && request.method === "GET" && path === "/projects") {
      return reply.code(500).send({ error: "forced_project_failure" });
    }
  });

  app.addHook("onSend", async (request, _reply, payload) => {
    const call = correlatedCalls.get(request.id);
    if (call !== undefined) {
      call.responseAuthority = responseAuthorityFromSerializedPayload(payload);
    }
    return payload;
  });

  app.addHook("onResponse", async (request, reply) => {
    const call = correlatedCalls.get(request.id);
    if (call !== undefined) {
      call.responseCompletedAt = new Date().toISOString();
      call.responseStatusCode = reply.statusCode;
      correlatedCalls.delete(request.id);
    }
    const path = request.url.split("?")[0] ?? request.url;
    if (request.method === "GET" && path === "/tasks/snapshot" && controls.syncHold?.state === "released") {
      controls.syncHold = null;
    }
  });

  app.post("/__scenario", async (request, reply) => {
    const name = (request.body as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || !E2E_SCENARIOS.includes(name as E2EScenario)) {
      return reply.code(400).send({ error: "unknown_scenario", known: E2E_SCENARIOS });
    }
    adapter.setScenario(name as E2EScenario);
    return { scenario: name };
  });
  app.post("/__reset", async (request, reply) => {
    const morningReviewScenario = (request.body as { morningReviewScenario?: unknown } | null)?.morningReviewScenario;
    if (morningReviewScenario !== undefined && !isMorningReviewScenario(morningReviewScenario)) {
      return reply.code(400).send({ error: "unknown_morning_review_scenario" });
    }
    await reset(morningReviewScenario);
    return { ok: true, morningReviewScenario: morningReviewScenario ?? null };
  });
  app.get("/__calls", async () => ({ calls }));
  app.get("/__calls/full", async () => ({ calls: fullCalls }));
  app.get("/__sentry/events", async () => ({
    requestFailures: observability.requestFailures,
    backgroundFailures: observability.backgroundFailures
  }));
  app.post("/__fail-actions", async (request) => ({
    failActions: controls.failActions = (request.body as { enabled?: unknown } | null)?.enabled === true
  }));
  app.post("/__fail-snapshot", async (request) => ({
    failSnapshot: controls.failSnapshot = (request.body as { enabled?: unknown } | null)?.enabled === true
  }));
  app.post("/__fail-projects", async (request) => ({
    failProjects: controls.failProjects = (request.body as { enabled?: unknown } | null)?.enabled === true
  }));
  app.post("/__fail-next-child-add", async (request) => {
    const enabled = (request.body as { enabled?: unknown } | null)?.enabled === true;
    controls.failNextChildAdd = enabled;
    adapter.setFailNextChildAdd(enabled);
    return { failNextChildAdd: enabled };
  });
  app.post("/__hold-next-sync", async (_request, reply) => {
    if (controls.syncHold !== null) {
      return reply.code(409).send({ state: controls.syncHold.state });
    }
    controls.syncHold = createSyncHold();
    return { state: controls.syncHold.state };
  });
  app.get("/__sync-hold", async () => ({ state: controls.syncHold?.state ?? "idle" }));
  app.post("/__release-sync", async () => {
    const hold = controls.syncHold;
    if (hold === null) return { state: "idle" };
    hold.release();
    return { state: hold.state };
  });
  app.post("/__block-queue", async (request) => {
    const enabled = (request.body as { enabled?: unknown } | null)?.enabled === true;
    if (enabled && getQueueBlock() === null) {
      const hold = adapter.holdNextSync();
      const pollDone = todoistRuntime.pollOnce({ deadlineMs: 60_000 }).catch(() => undefined);
      setQueueBlock({
        release: async () => {
          hold.release();
          await pollDone;
        }
      });
      // If the poll settles without ever entering sync (for example it timed out waiting in the
      // queue), the hold would stay armed and capture the next unrelated sync: release it instead.
      const blocked = await Promise.race([
        hold.entered.then(() => true),
        pollDone.then(() => false)
      ]);
      if (!blocked) {
        await releaseQueueBlock();
        return { blocked: false };
      }
    } else if (!enabled) {
      await releaseQueueBlock();
    }
    return { blocked: enabled };
  });
}

function createSyncHold(): SyncHold {
  let resolveWaiting: (() => void) | null = null;
  let timeout: NodeJS.Timeout | null = null;
  const hold: SyncHold = {
    state: "armed",
    waiting: new Promise<void>((resolve) => {
      resolveWaiting = resolve;
    }),
    release: () => {
      if (hold.state === "released") return;
      hold.state = "released";
      if (timeout !== null) clearTimeout(timeout);
      resolveWaiting?.();
    }
  };
  timeout = setTimeout(hold.release, 30_000);
  timeout.unref();
  return hold;
}

function responseAuthorityFromSerializedPayload(payload: unknown): RecordedResponseAuthority | null {
  const serialized = typeof payload === "string"
    ? payload
    : Buffer.isBuffer(payload)
      ? payload.toString("utf8")
      : null;
  if (serialized === null) return null;

  const parsed = (() => {
    try {
      return JSON.parse(serialized) as unknown;
    } catch {
      return null;
    }
  })();
  if (typeof parsed !== "object" || parsed === null) return null;

  const body = parsed as Record<string, unknown>;
  const nestedSnapshot = body.snapshot;
  const authority = typeof nestedSnapshot === "object" && nestedSnapshot !== null
    ? nestedSnapshot as Record<string, unknown>
    : body;
  return typeof authority.serverTime === "string" &&
    typeof authority.snapshotGeneration === "number"
    ? {
        serverTime: authority.serverTime,
        snapshotGeneration: authority.snapshotGeneration
      }
    : null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 18433);
  const { app } = await buildE2EServer();
  await app.listen({ host: "0.0.0.0", port });
  console.log(`e2e real backend listening on ${port}`);
}
