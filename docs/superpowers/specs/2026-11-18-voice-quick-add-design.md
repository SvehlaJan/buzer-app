# Voice Quick Add — Design

Date: 2026-11-18
Status: Approved (owner, 2026-11-18; revised the same day after the owner's review: KISS,
relaxed privacy, assignee and task-history examples in scope; extraction model switched from
Gemini 4 Hydrogen to Gemini 3.5 Flash-Lite after the live latency test)
Decision: `docs/decisions/2026-11-18-voice-quick-add.md`
Plan: `docs/superpowers/plans/2026-11-18-voice-quick-add.md`
API facts: `docs/notes/2026-11-18-gemini-quick-add-api-notes.md`

## Goal

Tap the home-screen widget, dictate one sentence ("Call the dentist tomorrow at nine"), and get a
Commitment in Todoist. The AI fills title, start, duration, repeat, project and assignee. It
creates the task by itself only when it is confident; otherwise the existing add-task form opens
pre-filled. **KISS:** reuse the add-task form and `POST /tasks`; two outcomes only.

## Non-goals (backlog)

| Backlog item | Note |
| --- | --- |
| Automated time-slot suggestions ("tomorrow afternoon" → first free slot) | Owner asked to keep it. |
| Description and checklist extraction | Owner chose core fields + assignee (KISS). Add them in the pre-filled form. |
| Automatic threshold tuning | Thresholds are constants, tuned by hand from the `quick_add_draft` log line. |
| One-tap recording via ML Kit GenAI Speech Recognition | Removes the Rambler tap. Alpha API today. |
| On-device extraction with Gemini Nano (Prompt API) | Offline mode. |
| Labels, priority | Not part of the app's task model. |

## User flow

```
Widget "🎤 Quick add" ──► QuickAddActivity (dialog-styled, keyboard open, text field focused)
   owner dictates with Rambler (or types), presses Send (IME action) or the Send button
        ▼
   POST /quick-add/draft { text, timeZone }
        ▼
   ┌ 200, status = ready → summary card + "Creating in 5…" + [Undo] [Edit]
   │                       countdown ends → POST /tasks (existing) → "Created" → finish()
   │                       Undo → back to the text field, text kept, nothing sent
   │                       Edit → add-task form pre-filled, dialog closes
   └ anything else       → add-task form pre-filled, dialog closes
     (200 review, 503, timeout, network error, or a failed POST /tasks;
      without a draft the dictated sentence becomes the title)
```

Countdown rules: it keeps running when the owner leaves the screen, and the task is still
created. It is best effort: if Android destroys the dialog before the countdown ends, nothing is
created. Undo discards the draft and keeps the text editable.

### Examples (acceptance fixtures)

