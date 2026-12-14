# Project Pulse

Slack-native task accountability service built per [PULSE-PLAN.md](PULSE-PLAN.md).

- **Slack Lists** is the task UI and human-facing record.
- **Postgres (Neon)** is the machine-facing state engine (rungs, idempotent nudges, snoozes, proofs, append-only verdicts, recurring rules, and telemetry).
- **Any capable LLM** drafts task proposals from `/pulse assign` and assesses submitted proof. Pulse is model-agnostic: Gemini directly, or any model on **OpenRouter** with one API key. The model is chosen in the dashboard, not in code.

## Core Principles

1. **No AI in the reminder engine.** Escalation timing, weekend skipping (`Asia/Dubai`, skips Friday & Saturday), snoozes, and leave pauses are strictly deterministic Postgres/date arithmetic.
2. **Nothing negative reaches an owner automatically.** Unclear or partial proof routes to the manager review queue; owners only receive negative feedback when a human clicks Send Back and writes the note.
3. **No external object storage.** Proof files stay in Slack; Pulse fetches private files via `url_private` with the bot bearer token, records SHA-256 fingerprints in `proofs`, passes bytes in memory to the model, and discards them.
4. **A link resolving is not proof of work.** Only a check of the actual claim auto-closes a task mechanically (a merged GitHub PR). Any other link returning HTTP 200 has its page content read against the task's "Done when" line first, so the manager always gets a real summary instead of a status code.
5. **Capability, not vendor, picks the model.** Text and links go to the cheap text model; images and scanned PDFs only ever go to a vision-capable one.
6. **Blocked goes quiet, not silent forever.** A blocked task leaves the due-date ladder but is checked back on, so a blocker that clears itself gets noticed.

## Quick Start

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment**
   Copy `.env.example` to `.env` and fill in your Slack tokens, Neon `DATABASE_URL`, one AI key (`GEMINI_API_KEY` or `OPENROUTER_API_KEY`), `DASHBOARD_SECRET`, and target Slack IDs. Keep `DRY_RUN=true` for initial validation.

3. **Run Postgres migrations**
   ```bash
   npm run db:migrate
   ```

4. **Create or inspect the Slack List**
   Create a canonical List (with explicit select colors) or verify an existing List's column IDs:
   ```bash
   npm run list:bootstrap -- --create "Project Pulse Tasks"
   # or inspect an existing PULSE_LIST_ID:
   npm run list:bootstrap
   ```

5. **Run tests & start**
   ```bash
   npm test
   npm run dev
   ```

## Choosing the AI model

Pulse does not depend on one vendor. The verification pipeline only needs a model that
returns JSON matching a schema, plus vision when the proof is an image or a scanned PDF.

**Providers**

| Provider | Key | Models |
|---|---|---|
| Gemini direct | `GEMINI_API_KEY` | Flash-Lite and Flash |
| OpenRouter | `OPENROUTER_API_KEY` | Every model on the platform, one key |

**Picking models.** Open the dashboard's **AI Models** tab. The picker lists the Gemini
options plus the live OpenRouter catalog, filtered to cost-efficient models (≤ $1/M input)
with a toggle to show the rest. Two slots are set separately:

- **Text & link model** — link page content, text and documents, and task drafting
- **Image & PDF model** — must be vision-capable; the list is filtered accordingly

Leave either on **Auto** and Pulse picks the cheapest catalogue model that can do the job,
so nothing breaks when a model id is retired. Choices are stored in Postgres
(`app_settings`) and apply to the next submission — no redeploy. Models that cannot
enforce a JSON schema are never offered, and OpenRouter router pseudo-models (priced
`-1`) are excluded so spend stays attributable.

**Cost control.** `tokens_in`, `tokens_out` and the charged cost are recorded per verdict,
and OpenRouter's reported cost is used in preference to a local estimate. For PDFs, leave
**PDF handling** on `auto`: OpenRouter then uses the model's own file reading and only
falls back to paid OCR (~$2/1,000 pages) when the model cannot read files at all. Pick
`mistral-ocr` explicitly only for scans. Changing the model never rewrites history —
`verdicts.model` keeps the model that actually made each decision.

## Required Slack App Scopes & Socket Mode

Enable **Socket Mode** and generate an App-Level Token (`xapp-...`) with `connections:write`.

Bot Token Scopes (`xoxb-...`):
- `lists:read`
- `lists:write`
- `chat:write`
- `im:write`
- `im:history` (for natural-language DMs to `@pulse`)
- `app_mentions:read` (for `@pulse` channel mentions)
- `commands` (`/pulse`)
- `users:read`
- `users:read.email` (matches Google OAuth sign-in emails to Slack users)
- `files:read`

In **Event Subscriptions** (delivered over Socket Mode, no public URL needed), subscribe to bot events:
- `app_mention`
- `message.im`

In Slack workspace settings, set **Data retention** to keep all files (including deleted files) to preserve the evidence trail.

## Proof submission

The **Mark done** modal offers three routes, any one of which is enough:

1. **A link** — preferred. Cheapest to check, and still live when someone looks later.
2. **A file** — pdf, docx, xlsx, md, txt (up to 3).
3. **An image** — png, jpg, jpeg (up to 3); read by the vision model.

