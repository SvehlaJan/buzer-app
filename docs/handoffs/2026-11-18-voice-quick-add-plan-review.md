# Handoff: Voice Quick Add — Task 1 and owner plan review (2026-11-18)

Plan: `docs/superpowers/plans/2026-11-18-voice-quick-add.md`.
Checkbox status: Tasks 1–7 done; Task 8 key, live check and VPS deploy/smoke test done; billing
confirmation, Pixel dictation and the handoff box of Task 8 open.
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

Self-review minors (rotation, Back during the countdown) were re-graded by the fresh review
below and fixed.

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

## Fresh whole-branch review (2026-11-19, Opus reviewer subagent)

Verdict: "ready to merge with fixes". Fixed test-first (each new test failed before the fix):
- Critical: an outside tap or Back during the countdown/create silently dropped the task.
  `setFinishOnTouchOutside(false)`; Back during Countdown/Creating → `moveTaskToBack(true)`.
  Test `backDuringCountdownStillCreatesTheTask` RED→GREEN.
- Important: rotation/config change reset the dialog and cancelled the countdown. Manifest
  `configChanges` on `QuickAddActivity`. Test `rotationDuringCountdownStillCreatesTheTask` RED→GREEN.
- Important: `FLAG_ACTIVITY_CLEAR_TASK` wiped the owner's open forms/blockers. The form intent now
  uses `NEW_TASK` plus a unique `buzer://quick-add/<uuid>` data URI, so a fresh `MainActivity`
  stacks on top. Test `reviewFormLeavesTheOwnersOpenAddFormIntact` RED→GREEN.
- Important: the draft re-filled every later Add in that `MainActivity`. A form opened for a quick
  add draft now finishes its `MainActivity` when it closes (save, discard, back), returning the
  owner to where they were. Test `closingTheQuickAddFormClosesItsWindowSoTheDraftCannotRefillLaterAdds`
  RED→GREEN.
- Important: an extraction failure also reported a spurious `quick_add_classify_failed`. The
  classifier error is now reported only when extraction succeeded. Tests assert the exact marker
  lists (incl. the new "extraction OK, classifier deadline → review" case).
- Important: an empty/invalid `GEMINI_EXTRACT_THINKING_LEVEL` crashed the whole backend and a bad
  `QUICK_ADD_TIMEOUT_MS` made every draft abort. Empty = unset; invalid → default + warning;
  timeout must be an integer 1000–19000. New `backend/test/config.test.ts`.

Rulings on the review:
- Closing the quick add form finishes its `MainActivity` (instead of the reviewer's
  "consume the draft once in `BuzerApp`") — one mechanism fixes both re-seeding and the stacked
  window — cost if wrong: after saving, the owner lands on the launcher instead of the app's Home.
- `MainActivity` still re-reads the draft extra after recreation (rotation keeps the pre-fill);
  relaunch from Recents after process death can show a stale pre-filled form — cost: the owner
  discards it.
- Declined-to-judge items: background activity launch when a `review` arrives after the owner
  pressed Home (the app holds the overlay permission, which normally exempts it) — verify on the
  Pixel in Task 8; quick add bypassing `ForegroundReadinessGate` — product call for the owner;
  IME Send on multi-line field (Send button covers it); DST fold (pre-existing); prompt injection
  (owner-only).

Deferred minors (from the review): create failure opens the form without the error message;
non-2xx Gemini bodies not cancelled; abort during body read mislabelled; impossible dates like
`2026-11-31T09:00` roll over; timer not cleared if `listRecentExamples` throws; seeding persists
the AI's project as the remembered project; unknown project id stays selected; vacuous
`assertNoRecordedCall` when the call-log endpoint errors; review/ready device tests don't assert
start/duration/"Created"; spawned `MainActivity` not closed in teardown (possible cause of the
earlier `automatedReviewStartPreservesDirtyAddDraft` flake); `MAX_OPTIONS` slicing duplicated.

- Command: `cd backend && npm test && npm run build`
- Result: PASS
- Evidence: 46 files, 579 tests (after review fixes).

- Command: `ANDROID_TEST_CLASS=app.buzer.android.quickadd.QuickAddRealBackendTest scripts/e2e-real-backend.sh`
- Result: PASS
- Evidence: 8/8 (4 new review-fix tests failed before the fixes).

- Command: `scripts/e2e-real-backend.sh` (full, unfiltered, after review fixes)
- Result: PASS
- Evidence: 125/125 on pixel8Api34; the earlier `automatedReviewStartPreservesDirtyAddDraft` flake
  did not recur.

- Command: `cd client && ./gradlew :shared:testAndroidHostTest :androidApp:testDebugUnitTest :androidApp:assembleDebug`
- Result: PASS
- Evidence: BUILD SUCCESSFUL after review fixes.

Manual verification: none on a device yet (plan Task 8).

## Merge and VPS rollout (2026-11-22)

- Pushed `feature/voice-quick-add`; CI run 45000635060 green (client + backend).
- Merged into `master` as `9c95749` (`--no-ff`), pushed; master CI run 45000911101 green.
  Removed `.worktrees/voice-quick-add` and the local branch; the remote branches
  `feature/voice-quick-add` and `ccr-0ea14ff4-6n9fml` still exist.
- Deployed with `ssh oc-vps.taila50381.ts.net 'BUZER_REPO_DIR=/home/skclaw/PROJECTS/buzer-app
  ~/PROJECTS/buzer-app/scripts/deploy-vps.sh'`: checkout `9c95749`, container rebuilt, health OK.
  Untracked VPS files (`backup.log`, `client/local.properties.backup-20261120`) left untouched.

Verification:
- Command: smoke test from the VPS (bearer token read from `.env`, never printed):
  `POST http://127.0.0.1:18432/quick-add/draft` with three fixture sentences
- Result: PASS (endpoint live; Gemini key works)
- Evidence: HTTP 200 in 1.96–2.29 s (extract ~2.2 s, classify ~0.35 s). All three `review`:

| Sentence | Draft | Probabilities (project / duration / assignee) |
| --- | --- | --- |
| Call the dentist tomorrow at nine | *Call the dentist*, 2026-11-23 09:00 local, 15 min, Personal | 0.44 / 0.87 / 0.93 |
| Petra should buy milk | *Buy milk*, unscheduled, Home, assignee Me | 0.72 / 0.70 / 0.82 |
| Uh, the thing, you know | sentence as title, nothing else | — (not a task) |

  The `quick_add_draft` log line appears once per request with these values.

Observation: with the owner's real 100-task history, Decision 1's project confidence is well
below the 0.80 threshold, so most drafts will open the pre-filled form. "Petra" is not one of the
owner's Todoist collaborators, so the assignee stays the owner. Revisit the project threshold or
the example rows after real dictations (plan Task 8).

## Next recommended step

Plan Task 8 on the device: confirm the Gemini project shows a paid tier, install the app on the
Pixel 10, add the "🎤 Quick add" widget, dictate the spec fixtures with Rambler (incl. Slovak and
a real collaborator), check the background-launch case (a `review` arriving after pressing
Home), then tune `PROJECT_THRESHOLD` from the `quick_add_draft` log lines.
