# Project Pulse — Build & Deploy Plan

Slack-native task accountability. Slack Lists is the task store, a small service is the brain,
Gemini reads the proof. ClickUp is out of the picture entirely.

**Stack:** Slack Pro · Slack Lists · one service on Render · Postgres (Neon) · Gemini API. Four services, no object storage.
**Target:** working reminders in week 1, full loop by week 4
**Audience for this doc:** me, and whoever picks this up after me

---

## 1. Why this is simpler than the ClickUp version

| | ClickUp version | This version |
|---|---|---|
| Where tasks live | ClickUp, mirrored into Slack | Slack Lists, natively |
| What the team learns | A second tool | Nothing |
| Integrations to maintain | ClickUp API + Slack API | Slack API only |
| Task UI to build | A web console | Already built by Slack |
| Permissions model | Two systems to reconcile | One |
| Cost | ClickUp seats + hosting | Hosting only |

The big win: **we no longer build a task UI.** Slack Lists already gives us a table with assignees,
due dates, status, a board view and a thread per row. We build only the parts Slack does not have:
the escalation ladder, the proof capture, and the AI reading.

The thing to accept in exchange: Slack Lists has **no recurring tasks** and no dependencies. If recurring
work matters, our scheduler re-creates those rows itself. That is a small job, but it is on us.

---

## 2. Core architecture decision: Lists is the surface, Postgres is the engine

This is the single most important call in the whole build, so it goes first.

**Slack Lists holds the truth about the work:** title, owner, due date, status, definition of done.
People see it, edit it, filter it. It is the UI and the record.

**Postgres holds the truth about our process:** which rung of the escalation ladder each task is on,
when we last nudged, snooze windows, proof records, every AI verdict and its reasoning.

Why not keep everything in Lists: there is nowhere sane to put "last nudged at 09:00 Tuesday, rung 2 of 4"
without polluting the board with machine columns people have to look at. And Slack is a messaging product,
not a database we can query transactionally. If a redeploy restarts the process mid-sweep, Postgres is what
stops us double-nudging the whole team.

**Rule to hold on to:** a human-facing fact belongs in the List, a machine-facing fact belongs in Postgres,
and the task ID is the join key.

---

## 3. System shape

```
                       ┌─────────────────────────────────┐
                       │   SLACK (the only surface)      │
                       │  List board · DMs · modals      │
                       └───────┬─────────────────▲───────┘
                               │                 │
                 reads/writes  │                 │  DMs, buttons, modals
                 slackLists.*  │                 │  chat.postMessage, views.open
                               ▼                 │
                    ┌──────────────────────────────────┐
                    │   PULSE SERVICE (one container)  │
                    │                                  │
                    │  • Slack Bolt app (Socket Mode)  │
                    │  • Scheduler, in-process cron    │
                    │  • Verification pipeline         │
                    └───┬──────────────┬───────────┬───┘
                        │                          │
                        ▼                          ▼
                  ┌──────────────┐          ┌──────────┐
                  │   Postgres   │          │  Gemini  │
                  │ state, audit │          │   API    │
                  │ hashes       │          │          │
                  └──────────────┘          └──────────┘

   Proof files stay in Slack. We store the file ID and a hash, not bytes.
```

One container, two managed dependencies. No web server to expose, because Socket Mode means
Slack connects out to us rather than us standing up a public URL.

---

## 4. The Slack List schema

One List per team or project. Keep the column set small: every extra column is a field somebody
has to fill in and will not.

| Column | Type | Who sets it | Notes |
|---|---|---|---|
| Task | text | human or AI draft | The title |
| Owner | user | human or AI draft | Must be a real workspace member |
| Due | date | human or AI draft | |
| Status | select | both | `Not started` · `In progress` · `Submitted` · `Done` · `Blocked` |
| Done when | text | AI drafts, human approves | **The definition of done. Everything depends on this.** |
| Proof | **attachment** | bot | Native attachment column. Holds Slack file IDs directly, so the proof shows in the row |
| Proof link | link | bot or human | For PRs, docs, deployed pages. Kept separate so the checker knows which is which |

