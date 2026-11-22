# Gemini APIs for Voice Quick Add — verified shapes (plan Task 1)

Date: 2026-11-18
Plan: `docs/superpowers/plans/2026-11-18-voice-quick-add.md` Task 1
Spec: `docs/superpowers/specs/2026-11-18-voice-quick-add-design.md`

## Sources

Fetched 2026-11-18 from the official Markdown versions listed in `https://aistudio.google.com/llms.txt`
(reachable from the dev machine; the planning session's network could not reach them):

- Decisions guide: `https://aistudio.google.com/docs/decisions-api.md`
- Gemini Decision 1 model page: `https://aistudio.google.com/docs/models/gemini-decision-1.md`
- Interactions API create (v1): `https://aistudio.google.com/api-reference/interactions-api/create-interaction.md?api-version=v1`
- Interactions overview (storage/retention): `https://aistudio.google.com/docs/interactions-overview.md`
- Structured outputs: `https://aistudio.google.com/docs/structured-output.md`
- Models list, pricing, 3.5 Flash-Lite notes: `docs/models.md`, `docs/pricing.md`, `docs/whats-new-gemini-3.6.md`
- Gemini 4 Hydrogen: `docs/models/gemini-4-hydrogen.md`, `docs/whats-new-gemini-4-hydrogen.md`
- Terms: `https://aistudio.google.com/docs/terms.md` (sections "Unpaid Services" / "Paid Services")
- Context7 `/websites/ai_google_dev_gemini-api` confirmed the `generateContent` structured-output
  shape and the `interactions` endpoint; it had nothing on the Decisions API.

## Gate result

**PASS.** Gemini Decision 1 `choice` questions return calibrated per-option probabilities that sum
to 1, for 2–255 options. The spec's confidence design (project ≥ 0.80, duration ≥ 0.60) stands.

## Common

- Base URL `https://generativelanguage.googleapis.com`.
- Auth header `x-goog-api-key: <key>` on every call. No `?key=` URL parameter is needed anywhere.
- `Content-Type: application/json`.

## (a) Extraction — Interactions API v1

Google's docs index now says: "Use the Interactions API as the default… `generateContent` is still
supported for existing integrations, but is considered a legacy API." The Interactions API is
available on stable `v1`. This is a new integration, so the extractor uses
`POST /v1/interactions`, not `generateContent` (spec amended, see the end of this note).

Request:

```json
{
  "model": "gemini-3.5-flash-lite",
  "system_instruction": "<extraction rules + current local date/weekday/time + time zone>",
  "input": "<dictated text>",
  "generation_config": { "thinking_level": "minimal" },
  "response_format": {
    "type": "text",
    "mime_type": "application/json",
    "schema": { "type": "object", "properties": { "...": "..." }, "required": ["..."] }
  }
}
```

Response (values redacted to types; **confirmed by the live check on 2026-11-18**):

```json
{
  "id": "string",
  "model": "string",
  "object": "interaction",
  "status": "completed",
  "service_tier": "standard",
  "created": "ISO timestamp",
  "updated": "ISO timestamp",
  "steps": [
    { "type": "thought", "signature": "<opaque base64>" },
    { "type": "model_output", "content": [ { "type": "text", "text": "<JSON string>" } ] }
  ],
  "usage": { "total_input_tokens": "int", "total_output_tokens": "int", "total_thought_tokens": "int",
             "total_tokens": "int", "input_tokens_by_modality": [], "output_tokens_by_modality": [] }
}
```

Read the text of the last `model_output` step and `JSON.parse` it. A `thought` step (no
`content`, only an opaque `signature`) comes first when the model thinks; ignore it. The JSON
text is sometimes pretty-printed, sometimes compact. Anything else (status other than
`completed`, no `model_output` text, invalid JSON) is an extraction failure.

Rules that change the plan/spec:

1. **Storage.** By default the Interactions API stores every request and response
   (`store=true`): 55 days on the paid tier (configurable 7–55 days in AI Studio), 1 day on the
   free tier. The owner trusts Google (review, 2026-11-18), so the adapter does not set `store`.
   Send `store: false` if that ever changes (it is incompatible only with `background` mode).
2. **No `temperature`.** On Gemini 3.5+ and Gemini 4 models `temperature`, `top_p` and `top_k` are
   deprecated and ignored; out-of-range values return 400 and future models will reject them
   ("Remove these parameters from all requests"). The original plan's `temperature: 0` is dropped.
   **Thinking level:** sent from `GEMINI_EXTRACT_THINKING_LEVEL`. Flash-Lite defaults to
   `minimal` (what quick add sends); Hydrogen supports `low`, `medium`, `high` (default) and
   `xhigh` but not `minimal`. Thinking is what made Hydrogen slow in the live test (350–1,000
   thought tokens per call).
3. **Schema subset.** Supported: `string`, `number`, `integer`, `boolean`, `object`, `array`,
   nullable via a type array (`{"type": ["string", "null"]}`), `enum` (strings and numbers),
   `required`, `additionalProperties`, `minimum`/`maximum`, `format` (`date-time`, `date`, `time`).
   **Ignored by the server:** `minLength`/`maxLength`, `minProperties`/`maxProperties`,
   `uniqueItems`. Zod on our side enforces lengths (title ≤ 120 chars) and the `startLocal` format.

Legacy alternative, only if the Interactions API misbehaves in the live check:
`POST /v1beta/models/{model}:generateContent` with
`generationConfig: { responseMimeType: "application/json", responseSchema: {...} }`; the answer is in
`candidates[0].content.parts[0].text`. It does not store requests server-side.

Error body seen live (HTTP 503, 2026-11-18):
`{"error":{"code":"service_unavailable","message":"<model> is currently experiencing high demand, spikes in demand are usually temporary. Please try again later."}}`
— note `code` is a **string** here, unlike the classic Google `{"error":{"code":<int>,…}}`. The
adapter reads only the HTTP status (KISS); a 503 simply sends the owner to the pre-filled form.

## (b) Classification — Decisions API (`gemini-decision-1`)

`POST /v1beta/decisions` (v1beta only). One request carries both questions over one shared input.

Request:

```json
{
  "model": "gemini-decision-1",
  "input": "Today is <weekday> <YYYY-MM-DD>.\nTask: <dictated text>",
  "questions": {
    "project": {
      "type": "choice",
      "instructions": "Which of the owner's Todoist projects does this task belong in?",
      "criteria": { "p000": "Personal", "p001": "Work", "…": "…" }
    },
    "duration": {
      "type": "choice",
      "instructions": "How long will doing this task most likely take?",
      "criteria": { "m015": "15 minutes", "m030": "30 minutes", "…": "…", "m240": "4 hours" }
    },
    "assignee": {
      "type": "choice",
      "instructions": "Who should do this task?",
      "criteria": { "u000": "me, the person dictating", "u001": "Petra", "…": "…" }
    }
  }
}
```

The real `input` also carries the owner's 100 most recent tasks as example rows
(`title | project | duration | assignee`) between the date line and the new task (spec,
"Classification").

Response (types only):

```json
{
  "answers": {
    "project":  { "type": "choice", "choice": "string", "probabilities": { "<key>": "number" }, "confidence": "number" },
    "duration": { "type": "choice", "choice": "string", "probabilities": { "<key>": "number" }, "confidence": "number" }
  },
  "usage": { "total_input_tokens": "int", "total_output_tokens": 0, "total_tokens": "int" }
}
```

Facts that shape the adapter:

- Choice `criteria` maps option key → description; `""` is allowed when the key is
  self-explanatory. We send project and collaborator names as descriptions and opaque keys, so
  Todoist ids stay on the VPS (simpler mapping, not a privacy rule any more).
- Option key: 1–128 characters (≤ 512 UTF-8 bytes), internal ASCII spaces allowed, no leading or
  trailing spaces, no control characters. Question key: `[A-Za-z0-9_-]+`, ≤ 64 chars.
- **The API sorts option keys alphabetically (UTF-8 byte order) and breaks exact probability ties to
  the alphabetically first key.** Plain `p0…p10` would sort `p10` before `p2`. Keys are therefore
  zero-padded: projects `p000…p254` (mirror order), durations `m015…m240` (numeric order). Ties then
  break towards mirror order / the shorter duration.
- 2–255 options per choice question, 1–1,000 questions per request, 262,144-token context. Shared
  input is billed once per request. Projects are capped at 255 (spec). **Fewer than 2 options:**
  the question is omitted; 1 project → it is chosen with probability `1` (deterministic, not a
  model guess); 0 projects → no project, draft `review`. Same for the assignee question when the
  owner has no collaborators.
- Probabilities sum to 1 over the options; `confidence` = top option's probability. Choice
  questions always spread probability over the options even when none fits, so thresholds stay in
  code (as the spec already does).
- `input` is a string or content blocks; adjacent text blocks are concatenated with no separator.
  Context (today's date) and the dictated text go into one string with explicit newlines.
- Errors: `400` with `{"error":{"code":"safety"|"prohibited_content"|"blocklist"|…,"message":…}}`
  when safety filters block the input; `400` naming the violated rule for limit/key errors. The
  adapter maps every non-2xx to `QuickAddUpstreamError { status }` without the body.
- Google's own best-practice list says to treat input as untrusted (it can argue for its own
  classification). Our thresholds plus the undo window are the second check.

## Model choice

| Setting | Value | Why |
| --- | --- | --- |
| `GEMINI_EXTRACT_MODEL` | `gemini-3.5-flash-lite`, thinking `minimal` (owner choice after the live test) | Stable, structured outputs, positioned for "structured JSON parsing"; 2.3–2.9 s per call live, same drafts as Hydrogen on the fixtures. $0.30 / 1M input, $2.50 / 1M output. |
| Quality alternative | `gemini-4-hydrogen`, thinking `low` | Stable, Google's recommended general-purpose model. Live: 8–10 s at `low`, 13–28 s at `medium`, and "high demand" 503s. $1.50 / $7.50. Switch via env if Flash-Lite makes date mistakes on real dictations. |
| Decision model | `gemini-decision-1` (constant) | Only model the Decisions API accepts. Paid tier $0.10 / 1M input tokens, 0 output tokens. |

At a few dictations a week the cost stays well below one cent per dictation.

## Data-use terms (paid tier)

Link: `https://aistudio.google.com/docs/terms#data-use-paid`.

- The Gemini API is a **Paid Service only when called through a Cloud project with an active
  billing account**.
- Paid: Google does not use prompts or responses to improve its products; it logs them for a
  limited period only for abuse detection and legal requirements (Data Processing Addendum).
  The Decision 1 pricing table states "Used to improve our products: No" for the paid tier.
- Unpaid: content is used to improve Google products and human reviewers may read it.
- EEA/Switzerland/UK: the paid-tier data terms apply to unpaid quota too, and the terms say only
  Paid Services may be used when making API clients available to users there. The owner is in
  `Europe/Prague`; the spec's billing gate stays mandatory regardless.

## Live check — done 2026-11-18 (~21:30 UTC)

How: a script ran on the VPS over SSH, read `GEMINI_API_KEY` from `~/PROJECTS/buzer-app/.env`
(printed only its length) and called both APIs from the VPS with the full extraction schema and
prompt rules from the spec, and a Decision 1 request with three questions (project: Personal,
Work, Health, Family; duration buckets; assignee: me, Petra) plus four made-up recent tasks.
Times are `curl` `time_total` from the VPS.

Extraction (`/v1/interactions`, all HTTP 200 unless noted):

| Model / thinking | Dentist | Quarterly report Fri 8 | Gym Mon 7, 90 min | Thought tokens |
| --- | --- | --- | --- | --- |
| `gemini-4-hydrogen` / `medium` | 28.1 s, 14.5 s | 21.3 s | 23.1 s | 350–1,019 |
| `gemini-4-hydrogen` / `low` | 7.7 s | 10.4 s | **503** high demand | ~180 |
| `gemini-3.8-flash` / `low` | **503** | **503** | **503** | — |
| `gemini-3.5-flash-lite` / `minimal` | 2.3 s | 2.6 s | 2.9 s | 0 |

Hydrogen `medium` also did "Zavolať zubárovi zajtra o deviatej" in 15.4 s and "Petra should buy
milk" in 13.1 s. Every successful call returned the correct draft, identical across models:
dentist → `Call the dentist`, `2026-11-19T09:00`, explicit; report → `2026-11-20T08:00` (Friday),
explicit; gym → `Gym`, `2026-11-23T07:00`, 90 min stated, `weekly`; Slovak → title `Zavolaj
zubárovi` (imperative, Slovak kept); Petra → `Buy milk`, start `missing`. Owner chose Flash-Lite
as the default.

Decision 1 (`/v1beta/decisions`): 0.51 s and 0.21 s, HTTP 200, shape exactly as documented
above (`answers.<key>.{type, choice, probabilities, confidence}`, `usage` with 0 output tokens).

| Sentence | Project | Duration | Assignee |
| --- | --- | --- | --- |
| Call the dentist tomorrow at nine | Personal 0.75 (Health 0.23) | 15 min 0.88 | me 0.997 |
| Petra should buy milk | Family 0.999 | 30 min 0.57 (15 min 0.40) | Petra 0.993 |

With only four example tasks the dentist project stayed below the 0.80 threshold (→ `review`);
real history should sharpen it — check in Task 8. The Petra draft would be `ready` (unscheduled
delegation, duration not needed).

Scripts used (scratch, not committed): one `ssh <vps> 'bash -s' < script` run per check; the key
never left the VPS and was never printed.

## Amendments applied to the spec and plan (owner review, 2026-11-18)

1. Extractor: Interactions API `v1` instead of `generateContent`, model `gemini-3.5-flash-lite`
   (Hydrogen was chosen first and replaced after the live latency test).
2. No `temperature` (deprecated); `thinking_level: "minimal"` from config.
3. Decision option keys zero-padded (`p000`, `m015`, `u000`) because the API sorts keys
   alphabetically.
4. Fewer than 2 options: the question is omitted (see above).
5. `store` is left at its default; the strict privacy rules were dropped by the owner.
6. A third Decision 1 question picks the assignee; the input carries recent tasks as examples.
