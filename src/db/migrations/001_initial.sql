-- Project Pulse initial schema (PostgreSQL / Neon)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS people (
  slack_user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  real_name TEXT,
  email TEXT,
  tz TEXT NOT NULL DEFAULT 'Asia/Dubai',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  on_leave_until DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
  slack_list_id TEXT NOT NULL,
  slack_item_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  owner_slack_id TEXT,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'Not started',
  done_when TEXT,
  proof_link TEXT,
  proof_file_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_tasks_list_status ON tasks (slack_list_id, status) WHERE NOT archived;
CREATE INDEX IF NOT EXISTS idx_tasks_owner_due ON tasks (owner_slack_id, due_date) WHERE NOT archived;

CREATE TABLE IF NOT EXISTS nudges (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(slack_item_id) ON DELETE CASCADE,
  rung INTEGER NOT NULL CHECK (rung BETWEEN 0 AND 4),
  due_date_snapshot DATE NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  slack_ts TEXT,
  channel_id TEXT,
  snoozed_until TIMESTAMPTZ,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (task_id, rung, due_date_snapshot)
);

CREATE INDEX IF NOT EXISTS idx_nudges_task_sent ON nudges (task_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_nudges_snoozed ON nudges (task_id, snoozed_until DESC) WHERE snoozed_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS proofs (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(slack_item_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'link', 'declared')),
  slack_file_id TEXT,
  sha256 TEXT,
  original_filename TEXT,
  mime_type TEXT,
  file_size_bytes BIGINT,
  url TEXT,
  note TEXT,
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dm_channel_id TEXT,
  dm_thread_ts TEXT
);

CREATE INDEX IF NOT EXISTS idx_proofs_task_submitted ON proofs (task_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS verdicts (
  id BIGSERIAL PRIMARY KEY,
  proof_id BIGINT NOT NULL REFERENCES proofs(id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL REFERENCES tasks(slack_item_id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('machine', 'assisted', 'declared')),
  outcome TEXT NOT NULL CHECK (outcome IN ('approved', 'needs_review', 'unverified', 'sent_back')),
  meets_criteria TEXT CHECK (meets_criteria IN ('yes', 'partially', 'no', 'cannot_tell')),
  confidence DOUBLE PRECISION,
  model TEXT,
  summary TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  missing TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  human_override BOOLEAN NOT NULL DEFAULT FALSE,
  overridden_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_verdicts_task_decided ON verdicts (task_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS idx_verdicts_proof_decided ON verdicts (proof_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS idx_verdicts_decided_at ON verdicts (decided_at DESC);

-- Enforce append-only semantics on verdicts (compliance audit trail)
CREATE OR REPLACE FUNCTION prevent_verdicts_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'verdicts table is append-only; insert a new verdict row instead';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_verdicts_append_only ON verdicts;
CREATE TRIGGER trg_verdicts_append_only
BEFORE UPDATE OR DELETE ON verdicts
FOR EACH ROW EXECUTE FUNCTION prevent_verdicts_mutation();

CREATE TABLE IF NOT EXISTS recurring_rules (
  id BIGSERIAL PRIMARY KEY,
  slack_list_id TEXT NOT NULL,
  title TEXT NOT NULL,
  owner_slack_id TEXT,
  done_when TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('daily_workdays', 'weekly', 'monthly')),
  day_of_week INTEGER CHECK (day_of_week BETWEEN 0 AND 6),
  day_of_month INTEGER CHECK (day_of_month BETWEEN 1 AND 31),
  lead_days INTEGER NOT NULL DEFAULT 2,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_generated_for_date DATE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS task_drafts (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  list_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  tasks_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  consumed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS sweep_runs (
  id BIGSERIAL PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'error')),
  tasks_seen INTEGER NOT NULL DEFAULT 0,
  nudges_sent INTEGER NOT NULL DEFAULT 0,
  verdicts_made INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_sweep_runs_started ON sweep_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS app_events (
  id BIGSERIAL PRIMARY KEY,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_events_level_created ON app_events (level, created_at DESC);