Two Slack API quirks to design around, both found the hard way by other people:

- **Every option in a `select` column needs a colour set, or `slackLists.create` fails.** Define the
  status colours explicitly in the schema.
- Columns are addressed by **`column_id`**, not by display name. Read the schema once at startup,
  cache the name to ID map, and never hardcode IDs in source.

### Postgres

```
tasks         slack_list_id, slack_item_id (PK), title, owner_slack_id,
              due_date, status, done_when, created_by, created_at

nudges        task_id, rung (0-4), sent_at, slack_ts, snoozed_until

proofs        task_id, kind (file|link), slack_file_id, sha256,
              original_filename, url, submitted_by, submitted_at

verdicts      proof_id, tier (machine|assisted|declared), outcome,
              confidence, model, summary, reasoning, tokens_in,
              tokens_out, decided_at, human_override, overridden_by

people        slack_user_id, display_name, tz, active, on_leave_until
```

`verdicts` is deliberately append-only. We never update a verdict, we write a new one. That is the
audit trail, and at a compliance firm it is the thing that makes this defensible.

---

## 5. Slack app setup

Create at api.slack.com/apps, from scratch, in the company workspace. An admin has to approve install.

### Bot token scopes

| Scope | What it is for |
|---|---|
| `lists:read` | Read list schema and rows |
| `lists:write` | Create and update rows, create the list |
| `chat:write` | Post messages and DMs |
| `im:write` | Open DM conversations |
| `commands` | The `/pulse` slash command |
| `users:read` | Map Slack users, display names |
| `files:read` | **Required by `file_input`**, and to download submitted proof |
| `files:write` | Only if the bot posts files back |

### Connection mode

**Socket Mode.** Needs an app-level token with `connections:write`. The payoff is no public URL, no
inbound webhook to secure, and it works identically from a laptop during development and from Render
in production. The tradeoff is a long-lived websocket, which means the process must be always-on.
Render Starter is always-on, so this is fine.

### Lists API: methods and limits

| Operation | Method | Rate tier |
|---|---|---|
| Create the list | `slackLists.create` | Tier 2, 20+/min |
| Read rows | `slackLists.items.list` | Tier 2, 20+/min |
| Read one row | `slackLists.items.info` | Tier 2 |
| Add a row | `slackLists.items.create` | Tier 3, 50+/min |
| Update cells | `slackLists.items.update` | Tier 3 |

**Poll the list, not the row.** Tier 2 at 20 calls a minute is plenty for one paginated read of a list
every few minutes, and nowhere near enough to check 200 tasks individually. One read, diff in memory,
act on the diff.

Note that `slackLists.items.deleteMultiple` is all-or-nothing: it returns a single ok or a single error
with no per-item result array, so partial failures cannot be reported. Delete one at a time if you need
to know what happened.

---

## 6. The notification engine

This is the part Slack cannot do for us. Workflow Builder on Pro has no conditional branching, so the
ladder lives in our code.

### The sweep

Runs every 15 minutes. Timezone `Asia/Dubai`. Skips Friday and Saturday.

```
1. Read the whole list (one paginated call)
2. Upsert rows into Postgres
3. For each open task, work out which rung it should be on:
      due - 2 days, 16:00   → rung 1, friendly DM
      due day, 09:00        → rung 2, due today
      due + 1 day, 09:00    → rung 3, overdue, firmer
      due + 3 days, 09:00   → rung 4, channel post + manager summary
4. Skip if: already nudged at this rung, snoozed, owner on leave, status Done or Submitted
5. Send, record in nudges with the Slack ts
```

Idempotency is non-negotiable. The check is always "have we already sent rung N for this task",
read from Postgres, never "did the cron tick fire". A redeploy at 09:00 must not re-nudge everyone.

### Stagger the sends

