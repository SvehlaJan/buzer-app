# Voice Quick Add Implementation Plan

> **For agentic workers:** Use the `buzer-subagent-delivery` skill (or superpowers:executing-plans)
> task by task. Steps use checkbox (`- [ ]`) syntax. Run the AGENTS.md start-of-session routine first.

**Goal:** Repurpose the home-screen widget into a voice quick add. The owner dictates with Gboard
Rambler into `QuickAddActivity`. The backend drafts the task with Gemini 3.5 Flash-Lite (extraction)
and Gemini Decision 1 (project, duration and assignee with calibrated probabilities, the owner's
recent tasks as examples). A confident draft is created after a 5 s countdown with Undo and Edit;
anything else opens the existing add-task form pre-filled.

**Spec:** `docs/superpowers/specs/2026-11-18-voice-quick-add-design.md`
**Decision:** `docs/decisions/2026-11-18-voice-quick-add.md`
**API facts:** `docs/notes/2026-11-18-gemini-quick-add-api-notes.md`

**Tech stack:** Node.js/TypeScript, Fastify, Zod, Vitest, `fetch`; Kotlin Multiplatform shared
module, Compose, Android instrumentation via `scripts/e2e-real-backend.sh`.

## Global constraints

- **KISS.** Two outcomes (`ready`, `review`); every failure path ends in the pre-filled add-task
  form. Do not add states, screens, options or settings the spec does not name.
- Task creation goes only through the existing `POST /tasks` / `AddTaskDependencies.createTaskAction`.
  `POST /quick-add/draft` never writes to Todoist or SQLite.