A merged GitHub PR closes the task mechanically. Everything else is read against the
"Done when" line: `yes` with confidence ≥ 0.8 closes it, and anything less goes to the
manager's review queue. Nothing negative ever reaches the owner automatically.

## Blocked tasks

Tapping **Blocked** used to end every future reminder for that task. A blocker that
cleared itself was then never noticed, and Blocked was the quietest button in the DM.

Now it goes quiet rather than silent:

1. The owner taps **Blocked** and types why. The channel is told once, the row goes to
   `Blocked`, and reminders stop.
2. After `BLOCKED_CHECKIN_WORKDAYS` working days (default **4**, weekends excluded) the
   owner gets one DM: *"Still blocked?"* with three buttons — **Unblocked now**,
   **Still blocked**, **Mark done**.
3. **Still blocked** buys another quiet window. **Unblocked now** puts the row back to
   `In progress` and the normal ladder resumes.
4. Once a stretch reaches `BLOCKED_MANAGER_NOTIFY_AFTER` check-ins (default **2**), the
   manager is told **once** — a blocker nobody can clear is the manager's problem, not
   the owner's.

The check-in asks a question; it never says the work is late. Owners on leave are
skipped, and if anyone moves the row off `Blocked` in the Slack List directly, the next
sweep closes the episode — the List stays the human-facing record.

Every stretch is a row in `blocked_episodes`, so "blocked twice over" is countable, and
the **Blocked** card on the dashboard's Live Board shows how long each has been stuck,
the reason, check-ins so far and the next check-in date.

## Slash Commands (`/pulse`)

- `/pulse assign <prompt>` — Draft tasks with Gemini, resolve against workspace roster, edit/confirm in modal, write to Slack List
- `/pulse list [mine]` — Show open tasks grouped by owner
- `/pulse leave <YYYY-MM-DD|off> [@user]` — Pause or resume nudges for leave
- `/pulse recurring list | add | off` — Manage recurring task generation rules
- `/pulse dashboard` — Generate a 24-hour signed dashboard link (manager/admin)
- `/pulse sweep` — Trigger an immediate sync & escalation sweep (manager/admin)

## Deploying

### Before the first deploy

- [ ] Slack app created, **Socket Mode** on, app-level token (`xapp-`) with `connections:write`
- [ ] Bot scopes added and the app **installed by a workspace admin** (this is the slow step — ask early)
- [ ] `/pulse` slash command registered, pointing at the same app
- [ ] Slack List created and shared with the bot; copy its `F...` id
- [ ] Neon project created; use the **pooled** connection string
- [ ] One AI key: `GEMINI_API_KEY` or `OPENROUTER_API_KEY`
- [ ] Spend cap set in Google Cloud billing or OpenRouter before the first real call
- [ ] Slack data retention set to keep all files, including deleted files
- [ ] `DASHBOARD_SECRET` generated (32+ random characters)

### Deploy

```bash
# Render reads render.yaml: build = npm ci && npm run build, start = npm start
# Migrations run automatically at boot, against DATABASE_URL_UNPOOLED when set.
```

Set every `sync: false` variable in Render → Environment. `BASE_URL` must be the
service's public URL or `/pulse dashboard` cannot generate links.

### After the first deploy

- [ ] `GET /ping` or `HEAD /ping` returns `ok` (2 bytes, zero DB query) — point `cron-job.org` at `/ping` if staying on Render Free so cold DB wakes never trigger `Response data too big`
- [ ] `GET /healthz` returns `{"status":"ok"}` — it also reports `socketConnected` and `lastSweepAt`
- [ ] Google OAuth configured (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_EMAIL_DOMAINS=fractur.co,fcpathway.com,esqyre.com`) with Consent Screen set to **External** (so all 3–4 domains can sign in) and redirect URI `https://<your-app>.onrender.com/auth/google/callback`
- [ ] **Self-test safely before team rollout:** set `TEST_ONLY_USER_ID=U0CJLH1A3PF` (your Slack user ID) and `DRY_RUN=false` to verify live Slack DMs/nudges only to yourself, then clear `TEST_ONLY_USER_ID` when ready for the full team
- [ ] Connect **Claude.ai / Claude Desktop**: Settings -> Connectors -> Add custom connector -> `https://<your-app>.onrender.com/mcp` -> Sign in with Google
- [ ] Connect **Claude Code**: `claude mcp add --transport http pulse https://<your-app>.onrender.com/mcp`
- [ ] Logs show `[bolt] Socket Mode connected`, `[scheduler] active` and the `[ai] provider=…` line
- [ ] Pick models in the dashboard's **AI models** tab (Two-Way Voice Agent uses `GEMINI_LIVE_MODEL=gemini-3.8-live` and `GEMINI_VOICE=Puck`)

Dry run writes no nudge or check-in rows, so flipping it off does not swallow the first
real reminders.

### Moving off the free tier

Free spins down after 15 minutes idle and gives 750 instance hours a month — one
service, around the clock, with ~30 hours spare. Never add a second free service.
Move to Starter ($7) before the team depends on this.

## Render Deployment & Heartbeat

Deploy using [render.yaml](render.yaml) (or [Dockerfile](Dockerfile)). On the Render Free plan, point an external heartbeat pinger (e.g., cron-job.org or UptimeRobot) at `GET /healthz` every 10 minutes so the instance stays awake and Socket Mode + 15-minute cron sweeps continue running.