Slack Pro removes the free plan's 90-day limit but the platform still rate limits aggressive senders.
Spread DMs over a few minutes with a small delay between calls and a retry queue with exponential
backoff on `rate_limited`. Never fire 25 DMs in one tight loop.

### The DM

Block Kit message with the task, the due date, the definition of done, and four buttons:

- **Mark done** → opens the proof modal (section 7)
- **Snooze 1 day** → writes a new due date to the List, records the snooze
- **Blocked** → opens a short modal, posts the reason to the channel, sets status `Blocked`
- **Not mine** → clears owner in the List, flags to the manager

Every button writes back to the List. If a person can act on the nudge without leaving the DM, they do.
If they have to go somewhere else, they do not.

---

## 7. Proof of work: how it actually gets uploaded

Two routes, one modal. Both are offered every time, because the right answer depends on the work.

### Route A: a link (preferred, cheaper, more verifiable)

A plain URL field. A pull request, a deployed page, a Google Doc, a Figma file, a Drive folder.

This is better than a file for two reasons. It can be **mechanically checked** (does it resolve, is the
PR merged, does the page return 200), and it costs almost nothing to process. Push people towards this
with the field order and the hint text.

### Route B: a file (`file_input` in the modal)

Slack's `file_input` block element does exactly what we need: the user uploads from the modal itself,
the file comes back in the `view_submission` payload, and it needs only the `files:read` scope we already
have. Limits: 100MB per file, and `filetypes` plus `max_files` can be constrained. Set
`filetypes: ["png","jpg","jpeg","pdf","docx","xlsx","md","txt"]` and `max_files: 3`.

### The modal

```
┌────────────────────────────────────────────┐
│  Mark complete                             │
├────────────────────────────────────────────┤
│  Task:  Draft the Q4 compliance summary    │
│  Done when: In the shared drive, covering  │
│             the three agreed sections      │
│                                            │
│  Link to the work     [________________]   │
│  …or attach it        [ file_input      ]  │
│  Anything to add      [________________]   │
│                                            │
│              [ Cancel ]  [ Submit ]        │
└────────────────────────────────────────────┘
```

Slack Lists supports a native `attachment` column that takes an array of Slack file IDs, so the file IDs
returned by `file_input` are written straight into the row. The proof becomes visible in the list itself,
not a link to somewhere else.

### What happens on submit

```
view_submission received
   → set List status to "Submitted"
   → write the file IDs into the List's attachment column
   → for a link:  store the URL, run the mechanical checker
   → for a file:  GET file.url_private  with  Authorization: Bearer <bot token>
                  hash the bytes (SHA-256), record file_id + hash in proofs
                  pass the bytes straight to Gemini, then discard them
   → hand to the verification pipeline (section 8)
   → reply in the DM thread: "Got it, checking now"
```

**File URL warning, worth writing on the wall.** A Slack file has three URLs and confusing them leaks
data: `permalink` needs a Slack login, `url_private` needs the bearer token, and `permalink_public` is
open to anyone on the internet who has the link. **Never call `files.sharedPublicURL` and never store
`permalink_public`.**

### Why there is no object storage here

Slack is the file store, and it is one we already pay for. On paid plans Slack keeps files for the lifetime
of the workspace by default, so a file uploaded through the modal persists without us copying it anywhere.
Adding a bucket would mean a second copy of the same bytes, a fourth service, three more credentials and an
egress bill, to solve a durability problem we do not currently have.

**What we store instead is the proof's fingerprint.** At submission we record the Slack file ID, a SHA-256
of the bytes, the filename, who submitted it and when. That gives the audit trail everything it needs
except the bytes: we can show what was assessed, when, by which model, with what reasoning, and prove the
file still sitting in Slack is byte-identical to the one that was assessed. Tampering is detectable without
us holding a copy.

**Two things to do about the risks this accepts:**

1. **Ask the workspace owner to set file retention to "keep all files, including deleted files."** The
   default on Pro already keeps everything, but the setting is owner-configurable, and someone shortening
   it later would silently shorten your evidence trail. The deleted-files option also survives an owner
   deleting a file after submitting it.