- `GEMINI_API_KEY` only via the `x-goog-api-key` header; never in URLs, never committed, never in
  the APK. Dictated text never goes into git (except the spec's fixture sentences) or GitHub
  issues; VPS logs and Sentry may contain it.
- No sampling parameters (`temperature`, `top_p`, `top_k`) in Gemini requests: deprecated on
  these models.
- No new SQLite tables or migrations. No changes to existing route request/response shapes.
- Worktree: `.worktrees/voice-quick-add` on `feature/voice-quick-add` (exists). Backend tasks
  (2–4) and client tasks (5–6) are independent and may run in parallel worktrees; Task 7 needs
  both.

## Existing tests that assert affected behaviour

- Add-task form (gains an optional `initialDraft`, default `null`): `AddTaskScreenStateTest`,
  `AddTaskCreateFlowTest`, `AddTaskSubmitStateTest`, `AddTaskProjectLoadFeedbackTest`,
  `AddTaskAssigneePresentationTest` (JVM), `AddTaskFakeBackendTest`, `EditTaskFakeBackendTest`
  (instrumentation): must stay green **unchanged**.
- Widget and `EXTRA_OPEN_ADD_TASK`: no test references them (grep over `client/**/test*` and
  `client/**/androidTest*`, 2026-11-18).
- `backend/test/http/routes.test.ts`, `backend/test/e2eServer.test.ts`,
  `backend/test/redaction.test.ts`, `backend/test/repositories/taskRepository.test.ts`,
  `client/shared/src/commonTest/.../api/BuzerApiClient*Test.kt`: new cases only.

---

### Task 1: Verify Gemini APIs and pin models (gate) — done 2026-11-18

**Files:** Create `docs/notes/2026-11-18-gemini-quick-add-api-notes.md`.

- [x] Fetch current docs (Context7 `/websites/ai_google_dev_gemini-api`, then the official `.md`
      pages listed in `https://aistudio.google.com/llms.txt`, reachable from the dev machine).
- [x] Record endpoints, auth header and request/response JSON for (a) Interactions API structured
      output (Google now calls `generateContent` legacy) and (b) Decisions `choice` questions;
      option-key rules (sorted alphabetically → zero-padded keys), limits, shared input, error
      shapes, deprecated sampling parameters, Interactions storage default.
- [x] Pick models: `gemini-3.5-flash-lite` at thinking level `minimal` for extraction,
      `gemini-decision-1` for classification. (Owner first picked `gemini-4-hydrogen`/`medium`;
      the live test showed 13–28 s per call, so the owner switched to Flash-Lite at 2.3–2.9 s.)
- [x] Confirm paid-tier data-use terms and record the link.
- [x] Live `curl` check from the VPS with the real key (read from the VPS `.env`, never printed):
      response shapes match the notes; latencies recorded in the notes.
- [x] Gate: the Decisions API returns calibrated per-option probabilities → **PASS**.

### Task 2: Backend policy and types

**Files:** Create `backend/src/quickadd/quickAddTypes.ts`, `backend/src/quickadd/quickAddPolicy.ts`;
Test `backend/test/quickadd/quickAddPolicy.test.ts`.

**Interfaces:**
```ts
export const DURATION_BUCKETS = [15, 30, 45, 60, 90, 120, 180, 240] as const;
export interface Extraction { isTask: boolean; title: string; startLocal: string | null;
  startStatus: "explicit" | "missing" | "ambiguous"; statedDurationMinutes: number | null;
  recurrencePreset: RecurrencePreset; }
export interface Scored<T> { value: T; probability: number }
export interface Option { id: string; name: string }
// project: null when there are no active projects
export interface Classification { project: Scored<string> | null; duration: Scored<number>; assignee: Scored<string> }
export interface TaskExtractor { extract(i: { text: string; nowLocal: string; weekday: string; timeZone: string; signal: AbortSignal }): Promise<Extraction> }
// input: the shared Decision 1 text (date line, recent tasks, new task); assignees[0] is the owner
export interface TaskClassifier { classify(i: { input: string; projects: Option[]; assignees: Option[]; signal: AbortSignal }): Promise<Classification> }
export class QuickAddUpstreamError extends Error { constructor(readonly status: number | null) }
export function evaluateDraft(i: { text: string; extraction: Extraction; classification: Classification | null;
  startInstant: Date | null; now: Date; ownerId: string; isProjectMember: (projectId: string, userId: string) => boolean }):
  { status: "ready" | "review"; title: string; startInstant: Date | null; durationMinutes: number | null;
    projectId: string | null; assigneeId: string | null };
```

- [x] Write failing table tests: every row of the spec's examples table; project 0.80 → ready,
      0.79 → review; duration 0.60 / 0.59; assignee 0.80 / 0.79; assignee not a member of the
      project → review; unscheduled delegation → ready with `startInstant`/`durationMinutes` null;
      delegated + ambiguous start → review; owner without start → review; stated duration skips
      the duration threshold; `classification: null` → review; start 4 min in the past → ready,
      6 min → review; repeat without a start → review; `isTask=false` or blank title → review with
      the dictated text as title; `durationMinutes` null whenever there is no start.
- [x] Implement; `npm test -- quickAddPolicy` and `npm run typecheck` green.
- [x] Commit `feat: add quick add draft policy`.

### Task 3: Backend Gemini adapters

**Files:** Create `backend/src/quickadd/geminiTaskExtractor.ts`, `backend/src/quickadd/geminiTaskClassifier.ts`;
Test `backend/test/quickadd/geminiTaskExtractor.test.ts`, `backend/test/quickadd/geminiTaskClassifier.test.ts`,
`backend/test/redaction.test.ts`.

- [x] Failing extractor tests with an injected `fetch` stub: `POST …/v1/interactions`; key only in
      `x-goog-api-key`, absent from the URL; body has `model`, `generation_config.thinking_level`,
      `system_instruction` (rules, local date/weekday/time, time zone), `input` = text,
      `response_format` `{ type: "text", mime_type: "application/json", schema }`; no
      `temperature`/`top_p`/`top_k`; reads the text of the last `model_output` step; status other
      than `completed`, no text, invalid JSON or schema mismatch (unknown `startStatus`) →
      `QuickAddUpstreamError`; title trimmed to 120 chars; abort honoured; non-2xx →
      `QuickAddUpstreamError { status }`.
- [x] Failing classifier tests: `POST …/v1beta/decisions`, model `gemini-decision-1`, `input` passed
      through; keys `p000…`, `m015…m240`, `u000…` with names as descriptions; project question
      omitted for 1 project (probability 1) and 0 projects (`project: null`); assignee question
      omitted when only the owner exists (probability 1); the chosen key maps back to its id or
      minutes with `probabilities[choice]`; non-2xx or malformed body → `QuickAddUpstreamError`;
      abort honoured.
- [x] Redaction test: `{"x-goog-api-key":"abc"}` and `x-goog-api-key: abc` are redacted. The
      object form was already covered; the plain-text form was **not** (the pattern only knew
      `api_key`), so `KEY_VALUE_PATTERN` now also matches `api-key`/`apikey` and `*-api-key`.
- [x] Implement the extractor prompt per spec (any language, date rules, never invent) and the
      classifier per the API notes.
- [x] `npm test` and `npm run typecheck` green. Commit `feat: add Gemini quick add adapters`.

### Task 4: Backend history query, service, config, route, e2e fakes

**Files:** Modify `backend/src/repositories/taskRepository.ts` (`listRecentExamples(limit)`);
Create `backend/src/quickadd/quickAddService.ts`; Modify `backend/src/config.ts`,
`backend/src/server.ts` (`createBackendCore` builds the service when the key is set),
`backend/src/http/routes.ts` (`RouteServices.quickAdd?: QuickAddService`; reuse
`currentUserCollaborator`/`projectCollaborators` — move them to a small shared module if the
service needs them), `backend/test/e2eServer.ts`, `backend/.env.example`,
`docs/runbooks/production-rollout.md`; Test `backend/test/repositories/taskRepository.test.ts`,
`backend/test/quickadd/quickAddService.test.ts`, `backend/test/http/routes.test.ts`,
`backend/test/e2eServer.test.ts`.

- [x] Failing repository test: `listRecentExamples(100)` returns root tasks only
      (`parent_id is null`), not deleted, open and completed, newest `updated_at` first, limited;
      fields title, projectId, durationMinutes, assigneeId.
- [x] Failing service tests: both calls start before either resolves; one deadline
      (`QUICK_ADD_TIMEOUT_MS`) aborts both; extractor failure or deadline → throws (route → 503)
      and captures `quick_add_extract_failed`; classifier failure → `review` and captures
      `quick_add_classify_failed`; classification ignored when `isTask=false` (both calls still
      start in parallel); the Decision 1 input
      holds the date line, recent-task rows (project names, "me" for the owner or no assignee,
      rows of inactive projects skipped) and the dictated text; projects = `listActive()` (cap
      255); assignees = owner first, then unique active collaborators of active projects; start
      resolved with `resolveDueInstant(startLocal, timeZone)` (it accepts floating
      `YYYY-MM-DDTHH:mm`); response draft per spec (`projectName`; `assignee` null when the
      project cannot assign tasks; owner shaped like `/projects`' current user); exactly one
      `quick_add_draft` info log line with text, status, draft, top probabilities and latencies.
- [x] Failing route tests (in `backend/test/http/quickAddRoute.test.ts`): 401 without bearer; 400 for empty or 1001-char text and a bad time
      zone; `503 quick_add_unavailable` without the service and on extractor failure; 200 shape
      matches the spec exactly.
- [x] Config: `GEMINI_API_KEY` (default `""`), `GEMINI_EXTRACT_MODEL` (`gemini-3.5-flash-lite`),
      `GEMINI_EXTRACT_THINKING_LEVEL` (`minimal`; one of `minimal|low|medium|high|xhigh`),
      `QUICK_ADD_TIMEOUT_MS` (`15000`). Add them to `.env.example`. Runbook: **gate: billing
      enabled on the Gemini project**, set the key in the VPS env file, restart, smoke test with
      `curl` to `/quick-add/draft`.
- [x] e2e fakes (fixture projects are "Test Personal" and "Test Shared"; collaborators "Me" and
      "Wife"): "dentist" → owner 0.97, Test Personal 0.91, 15 min 0.72, start tomorrow 09:00 →
      `ready`; "report" → Test Shared 0.97, 120 min 0.41, start Friday 08:00 → `review`; "fail" →
      extractor throws → 503.
- [x] `cd backend && npm test && npm run typecheck && npm run build` green.
      Commit `feat: add quick add draft endpoint`.

### Task 5: Shared client model and API

**Files:** Create `client/shared/src/commonMain/kotlin/app/buzer/shared/model/QuickAddModels.kt`;
Modify `client/shared/src/commonMain/kotlin/app/buzer/shared/api/BuzerApiClient.kt`; Test next to
`BuzerApiClientJsonTest`, `BuzerApiClientErrorTest` and `BuzerApiClientTimeoutTest` in
`client/shared/src/commonTest/kotlin/app/buzer/shared/api/`.

- [x] Failing tests: deserialize the spec's 200 example, and a `review` draft with null
      `dueDatetime`/`durationMinutes`/`projectId`/`assignee`; a 503 maps through the existing
      error mapping; the call uses a 20 s timeout (`QUICK_ADD_TIMEOUT_MILLIS = 20_000L`; default
      is 5 s, mutations 15 s, backend deadline 15 s).
- [x] Implement `quickAddDraft(request)` on `BuzerApiClient` only (not on `TaskBackendClient`: the
      dialog calls `EnforcementDependencies.apiClient(context)` directly, so no fakes change).
- [x] `./gradlew :shared:testAndroidHostTest` green (from `client/`). Commit `feat: add quick add client API`.

### Task 6: Quick add dialog, pre-filled form, widget

**Files:** Create in `client/androidApp/src/main/kotlin/app/buzer/android/quickadd/`:
`QuickAddDraftMapping.kt`, `QuickAddState.kt`, `QuickAddActivity.kt`, `QuickAddScreen.kt`;
Modify `ui/screens/AddTaskScreen.kt` (`initialDraft`), `ui/App.kt`, `MainActivity.kt`
(`EXTRA_QUICK_ADD_DRAFT`), `widget/AddTaskWidgetProvider.kt`, `res/layout/add_task_widget.xml`,
`res/values/strings.xml` (`add_task_widget_title` → "🎤 Quick add", description),
`AndroidManifest.xml`; Test `client/androidApp/src/test/kotlin/app/buzer/android/quickadd/QuickAddDraftMappingTest.kt`,
`QuickAddStateTest.kt`.

- [x] Failing `QuickAddDraftMappingTest`: draft → `CreateTaskRequest` equals what
      `addTaskCreateRequest` builds for the same fields (`timeZone` only when recurrence ≠ never;
      `assigneeId` from `assignee`); draft → `TaskEditorDraft` (date/hour/minute in the device
      zone, duration, project, assignee as `ProjectCollaborator`, recurrence); an unscheduled
      delegated draft → empty schedule; dictated text → fallback draft (title only).
- [x] Failing `QuickAddStateTest` (pure reducer `reduceQuickAdd`; the activity owns the ticker): `ready` → Countdown(5) → ticks
      → Creating with the mapped request; `Success` → Created; any other result → OpenForm(draft);
      Undo → Editing(text), no request; Edit → OpenForm(draft); `review` → OpenForm(draft); 503,
      network error or exception → OpenForm(fallback from text).
- [x] Implement the state and the Compose dialog: dialog theme, auto-focus + keyboard, IME action
      Send and a Send button (disabled when blank), loading indicator, summary card (title,
      start, duration, project, assignee), countdown with Undo and Edit, "Created". The countdown
      runs in `lifecycleScope` (keeps going in the background). Test tags: `quick_add_text`,
      `quick_add_send`, `quick_add_undo`, `quick_add_edit`, `quick_add_countdown`.
- [x] `AddTaskScreen(quickAddDraft: QuickAddDraft? = null)` (public type; `TaskEditorDraft` is
      internal), mapped with `toEditorDraft`: seeds `draft`; its `projectId` wins
      over the remembered project; check that the project-load effect does not overwrite the
      seeded project or assignee. Back from a pre-filled form asks to discard like any unsaved
      draft (expected). `App.kt`/`MainActivity`: decode `EXTRA_QUICK_ADD_DRAFT` (JSON of
      `QuickAddDraft`) → mapping → `AddTaskScreen`. The dialog opens the form with
      `FLAG_ACTIVITY_NEW_TASK` + a unique data URI (review fix: no `CLEAR_TASK`; extras are read only in `onCreate`)
      and finishes.
- [x] Widget PendingIntent → `QuickAddActivity` (`FLAG_IMMUTABLE`); label "🎤 Quick add";
      manifest per spec.
- [x] `./gradlew :shared:testAndroidHostTest :androidApp:testDebugUnitTest :androidApp:assembleDebug`
      green, with the existing add-task suites unchanged. Commit `feat: add voice quick add dialog and pre-filled form`.

### Task 7: Instrumentation tests and full verification

**Files:** Create `client/androidApp/src/androidTest/kotlin/app/buzer/android/quickadd/QuickAddRealBackendTest.kt`.

- [x] Tests against the `e2eServer` fakes, launching `QuickAddActivity` directly:
      (1) "Call the dentist tomorrow at nine" → countdown → task appears in the e2e mirror in Test
      Personal with 15 min; (2) same, tap Undo → no `POST /tasks` recorded; (3) "Prepare the
      quarterly report Friday at 8" → the add-task form opens with that title and Test Shared
      selected; (4) "fail …" → the add-task form opens with the sentence as title.
- [x] Iterate: `ANDROID_TEST_CLASS=app.buzer.android.quickadd.QuickAddRealBackendTest scripts/e2e-real-backend.sh` → 4/4.
- [x] Full unfiltered `scripts/e2e-real-backend.sh`: 120/121; the one failure
      (`BlockerActivityFakeBackendTest.automatedReviewStartPreservesDirtyAddDraft`, "Activity never
      becomes RESUMED") passed on a class rerun (44/44) → emulator lifecycle flake.
- [x] Commit `test: cover voice quick add end to end`.
- [x] Push; check `gh run list --workflow=ci.yml --limit 1` → branch run and master run green (2026-11-22).

### Task 8: Live rollout and manual verification (owner + agent)

- [x] Owner created the key and put it in the VPS `.env` (`~/PROJECTS/buzer-app/.env`,
      `GEMINI_API_KEY=…`; Docker Compose loads it via `env_file`), 2026-11-18.
- [ ] Owner confirms the Gemini project shows a paid tier on https://aistudio.google.com/projects
      (billing linked, prepaid credit > 0).
- [x] Live API check (moved from Task 1, done 2026-11-18 from the VPS): shapes match the notes;
      latencies in the notes.
- [x] Deploy the backend (runbook), restart, smoke test `/quick-add/draft` with `curl` (done
      2026-11-22 from the VPS itself, token read from the VPS `.env`; results in the handoff).
- [ ] Install on the Pixel 10 (`docs/notes/local-development.md`), add the widget, dictate the spec
      fixtures with Rambler (including the Slovak and the delegated one). Record status, latency
      and the Todoist result per fixture. If drafts are wrong, try `GEMINI_EXTRACT_MODEL=gemini-4-hydrogen`
      with `GEMINI_EXTRACT_THINKING_LEVEL=low` and `QUICK_ADD_TIMEOUT_MS` ≤ 18000 (keep it below
      the client's 20 s). If too many drafts land in `review`, revisit the 0.80 project threshold
      (the live test with 4 example tasks scored the dentist fixture Personal 0.75).
- [ ] Handoff with the AGENTS.md verification block; backlog items stay listed in the spec.
