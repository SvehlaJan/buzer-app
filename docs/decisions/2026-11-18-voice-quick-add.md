# Voice Quick Add: dictate a task from the home-screen widget, AI fills the gaps

Date: 2026-11-18
Status: Accepted — revised the same day after the owner reviewed the first version (see
"Revision" at the end). The Decision section below is the current one.

## Context

The owner wants to create Commitments by voice from the home screen without filling the full
add-task form. The existing `AddTaskWidgetProvider` (a single "Add strict task" button that opens
`MainActivity` on the add-task screen) is unused and can be repurposed.

Research done in the planning session (2026-11-15 → 2026-11-18):

- **Gboard Rambler** (Pixel 10, November 2026 Pixel Drop) gives high-quality, filler-free
  dictation inside any text field. It is a keyboard (IME) feature; there is no public API to start
  it from an app. It works in any app text field, which is all we need.
- **ML Kit GenAI Speech Recognition** (advanced mode on Gemini Nano, Pixel 10) is alpha; Slovak
  coverage unconfirmed. **ML Kit Prompt API** (Gemini Nano) is foreground-only, quota-limited,
  beta, and weaker than cloud Gemini at relative-date resolution. Neither is needed for the MVP.
- **Gemini Decision 1** (`gemini-decision-1`, Gemini Decisions API, launched 2026-11-11, v1beta)
  scores closed-set questions (multiple choice up to 255 options) and returns **calibrated**
  probabilities. It cannot extract free text (titles, dates).
- **Jev** is a TypeSafe AI product (not Google). It would add a second vendor and key for no
  benefit over Decision 1. Rejected.

## Decision

1. **Scope change.** Voice Quick Add joins the MVP "In scope" list (`AGENTS.md`). Spec:
   `docs/superpowers/specs/2026-11-18-voice-quick-add-design.md`. Plan:
   `docs/superpowers/plans/2026-11-18-voice-quick-add.md`.
2. **KISS is the tie-breaker.** When two designs work, pick the one with less new UI, state and
   code. The feature reuses the existing add-task form and the existing `POST /tasks` path.
3. **Speech-to-text is the keyboard's job.** The repurposed widget opens a small
   `QuickAddActivity` with a focused text field; the owner dictates with Gboard Rambler (or types).
   The app records no audio and needs no microphone permission. Any language: titles stay in the
   language spoken.
4. **AI runs on the VPS backend, with the key only on the VPS.** New read-only endpoint
   `POST /quick-add/draft`. Two Gemini calls run in parallel under one 15 s deadline:
   - **Gemini 3.5 Flash-Lite** (`gemini-3.5-flash-lite`, thinking level `minimal`, Interactions
     API with structured JSON output) extracts title, start time, an explicitly stated duration
     and repeat. The owner first chose Gemini 4 Hydrogen, but the live test (2026-11-18) showed
     13–28 s per call at `medium` and 8–10 s at `low` with "high demand" 503s, while Flash-Lite
     answered in 2.3–2.9 s with identical drafts. Hydrogen stays one env change away;
   - **Gemini Decision 1** (Decisions API) picks the **project**, the **duration** bucket and the
     **assignee** (owner or a collaborator), with calibrated probabilities. Its input includes the
     owner's 100 most recent tasks as examples.
   Model, thinking level and deadline are environment settings.
5. **Confidence is decided by code, not by the model's self-report.** The draft is `ready` only
   when: a title exists; the assignee probability is ≥ 0.80 and the assignee belongs to the chosen
   project; the project probability is ≥ 0.80; the start is explicit and not in the past (optional
   when the assignee is someone else); and, when there is a start, the duration is stated or its
   probability is ≥ 0.60. Everything else is `review`.
6. **Two outcomes only.** `ready` → 5-second countdown with Undo and Edit, then the existing
   `POST /tasks`; leaving the screen does not stop it. `review` — and also "not a task", AI errors,
   timeouts and network failures — opens the existing add-task form pre-filled with the draft
   (on errors the dictated sentence becomes the title). No chip UI, no separate error screens.
7. **Privacy: keep the key safe and keep data out of public places; nothing more.** The owner
   trusts Google and Sentry. The API key lives only in the VPS environment, travels in the
   `x-goog-api-key` header and is redacted from logs. Dictated text never goes into git, GitHub
   issues or anything public. Dictated text **may** appear in VPS logs and Sentry, and the backend
   logs one line per draft (text, draft, probabilities, latency) for threshold tuning.
8. **Billing is enabled on the Gemini API project** before rollout: cents per month, no free-tier
   quota surprises, and Google's terms allow only paid services for API clients serving EU users.

## Consequences

- One new external dependency (Gemini API) and one new secret (`GEMINI_API_KEY`) on the VPS. With
  the key unset, the endpoint answers `503` and the client opens the add-task form with the
  dictated sentence as the title.
- Gemini Decision 1 is on `v1beta`. A classifier failure gives a `review` draft, never a silent
  guess.
- The add-task form gains an optional pre-filled draft. `MainActivity` reads its intent extras
  only in `onCreate`, so the quick add dialog starts it as a fresh task.
- Backlog (explicitly out of the MVP): automated time-slot suggestions, description and checklist
  extraction, one-tap ML Kit recording, on-device Gemini Nano extraction.

## Revision (2026-11-18, owner review)

The first version of this decision (same date, commit `044188f` on the cloud planning branch)
chose a Flash-class extraction model, English only, chips inside the dialog for uncertain fields,
separate "not a task"/"AI unavailable" screens, a countdown that paused in the background, and
strict privacy rules (data minimization, no dictated text in Sentry, screenshot blocking,
`store: false`). After reviewing it the owner decided: Google and Sentry are trusted, quick add is
used rarely so a stronger model is worth it (Hydrogen), the design must follow KISS, and the
assignee, task-history examples and any-language input join the MVP. Items 2–8 above reflect those
answers. A live API test later that day replaced Hydrogen with Flash-Lite as the default
extraction model (owner choice, latency). Verified API facts and live results:
`docs/notes/2026-11-18-gemini-quick-add-api-notes.md`.