2. **Know the exit condition.** If we ever leave Slack, the evidence leaves with it. A quarterly export, or
   a bucket added at that point, covers it.

### When to add object storage after all

Add it the moment any of these becomes true, and not before:

- Compliance explicitly requires evidence held outside the chat platform
- Workspace retention gets shortened below the period we must keep proof for
- We are migrating off Slack
- Proof starts arriving from somewhere other than Slack

The `proofs` table already has the file ID and hash, so backfilling a bucket later is a script, not a
redesign.

## 8. The AI layer (Gemini)

### Model choice

| Model | Input $/M | Output $/M | Use for |
|---|---|---|---|
| Gemini 3.1 Flash-Lite | $0.25 | $1.50 | Drafting tasks from a prompt, summarising text proof |
| Gemini 3.8 Flash | $0.75 | $3.75 | Images, PDFs, anything ambiguous |

Flash models have a free tier with rate limits, which is enough for development. Note the promotional
pricing on the 3.x Flash line runs to 31 December 2026 and roughly doubles after, so budget on the
post-promo numbers rather than today's.

**Default to Flash-Lite, escalate to Flash only when the proof is an image or PDF or the first pass comes
back low confidence.** Routing by need rather than using the big model everywhere is most of the cost
control.

### Job 1: draft tasks from a prompt

`/pulse assign Sarah needs to finish the vendor review by Thursday and Omar should prep the board deck for the 5th`

Use **structured output**: set `response_mime_type: "application/json"` with a `response_schema`, so the
model returns typed JSON rather than prose we have to parse. Pydantic or Zod schemas work directly.

```
Schema: { tasks: [ { title, owner_hint, due_date, done_when, confidence } ] }
```

Then, **before anything is written**:

1. Resolve `owner_hint` against the real workspace member list. No match or ambiguous match leaves the
   field empty and flagged. The model never free-types a user ID.
2. Validate `due_date` is a real future date, resolved in Asia/Dubai.
3. Show a **confirmation modal** with every field editable.
4. Only on confirm, write rows via `slackLists.items.create`.

The model proposes. The roster and the calendar constrain. The human commits. That three-step shape is
what makes the hallucination question answerable.

### Job 2: summarise and assess the proof

Runs the moment proof lands. Gemini handles PDFs and images natively. PDFs under 20MB can go inline as
bytes, larger ones go through the Files API.

```
Input:  the task title, the "done when" line, the proof (text, image or PDF)
Output (structured):
   {
     summary:        2-3 sentences, plain English, what was actually submitted
     meets_criteria: yes | partially | no | cannot_tell
     confidence:     0.0 - 1.0
     evidence:       what in the proof supports this
     missing:        what the criteria asked for that is not visible
   }
```

The summary goes to the manager regardless of the verdict. That is the feature he actually wants:
read three sentences instead of opening the file.

### Verdict routing

| Condition | Outcome |
|---|---|
| Mechanical check passed (link resolves, PR merged) | Auto-close. No AI needed. |
| `meets_criteria: yes` and `confidence >= 0.8` | Auto-close, summary logged |
| Anything else | Manager review queue, with summary and reasoning pre-filled |
| `cannot_tell`, or nothing checkable | Logged as self-declared, flagged unverified |

**The system never rejects.** There is no "no" branch that reaches the person who did the work. Doubt
routes to a human. This is a product decision, not a technical one, and it is the one that decides whether
the team tolerates the tool.

### Cost control

- Cap `max_output_tokens`, we want three sentences not an essay
- Set a hard monthly spend cap in Google Cloud billing on day one
- Log `tokens_in` and `tokens_out` per verdict in Postgres so the bill is attributable
- **Watch PDFs.** On Gemini 3 models, PDF pages are counted as image tokens, not text. A 20-page scanned
  PDF is dramatically more expensive than a link. Another reason the modal pushes links first.

---

## 9. Deployment

### Starting on Render free, and what that costs you

