# Handoff: Voice Quick Add — Task 1 and owner plan review (2026-11-18)

Plan: `docs/superpowers/plans/2026-11-18-voice-quick-add.md`.
Checkbox status: Task 1 done (including the live check); Task 8 key and live-check steps done;
Tasks 2–7 and the rest of Task 8 open.
Spec: `docs/superpowers/specs/2026-11-18-voice-quick-add-design.md` (revised).
Decision: `docs/decisions/2026-11-18-voice-quick-add.md` (revised, with a "Revision" section).

## What this session did

1. Found the plan on the remote-only cloud branch `origin/ccr-0ea14ff4-6n9fml` (commit `044188f`).
   Created worktree `.worktrees/voice-quick-add` on new branch `feature/voice-quick-add` from
   `master` (`8c7a773`) and cherry-picked the planning commit (`2b373b2`).
2. Executed plan Task 1 (API gate): fetched the official Gemini docs (reachable from the dev
   machine) and wrote `docs/notes/2026-11-18-gemini-quick-add-api-notes.md`. Gate **PASS**:
   Decision 1 `choice` questions return calibrated per-option probabilities.
3. The owner paused implementation and reviewed the plan with a grilling session. Decisions:
   - Privacy: keep only key custody and "nothing public"; Google and Sentry are trusted.
   - AI: Gemini 4 Hydrogen (thinking `medium`) for extraction + Decision 1 for project,
     duration and assignee; 15 s deadline; model/thinking/deadline are env settings.
     **Changed after the live test (step 5):** extraction default is now
     `gemini-3.5-flash-lite` / `minimal`.
   - Decision 1 input includes the owner's 100 most recent tasks as examples.
   - KISS: two outcomes only. `ready` → 5 s countdown with Undo and Edit (keeps running in the
     background); everything else (review, not a task, errors, timeouts) → existing add-task
     form pre-filled (sentence as title when there is no draft).
   - Fields: core (title, start, duration, repeat, project) + assignee, with auto-create for
     collaborators when p ≥ 0.80 and they belong to the project. No description/checklist.
   - Any language (Slovak included). Billing enabled on the Gemini project.
4. Rewrote the decision, spec and plan accordingly; updated the API notes.
5. The owner created the Gemini key and put it in the VPS `.env`. Ran the live check from the VPS
   over SSH (the script read the key from `.env` and printed only its length). Hydrogen took
   13–28 s at `medium` and 8–10 s at `low` (one "high demand" 503); 3.8 Flash returned 503 on
   every call; Flash-Lite answered in 2.3–2.9 s with identical, correct drafts; Decision 1 took
   0.2–0.5 s. The owner chose Flash-Lite as the default. Docs updated with the results.

## Files changed (all uncommitted on `feature/voice-quick-add`)

- `docs/notes/2026-11-18-gemini-quick-add-api-notes.md` (new)
- `docs/decisions/2026-11-18-voice-quick-add.md`
- `docs/superpowers/specs/2026-11-18-voice-quick-add-design.md`
- `docs/superpowers/plans/2026-11-18-voice-quick-add.md`
- `docs/handoffs/2026-11-18-voice-quick-add-plan-review.md` (this file)

## Facts checked in code while revising

- `POST /tasks` already accepts floating local `dueDatetime`, `assigneeId`, `recurrencePreset`,
  `timeZone`; `resolveDueInstant` parses floating `YYYY-MM-DDTHH:mm` in a time zone.
- Redaction already treats `x-goog-api-key` as a credential (`isCredentialKey` strips `-`/`_`
  and matches `endsWith("apikey")`); the plan only adds a test.
- `AddTaskScreen` starts from `TaskEditorDraft(title = "")`; the owner's tasks need a complete
  schedule, someone else's may be unscheduled (`validateTaskEditor`).
- `MainActivity` reads `EXTRA_OPEN_ADD_TASK` only in `onCreate` → the dialog opens the form with
  `FLAG_ACTIVITY_NEW_TASK | FLAG_ACTIVITY_CLEAR_TASK`.
- Client HTTP timeouts: default 5 s, mutations 15 s → quick add gets its own 20 s.
- e2e fixture projects are "Test Personal" / "Test Shared"; collaborators "Me" / "Wife".
- The mirror `todoist_tasks` has title, project_id, parent_id, assignee_id, duration_minutes,
  completed_at, deleted_at, updated_at — enough for the recent-task examples.

## Verification