| Dictated | Extraction | Decision 1 | Result |
| --- | --- | --- | --- |
| "Call the dentist tomorrow at nine" | *Call the dentist*, tomorrow 09:00 | me 0.97; Personal 0.91; 15 min 0.72 | ready |
| "Prepare the quarterly report Friday at 8" | Fri 08:00 | me 0.95; Work 0.97; 120 min 0.41 | review (duration < 0.60) |
| "Gym every Monday at seven for ninety minutes" | Mon 07:00, 90 min stated, weekly | me 0.98; Health 0.88 | ready |
| "Petra should buy milk" | *Buy milk*, no start | Petra 0.93 (member of Family); Family 0.90 | ready, unscheduled, assigned to Petra |
| "Zavolať zubárovi zajtra o deviatej" | *Zavolať zubárovi*, tomorrow 09:00 | me 0.97; Personal 0.90; 15 min 0.70 | ready |
| "Buy a gift for mum" | no start | me 0.96 | review (owner's tasks need a start) |
| "Tomorrow morning do the taxes" | start ambiguous (no clock time) | — | review |
| "Uh, the thing, you know" | `isTask=false` | — | review, sentence as title |

## Backend

### Endpoint `POST /quick-add/draft`

Authenticated like every other route (bearer `ANDROID_API_TOKEN`), registered inside the existing
rate-limited plugin scope. Read-only: no Todoist call, no SQLite write (it reads the mirror).

Request (Zod `strictObject`):

```json
{ "text": "Call the dentist tomorrow at nine", "timeZone": "Europe/Prague" }
```

`text`: trimmed, 1–1000 chars. `timeZone`: IANA, validated with the existing `isIanaTimeZone`.

Response `200`:

```json
{
  "status": "ready",
  "draft": {
    "title": "Call the dentist",
    "dueDatetime": "2026-11-19T08:00:00.000Z",
    "durationMinutes": 15,
    "recurrencePreset": "never",
    "projectId": "<todoist project id>",
    "projectName": "Personal",
    "assignee": { "id": "<todoist user id>", "displayName": "Me", "isCurrentUser": true },
    "timeZone": "Europe/Prague"
  }
}
```

- `status`: `"ready" | "review"`. Nothing else; the client needs no probabilities (they are in the
  log line).
- `draft` holds the best guess in both statuses. `title`, `recurrencePreset` and `timeZone` are
  always set (`title` falls back to the dictated text). `dueDatetime`, `durationMinutes`,
  `projectId`/`projectName` and `assignee` may be `null`.
- `durationMinutes` is `null` whenever `dueDatetime` is `null` (an unscheduled task has no
  duration in the add-task form).
- `assignee` follows the add-task form: `null` when the project cannot assign tasks; otherwise the
  chosen assignee when they are an active member of the project, else the owner. The owner is
  shaped like `/projects`' current-user collaborator.
- `timeZone` is echoed so the client can pass it to `POST /tasks` when recurrence ≠ never.

Errors: `400` validation (existing handler); `503 { code: "quick_add_unavailable" }` when
`GEMINI_API_KEY` is empty, extraction fails or the deadline passes. The client treats every
non-200 the same way. A classifier failure alone is **not** an error (see degradation).

### Components (`backend/src/quickadd/`)

| File | Responsibility |
| --- | --- |
| `quickAddTypes.ts` | `TaskExtractor`, `TaskClassifier` interfaces and their input/output types. |
| `quickAddPolicy.ts` | Pure: thresholds → `ready`/`review`, and draft assembly. |
| `geminiTaskExtractor.ts` | Gemini (default 3.5 Flash-Lite) through the Interactions API, JSON schema output. `fetch`, no SDK. |
| `geminiTaskClassifier.ts` | Gemini Decisions API (`gemini-decision-1`). `fetch`, no SDK. |
| `quickAddService.ts` | Gathers context (projects, collaborators, recent tasks), runs both calls in parallel under one deadline, maps option keys back to ids, resolves the start, applies the policy, writes the log line. |

Plus one read query on the existing `TaskRepository`: `listRecentExamples(limit)`.

`fetch` instead of an SDK: two small calls, explicit `AbortSignal` deadline, and no dependency to
audit.

### Extraction (Gemini 3.5 Flash-Lite)

`POST https://generativelanguage.googleapis.com/v1/interactions` with
`model = GEMINI_EXTRACT_MODEL` (default `gemini-3.5-flash-lite`),
`generation_config.thinking_level = GEMINI_EXTRACT_THINKING_LEVEL` (default `minimal`), the rules
and the current local date/weekday/time as `system_instruction`, the dictated text as `input`, and
a JSON schema in `response_format`. No sampling parameters (`temperature` is deprecated on these
models). Exact request/response shapes: API notes. Output schema:

```ts
{
  isTask: boolean;
  title: string;                 // imperative, in the language spoken, no date/duration/assignee words
  startLocal: string | null;     // "YYYY-MM-DDTHH:mm" in the owner's time zone
  startStatus: "explicit" | "missing" | "ambiguous";
  statedDurationMinutes: number | null; // only if the owner said a duration
  recurrencePreset: "never" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
}
```

Rules in the prompt: any language, keep the title in the language spoken ("Petra should buy milk"
→ "Buy milk"); a date without a clock time is `ambiguous`; "morning/afternoon/evening/later"
without a clock time is `ambiguous`; a bare clock time means its next occurrence today or
tomorrow; never invent values. Zod validates the JSON (the server ignores `maxLength`, so Zod
trims the title to 120 chars).

### Classification (Gemini Decision 1)

`POST https://generativelanguage.googleapis.com/v1beta/decisions`, model `gemini-decision-1`
(a constant: it is the only model this API accepts). One request, up to three `choice` questions
over one shared text input:

```
Today is Thursday, 2026-11-19 (Europe/Prague).
Recent tasks (title | project | duration | assignee):
- Call the plumber | Home | 15 min | me
- …
New task: <dictated text>
```

1. **Project** — active projects from `ProjectRepository.listActive()` (cap 255), keys
   `p000`…`p254` in mirror order, descriptions = project names. Omitted when fewer than 2 projects
   (1 project → probability 1; 0 projects → no project, `review`).
2. **Duration** — keys `m015 m030 m045 m060 m090 m120 m180 m240`, descriptions "15 minutes" … "4
   hours".
3. **Assignee** — key `u000` = the owner ("me, the person dictating"), `u001`… = the unique active
   collaborators across active projects, descriptions = display names. Omitted when there are no
   collaborators (owner → probability 1).

Keys are zero-padded because the API sorts option keys alphabetically and breaks ties to the first
key. **Recent tasks:** the 100 most recently updated root tasks in the mirror (`parent_id is null`,
not deleted, open or completed), with project name, `duration_minutes` and assignee ("me" for the
owner or no assignee). Rows whose project is no longer active are skipped. Skipped entirely when
`isTask=false`.

### Policy (`quickAddPolicy.ts`)

```
PROJECT_THRESHOLD    = 0.80
DURATION_THRESHOLD   = 0.60
ASSIGNEE_THRESHOLD   = 0.80
START_PAST_TOLERANCE = 5 min

owner      = top assignee is the owner
startOk    = startStatus == explicit and resolved start ≥ now − tolerance
unscheduledDelegation = !owner and startStatus == missing and recurrence == never

ready if all of:
  isTask and title not blank
  classification succeeded
  top project p ≥ 0.80
  top assignee p ≥ 0.80 and (owner or assignee is an active member of the top project)
  startOk or unscheduledDelegation
  no start, or statedDuration != null, or top duration p ≥ 0.60
review otherwise
```

Stated durations win over Decision 1. An unscheduled delegated task has `dueDatetime` and
`durationMinutes` `null` (the add-task form allows that for someone else's task, and requires a
schedule for the owner's). Thresholds are constants with boundary tests, tuned by hand from the
log line below.

### Degradation

| Failure | Behaviour |
| --- | --- |
| `GEMINI_API_KEY` empty | `503 quick_add_unavailable`. |
| Extractor error / invalid JSON / deadline | `503 quick_add_unavailable`; `captureException` with marker `quick_add_extract_failed`. |
| Classifier error / deadline | `200 review`; draft from the extraction only (no project, no assignee, duration only if stated). Marker `quick_add_classify_failed`. |

One `AbortController` covers both calls; the deadline is `QUICK_ADD_TIMEOUT_MS`.

### Logging

One info line per draft through the request logger: `event: "quick_add_draft"`, the dictated
text, `status`, the draft, top probabilities (project, duration, assignee) and latencies
(extract, classify, total). This is the input for tuning the thresholds by hand. Failures go to
Sentry through the existing observability with the markers above. The API key never appears: it
is only in a request header, and the existing redaction already treats any key ending in
`apikey` (dashes/underscores removed) as a credential.

### Configuration

New `AppConfig` keys, documented in `docs/runbooks/production-rollout.md` and `.env.example`:

| Key | Default | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | `""` | Secret. Empty disables quick add (503). |
| `GEMINI_EXTRACT_MODEL` | `gemini-3.5-flash-lite` | Any Interactions-API model with structured output; `gemini-4-hydrogen` is the quality alternative. |
| `GEMINI_EXTRACT_THINKING_LEVEL` | `minimal` | `minimal`, `low`, `medium`, `high` or `xhigh`; levels depend on the model (Hydrogen has no `minimal`). |
| `QUICK_ADD_TIMEOUT_MS` | `15000` | Overall deadline for both calls. Keep below the client's 20 s timeout. |

### e2e server

`backend/test/e2eServer.ts` wires deterministic, keyword-driven fake `TaskExtractor` and
`TaskClassifier` implementations so instrumentation tests never call Google: "dentist" → `ready`;
"report" → `review` (duration 0.41); "fail" → the extractor throws (503).

## Android client

| File | Change |
| --- | --- |
| `client/shared/.../model/QuickAddModels.kt` | `QuickAddDraftRequest`, `QuickAddDraftResponse`, `QuickAddDraft`, `QuickAddAssignee` (kotlinx.serialization). |
| `client/shared/.../api/BuzerApiClient.kt` | `suspend fun quickAddDraft(request)` with its own 20 s timeout (the default is 5 s, mutations 15 s; the backend deadline is 15 s). Not added to `TaskBackendClient`: the dialog calls `EnforcementDependencies.apiClient(context)` directly. |
| `client/androidApp/.../quickadd/QuickAddDraftMapping.kt` | Pure: draft → `CreateTaskRequest` (same rules as `addTaskCreateRequest`, `timeZone` only when recurrence ≠ never); draft → `TaskEditorDraft` for the form; dictated text → fallback draft. |
| `client/androidApp/.../quickadd/QuickAddState.kt` | Pure state machine (JVM-tested): `Editing → Loading → Countdown → Creating → Created`, plus an `OpenForm(draft)` outcome; Undo → `Editing` with the text. |
| `client/androidApp/.../quickadd/QuickAddActivity.kt` + `QuickAddScreen.kt` | Compose dialog, `windowSoftInputMode=stateVisible|adjustResize`, field auto-focused, IME action Send. Summary card shows title, start, duration, project name, assignee. Creates through `AddTaskDependencies.createTaskAction(context)`. The countdown runs in the activity's `lifecycleScope`, so it continues in the background and stops only if the activity is destroyed. |
| `client/androidApp/.../ui/screens/AddTaskScreen.kt` | Optional `initialDraft: TaskEditorDraft? = null` seeds the editor; its `projectId` wins over the remembered project. `null` keeps today's behaviour. |
| `client/androidApp/.../MainActivity.kt` + `ui/App.kt` | Read an optional `EXTRA_QUICK_ADD_DRAFT` (draft JSON) next to `EXTRA_OPEN_ADD_TASK` and pass it to `AddTaskScreen`. |
| `client/androidApp/.../widget/AddTaskWidgetProvider.kt` + `res/` | PendingIntent targets `QuickAddActivity` (`FLAG_IMMUTABLE`). Label "🎤 Quick add". |
| `AndroidManifest.xml` | Declare `QuickAddActivity` (`exported=false`, `excludeFromRecents=true`, `taskAffinity=""`, `launchMode=singleTask`). |

Opening the form: the dialog starts a new `MainActivity` with `FLAG_ACTIVITY_NEW_TASK`, a unique
`buzer://quick-add/<uuid>` data URI (so the intent never matches an existing task root and a fresh
instance reads the extras in `onCreate`), `EXTRA_OPEN_ADD_TASK = true` and
`EXTRA_QUICK_ADD_DRAFT`, then finishes. No `CLEAR_TASK`: the form stacks on top of whatever the
owner has open (unsaved forms, blockers) instead of destroying it. When that form closes (saved,
discarded, back) its `MainActivity` finishes, so the owner returns to where they were and the
draft can never re-fill a later Add.

Dialog lifecycle (owner review fixes, 2026-11-19): an outside tap does not close the dialog;
Back during the countdown or create moves the dialog to the background like Home (the task is
still created); configuration changes (rotation, dark mode) do not recreate it.

Creation result: `CoordinatorActionResult.Success` → "Created", finish after 1 s. Any other
result → open the pre-filled form (the owner retries there). No new retry or queue logic.

## Privacy and security

The owner trusts Google and Sentry (owner review, 2026-11-18). The rules are only these:

1. **Key custody.** `GEMINI_API_KEY` exists only in the VPS environment: never in the APK,
   `BuildConfig`, git or logs. It is sent as the `x-goog-api-key` header, never as a `?key=` URL
   parameter. The existing redaction already covers it; a test locks that in.
2. **Nothing public.** Dictated text never goes into git (except the fixture sentences above),
   GitHub issues or other public places. VPS logs and Sentry may contain it.
3. **Billing enabled** on the Gemini API project before the key goes on the VPS (rollout gate in
   the runbook).
4. **Transport and limits.** Device → VPS uses the existing HTTPS + bearer token; VPS → Google is
   HTTPS. The existing global rate limit (60/min) applies; text is capped at 1000 chars.

## Testing

- Backend unit: policy table (every example row; 0.80/0.79, 0.60/0.59 boundaries; assignee
  membership; unscheduled delegation; start 4 vs 6 minutes in the past; repeat without a start →
  review); adapters with stubbed `fetch` (key in the header and not the URL, request body shape,
  thinking level, zero-padded keys, omitted questions, abort, non-2xx → typed error, malformed
  JSON); `listRecentExamples`; service (parallel calls, deadline, classifier failure → review,
  key → id mapping, log line); route (auth, validation, 503, 200 shape); redaction test for
  `x-goog-api-key`.
- Client JVM: shared model serialization; `QuickAddDraftMapping` both ways; `QuickAddState`
  transitions (ready → countdown → create; undo; edit; review, 503, network error and failed
  create → open form).
- Instrumentation (`scripts/e2e-real-backend.sh`): new `QuickAddRealBackendTest` with the fake
  extractor/classifier — ready creates the task; Undo creates nothing; review opens the form
  pre-filled; backend failure opens the form with the sentence as title. Full suite before done.
- Manual on the Pixel 10: Rambler dictation of the fixture sentences (including the Slovak and the
  delegated one) against the live VPS; check the Todoist result.

## Existing behaviour affected

- Widget tap target changes from `MainActivity`'s add-task screen to `QuickAddActivity`. No
  existing JVM or instrumentation test references the widget or `EXTRA_OPEN_ADD_TASK`
  (grep over `client/**/test*` and `client/**/androidTest*`, 2026-11-18).
- `AddTaskScreen` gains an optional `initialDraft` (default `null` = unchanged). Suites asserting
  add-task behaviour must stay green unchanged: `AddTaskScreenStateTest`, `AddTaskCreateFlowTest`,
  `AddTaskSubmitStateTest`, `AddTaskProjectLoadFeedbackTest`, `AddTaskAssigneePresentationTest`
  (JVM) and `AddTaskFakeBackendTest`, `EditTaskFakeBackendTest` (instrumentation).
- `MainActivity`/`App.kt` gain an optional draft extra; `EXTRA_OPEN_ADD_TASK` is unchanged.
- `backend/test/e2eServer.test.ts`, `backend/test/http/routes.test.ts` and
  `backend/test/redaction.test.ts` gain cases; no existing assertion changes.