Running on the free instance to begin with. **Be clear-eyed about the one problem it creates:** free web
services spin down after 15 minutes of inactivity. A spun-down service is not holding its Socket Mode
websocket and is not running its scheduler, so the 09:00 sweep simply does not happen.

**The fix is a heartbeat.** Expose a `GET /healthz` route and have a free external scheduler
(cron-job.org, UptimeRobot or similar) hit it every 10 minutes. The service never goes idle, the websocket
stays up and the in-process cron keeps ticking.

**Budget check:** the free tier gives 750 instance hours per workspace per calendar month. Running one
service around the clock is about 720 hours, so it fits with roughly 30 hours to spare. That is one service
only. Add a second free service and both die partway through the month.

**What you lose, and when to stop tolerating it:**

| Issue | Effect | Mitigation |
|---|---|---|
| 15-minute spin-down | Missed sweeps, dropped websocket | Heartbeat ping every 10 min |
| Cold start if it does sleep | ~50s to wake. A tapped button looks dead, and Slack's 3-second ack window is long gone | Keep the heartbeat healthy |
| 750 hour ceiling | One service, no room for error | Do not add a second service |
| No guaranteed uptime | A missed nudge is invisible | Daily self-check DM (below) |

**Move to Starter at $7 before the team depends on this.** Free is right for the build and the dry-run
weeks. It is the wrong place to be the morning your manager asks why nobody got reminded.

### Environment

```
SLACK_BOT_TOKEN          xoxb-...
SLACK_APP_TOKEN          xapp-...        (Socket Mode)
SLACK_SIGNING_SECRET
PULSE_LIST_ID            the Slack List we manage
PULSE_MANAGER_ID         who escalations go to
PULSE_CHANNEL_ID         where rung 4 posts
DASHBOARD_SECRET         signs the dashboard magic links
DATABASE_URL
GEMINI_API_KEY
GEMINI_MODEL_CHEAP       gemini-3.1-flash-lite
GEMINI_MODEL_CAPABLE     gemini-3.8-flash
TZ                       Asia/Dubai
DRY_RUN                  true for the first week
```

`DRY_RUN` is not optional. In dry run the service does everything except call `chat.postMessage`, logging
what it would have sent instead. Run it that way for the first few days and read the log every morning. It
is far cheaper to find a timezone bug in a log file than in the team's DMs.

### Health

- Log every outbound Slack call with its response
- A daily self-check DM: tasks seen, nudges sent, verdicts made, errors, last sweep time
- If the websocket drops, Bolt reconnects on its own, but log it. Repeated drops on free almost always mean
  the heartbeat stopped

---

## 10. What you need to provide

Everything the service needs, where it comes from, and what to watch for. Nothing here costs money except
Gemini, which is metered.

### Slack

| What | Where to get it | Notes |
|---|---|---|
| **Bot token** `xoxb-...` | api.slack.com/apps → create app from scratch → OAuth & Permissions → add scopes → Install to Workspace | Regenerating it invalidates the old one. Treat as a password |
| **App-level token** `xapp-...` | Same app → Basic Information → App-Level Tokens → Generate, with scope `connections:write` | Only needed for Socket Mode. Separate from the bot token |
| **Signing secret** | Same app → Basic Information → App Credentials | Verifies requests genuinely came from Slack |
| **List ID** `F...` | Open the Project tracker list in Slack → Copy link → the ID in the URL | One per list you want watched |
| **Manager user ID** `U...` | Slack profile → More → Copy member ID | Where escalations and the review queue go |
| **Channel ID** `C...` | Channel → View details → scroll to the bottom | Where rung 4 posts |

**Bot scopes to request:** `lists:read`, `lists:write`, `chat:write`, `im:write`, `commands`,
`users:read`, `files:read`, and `files:write` only if the bot posts files back.

**The real blocker is not a key.** A workspace admin has to approve the app install. Ask early, because it
can sit in a queue for days. Lists also require a paid Slack plan, which we have on Pro.

### Google / Gemini