- Command: `curl https://aistudio.google.com/llms.txt` and the linked `.md` pages
- Result: PASS
- Evidence: Decisions API, Interactions API v1, Hydrogen model and terms pages fetched; facts in
  the API notes.

- Command: `ssh oc-vps.taila50381.ts.net 'bash -s' < gemini-live-check.sh` and
  `… < gemini-latency-check.sh` (scratch scripts; key read from the VPS `.env`, never printed)
- Result: PASS
- Evidence: Interactions v1 and Decisions v1beta answered HTTP 200 with the documented shapes
  (plus a `thought` step before `model_output`); latency table in the API notes. 503 "high
  demand" seen for `gemini-3.8-flash` (3/3) and `gemini-4-hydrogen` (1/4 at `low`).

- Command: tests
- Result: SKIPPED
- Evidence: documentation-only change.

## Assumptions

- Billing: the owner was given the setup steps; the paid tier itself was not verified from here
  (plan Task 8 has an unchecked step for it).
- The recent-task examples (100 rows) fit comfortably in Decision 1's 262k-token context.
- The 0.80 project threshold may be strict: with four example tasks the dentist fixture scored
  0.75. Real history should help; revisit in Task 8.

## Next recommended step

(Superseded by the implementation section below.)

## Implementation (Tasks 2–7), same session

Executed inline with `superpowers:executing-plans`; ledger in the git-ignored
`.superpowers/sdd/2026-11-18-voice-quick-add/progress.md` (deleted after the run).

Commits on `feature/voice-quick-add`: `8508fc9` policy, `05e889f` Gemini adapters (+ redaction
fix), `de36296` endpoint/config/e2e fakes/runbook, `4fd4519` client API, `adce38f` dialog +
pre-filled form + widget, `b1e5643` instrumentation tests. Not pushed.

Rulings made during implementation (each with its cost if wrong):
- Redaction: plain-text `x-goog-api-key: <v>` was not redacted; `KEY_VALUE_PATTERN` now also
  matches `api-key`/`apikey`/`*-api-key` (cost: over-redaction of harmless `*-api-key` strings).
- Both Gemini calls always start in parallel; the classification is ignored when `isTask=false`
  (cost: one ~$0.00004 Decision 1 call per non-task).
- A `ready` delegation whose project cannot carry the assignee is downgraded to `review`.
- The per-draft log line goes to the Fastify request logger (stdout); `BackendObservability.info`
  drops `text`/`title` keys.
- `AddTaskScreen` takes `quickAddDraft: QuickAddDraft?` (public) instead of the internal
  `TaskEditorDraft` the plan named (would not compile).
- The dialog state is a pure reducer (`reduceQuickAdd`); the activity owns the 1 s ticker.
- Route tests live in `backend/test/http/quickAddRoute.test.ts`.

Deferred minors (self-review):
- Rotating the phone while the dialog is open recreates it and loses the typed text.
- Back during the countdown closes the dialog without creating the task (Home still creates).

Verification:
- Command: `cd backend && npm test && npm run typecheck && npm run build`
- Result: PASS
- Evidence: 45 files, 568 tests.

- Command: `cd client && ./gradlew :shared:testAndroidHostTest :androidApp:testDebugUnitTest :androidApp:assembleDebug`
- Result: PASS
- Evidence: BUILD SUCCESSFUL (includes `BuzerApiClientQuickAddTest`, `QuickAddDraftMappingTest`,
  `QuickAddStateTest`; existing add-task suites unchanged).

- Command: `ANDROID_TEST_CLASS=app.buzer.android.quickadd.QuickAddRealBackendTest scripts/e2e-real-backend.sh`
- Result: PASS
- Evidence: 4/4 on pixel8Api34 (first run failed only because the test read the metadata-only
  `/__calls` log; fixed to `/__calls/full`).

- Command: `scripts/e2e-real-backend.sh` (full, unfiltered)
- Result: PASS with one flake
- Evidence: 120/121; `BlockerActivityFakeBackendTest.automatedReviewStartPreservesDirtyAddDraft`
  ("Activity never becomes RESUMED") passed on a class rerun, 44/44.

- Command: final whole-branch review
- Result: self-review only (no reviewer subagent was requested in this session)
- Evidence: no key in log/capture paths; findings above.

Manual verification: none on a device yet (plan Task 8).

## Next recommended step

Push `feature/voice-quick-add` and check CI, merge to `master`, then plan Task 8: confirm billing
shows a paid tier, deploy to the VPS (the key is already in `.env`), smoke test
`/quick-add/draft`, install on the Pixel 10 and dictate the spec fixtures.
