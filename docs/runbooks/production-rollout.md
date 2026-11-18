# Production Rollout & Canary Runbook

**Purpose:** Step-by-step procedure for deploying, verifying, and rolling out the Buzer Lean Observability system to production VPS and Android devices.

**Gate status:** The organization and projects listed below were provisioned per `docs/handoffs/2026-08-21-sentry-project-provisioning.md`. Credentials, GitHub integration, alert delivery, deployment, and the live canary remain operator-owned and pending until an operator records evidence in the rollout handoff.

---

## 1. Staged Rollout Overview

```text
Phase 1: Sentry Cloud Provisioning & Secrets Setup
   │
   ▼
Phase 2: Backend Production VPS Deployment
   │
   ▼
Phase 3: Android Release APK Build
   │
   ▼
Phase 4: Live Canary Smoke Verification (Device + VPS)
```

---

## 2. Step-by-Step Rollout Procedure

### Phase 1: Sentry Cloud Provisioning & Secrets Setup
1. **Verify Projects in Sentry**:
   - Organization: `jans-gi`
   - Project 1: `buzer-android` (`4511950606172240`)
   - Project 2: `buzer-backend` (`4511950617641040`)
2. **Obtain DSNs & API Tokens**:
   - `SENTRY_ANDROID_DSN`: Client Keys under `buzer-android` settings.
   - `SENTRY_BACKEND_DSN`: Client Keys under `buzer-backend` settings.
   - `SENTRY_AUTH_TOKEN`: Created under Org/User Settings with scopes `project:read`, `project:releases`, `org:read`.
3. **Configure Secrets**:
   - **Android Local Build**: Add `SENTRY_ANDROID_DSN=<dsn>` to `client/local.properties`, pass it as a Gradle property, or export it in the environment. Gradle resolves those sources in that order; the same order applies to `SENTRY_ENVIRONMENT` and `SENTRY_AUTH_TOKEN`.
   - **VPS Environment**: Add `SENTRY_BACKEND_DSN=<dsn>` to `/home/skclaw/PROJECTS/buzer-app/.env`.
   - **CI / Local Release Environment**: Set `SENTRY_AUTH_TOKEN` in environment for ProGuard mapping and source map uploads.
   - Do not set `SENTRY_RELEASE` in `local.properties` or the VPS `.env`: Android derives it from its version and Git SHA, and the VPS deployment script derives it after checkout.

---

### Phase 2: Backend Production VPS Deployment
1. SSH into the VPS host:
   ```bash
   ssh skclaw@<vps-ip>
   cd /home/skclaw/PROJECTS/buzer-app
   ```
2. Verify `.env` contains only the backend Sentry connection and environment settings:
   ```dotenv
   SENTRY_BACKEND_DSN=https://<key>@<org>.ingest.sentry.io/4511950617641040
   SENTRY_ENVIRONMENT=production-vps
   ```
   Do **not** add `SENTRY_RELEASE` here. After checkout, `scripts/deploy-vps.sh` exports `app.buzer@0.1.0+<git-sha-12>` and Docker Compose passes that exported value to the backend. A `SENTRY_RELEASE` already exported in the deploy shell takes precedence by design, so leave it unset for normal SHA-derived deployments.
3. Deploy the latest release using the deployment script:
   ```bash
   scripts/deploy-vps.sh
   ```
4. Verify backend health check returns 200 OK:
   ```bash
   curl -i http://127.0.0.1:18432/health
   ```
5. Check backend logs for clean Sentry initialization:
   ```bash
   docker compose logs --tail=50 backend
   ```

---

### Phase 3: Android Release APK Build
1. Set the SDK root in your local build environment:
   ```bash
   export ANDROID_HOME=/Users/svehla/Library/Android/sdk
   ```
2. Build the Android release APK:
   ```bash
   cd client
   ./gradlew :androidApp:assembleRelease
   ```
3. The current release build does not enable R8/minification, so no ProGuard mapping is produced or required. If a future release enables minification, set `SENTRY_AUTH_TOKEN`, upload the matching mapping, and verify symbolication before rollout.
4. Install the release APK onto the target physical Android device:
   ```bash
   adb install -r androidApp/build/outputs/apk/release/androidApp-release.apk
   ```

---

### Phase 4: Live Canary Smoke Verification
Perform the following smoke tests on the physical device and VPS:

1. **Native Feedback Form (Shake & UI Button)**:
   - Shake the physical Android device, or click `Report a bug` on the Home screen or Foreground Readiness gate.
   - Verify Sentry's native feedback dialog opens without permission prompts or crashes.
   - Enter a test description (e.g. `Canary smoke test feedback`) and tap **Send report**.
   - Verify submission succeeds and feedback appears in `buzer-android` in Sentry.

2. **Android Telemetry Verification**:
   - Check the event in Sentry `buzer-android`.
   - Verify:
     - Release tag matches `app.buzer@<version>+<sha>`.
     - Environment matches `production-device`.
     - Error Replay and native screenshot / view hierarchy are attached.
     - Breadcrumbs show recent `AppLog` lines and UI events.
     - If the build was minified, stack frames are properly symbolicated using the matching uploaded mapping.
     - **Zero secret leaks** (no bearer tokens, no API tokens, no cookies).

3. **Backend 5xx & Background Error Verification**:
   - Trigger a controlled 5xx route error or observe normal operation.
   - In Sentry `buzer-backend`, verify:
     - Release tag matches the SHA-derived `app.buzer@0.1.0+<git-sha-12>` printed by the deployment script.
     - Environment matches `production-vps`.
     - Tags include `request_id`, `route`, and `status_code`.
     - Request body, cookies, and user fields are absent/null.
     - **Zero secret leaks**.

---

### Phase 5: Voice Quick Add (Gemini)
Spec: `docs/superpowers/specs/2026-11-18-voice-quick-add-design.md`. API facts and live latencies:
`docs/notes/2026-11-18-gemini-quick-add-api-notes.md`.

1. **Gate: billing.** On https://aistudio.google.com/projects the Gemini project must show a paid
   tier (billing linked, prepaid credit > 0). Without credit the API stops answering and quick add
   falls back to the pre-filled add-task form.
2. **Key.** Create the key at https://aistudio.google.com/api-keys (new keys are limited to the
   Gemini API by default). Add it on the VPS to `/home/skclaw/PROJECTS/buzer-app/.env`:
   ```dotenv
   GEMINI_API_KEY=<key>
   ```
   Docker Compose loads `.env` through `env_file`. Optional tuning keys (defaults shown):
   `GEMINI_EXTRACT_MODEL=gemini-3.5-flash-lite`, `GEMINI_EXTRACT_THINKING_LEVEL=minimal`,
   `QUICK_ADD_TIMEOUT_MS=15000` (keep it below the app's 20 s timeout).
3. **Restart** with `scripts/deploy-vps.sh` (or `docker compose up -d` to pick up `.env` changes).
4. **Smoke test** from the VPS (token from the local `.env`, never pasted anywhere):
   ```bash
   curl -sS -X POST http://127.0.0.1:18432/quick-add/draft -H "authorization: Bearer $ANDROID_API_TOKEN" -H 'content-type: application/json' -d '{"text":"Call the dentist tomorrow at nine","timeZone":"Europe/Prague"}'
   ```
   Expect HTTP 200 with `status` `ready` or `review`; `503 quick_add_unavailable` means the key is
   missing or Gemini failed (check `docker compose logs backend | grep quick_add`).