| What | Where | Notes |
|---|---|---|
| **API key** | aistudio.google.com → Get API key | Free tier covers development. Paid tier needs billing enabled on the Google Cloud project |
| **Spend cap** | Google Cloud console → Billing → Budgets and alerts | Set this on day one, before the first real call |

### Database

| What | Where | Notes |
|---|---|---|
| **Connection string** | neon.tech → create project → copy the pooled connection string | Free tier is fine. Use the pooled string, not the direct one |

Supabase works equally well if you prefer it. Its free projects pause after a week of inactivity, which a
15-minute sweep prevents, so the pause rule will not affect us either way.

### File storage

Nothing to set up. Proof files stay in Slack, which already keeps them for the lifetime of the workspace on
a paid plan. One thing to ask the workspace owner for, though, and it is a settings change rather than a
credential:

| What | Where | Notes |
|---|---|---|
| **File retention set to keep all files, including deleted files** | Slack → Settings & administration → Workspace settings → Data retention | Default on Pro already keeps everything. The deleted-files option protects proof from being removed after submission |

### Hosting

| What | Where | Notes |
|---|---|---|
| **Render account** | render.com → connect the GitHub repo | Free instance to start. Hobby workspace is one seat only |
| **Heartbeat pinger** | cron-job.org or UptimeRobot, free | Point it at `/healthz` every 10 minutes. Required on the free tier |

### Keep out of the repo

Every value above goes in Render's environment variables, never in a committed file. Add `.env` to
`.gitignore` before the first commit, not after. A leaked bot token lets anyone post as the bot to your
whole workspace.

---

## 11. The dashboard

Served by the same service on the same free instance, so it costs nothing extra and adds no second service
to the 750-hour budget. Plain server-rendered HTML, no build step, no separate frontend to deploy. If it
later outgrows that, it moves to Vercel reading the same database while the worker stays put.

### Access

No login system. The bot DMs a signed, time-limited link (`/d/<token>`, valid 24 hours, signed with
`DASHBOARD_SECRET`). Whoever has the link sees the dashboard. For a handful of people this is the right
amount of auth, and it avoids building user accounts for an internal tool. Add "Sign in with Slack" only if
the audience grows beyond the manager and me.

### What it shows

**Live board.** Every open task grouped by owner: title, due date, status, which escalation rung it is on,
how many times it has been nudged. Overdue flagged. This is the view the Slack list cannot give you,
because rung and nudge count live in Postgres.

**Review queue.** Proofs waiting on a human decision. Each row shows the Gemini summary, its confidence,
what it says is missing, and a Slack link to the submitted evidence. Approve and send-back buttons that write
straight back to the Slack list.

**History.** Completed tasks with their verdicts, filterable by person and date range. The question "how
did November go" gets an answer here.

**Audit log.** The append-only `verdicts` table, raw: every decision, model used, reasoning, evidence
reference, timestamp, and whether a human overrode it. CSV export. At a compliance firm this is the view
that justifies the whole design.

**People.** Open task count per person as a crude load signal, plus on-leave toggles so the scheduler stops
nudging someone who is away.

**Health.** Last sweep time, nudges sent today, errors in the last 24 hours, Gemini tokens and estimated
spend this month. If the heartbeat fails on the free tier, the stale sweep time is how you find out.

### Build it last

Everything above is read-mostly reporting on data the service already writes. None of it is needed for the
system to work, and building it early means building a UI for data that does not exist yet. Week 5.

---

## 12. Build order

### Week 1 — reminders only, no AI, no proof

Create the List by hand in Slack. Add five real tasks. Build: Slack app, Socket Mode connection, list read,
Postgres upsert, the four-rung ladder, DMs with Snooze and Blocked buttons writing back to the List. Add
`/healthz` and the heartbeat pinger on day one, since the free tier needs it. Run in `DRY_RUN` for two days,
then live for one small team.

**This week answers the real question:** does nudging alone fix most of the problem? If it does, everything
after this is upside and we can slow down. Ship this before building anything clever.

### Week 2 — assignment from Slack

`/pulse assign ...` slash command, Gemini drafting with structured output, roster resolution, confirmation
modal, writing rows to the List. Plus `/pulse list` showing what is open, grouped by owner.

### Week 3 — proof capture

The Mark done button, the proof modal with link field and `file_input`, writing file IDs into the List's
attachment column, downloading via `url_private`, hashing and recording in the `proofs` table. Mechanical checkers for
the two or three proof types we actually use, starting with URL resolves and GitHub PR merged.

### Week 4 — the AI reading

Gemini summarisation and assessment, the verdict routing table, the manager review queue as a DM, and the
weekly rollup.

### Week 5 — the dashboard

Section 11. By now there is real data in Postgres worth looking at, and you will know which views you
actually want rather than which ones sounded useful.

---

## 13. Running cost

| Line | Monthly |
|---|---|
| Slack Pro | already paid |
| Render free instance | $0.00 |
| Heartbeat pinger | $0.00 |
| Postgres, Neon free tier | $0.00 |
| Gemini API, metered | $1 to $3 |
| **Total to start** | **$1 to $3** |
| **Once on Starter** | **$8 to $10** |

Gemini estimate assumes roughly 40 drafting calls and 200 proof assessments a month, mostly on Flash-Lite
with text and links. Heavy image or PDF proof could push the AI line to $10 to $15 on its own, which is the
one number worth watching during the pilot.

---

## 14. Known risks and gotchas

| Risk | Mitigation |
|---|---|
| **Free instance sleeps, sweeps silently stop** | Heartbeat every 10 min, stale-sweep alert in the daily self-check |
| **750 instance hours is the whole budget** | One service only. Never add a second on free |
| Slack Lists has no recurring tasks | Scheduler re-creates recurring rows itself |
| `slackLists.create` fails without colours on select options | Define colours explicitly in the schema |
| Column IDs are not display names | Read schema at startup, cache the map |
| Redeploy mid-sweep causes double nudges | Idempotency from Postgres, never from the cron tick |
| Burst DMs get rate limited | Stagger sends, backoff, retry queue |
| `permalink_public` leaks proof to the open internet | Never call `sharedPublicURL`, download with the bearer token |
| Owner shortens file retention, evidence trail silently shortens | Set retention explicitly now, and alert if a hash no longer resolves |
| Leaving Slack takes the evidence with it | Known exit condition. Backfill a bucket from the stored file IDs |
| Dashboard link forwarded to the wrong person | Short expiry, and no sensitive proof rendered inline, only links |
| Scanned PDFs cost far more than expected | Prefer links, cap spend, route images to one model deliberately |
| AI wrongly says work is incomplete | Nothing negative reaches the owner, ever. Doubt goes to the manager |
| Single admin seat on Render | Accepted for v1, revisit when a second person needs deploy access |
| People game the proof step | Accepted. The goal is reducing slippage, not catching fraud. Do not build detection |

---

## 15. Decisions still open

1. **One list or one per team?** Start with one for the pilot team. Multiple lists means a list ID per team
   in config and a loop in the sweep, which is easy but should wait.
2. **Does the manager want rung-4 posts in a shared channel, or only DMs to him?** Public posting is the
   sharpest tool here and the easiest to resent. Ask before enabling.
3. **Do we keep proof forever, or expire it?** A compliance firm probably wants forever. Confirm with
   whoever owns data retention before the first upload.
4. **Who is the fallback admin** if I am away for two weeks mid-pilot.

---

## 16. The two rules that matter most

If someone inherits this and reads nothing else:

**The reminder engine contains no AI.** Dates, timing and escalation are plain arithmetic against Postgres.
The piece that runs unattended every day cannot hallucinate because there is nothing in it to hallucinate
with. Keep it that way.

**Nothing negative reaches a person automatically.** The AI can close a task and it can write a summary. It
cannot tell someone their work is unfinished. That always comes from a human. Every design question about
the verification layer resolves against this rule.
