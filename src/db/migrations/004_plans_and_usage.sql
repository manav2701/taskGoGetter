-- Spend that is not a proof verdict: drafting a plan from a request, and transcribing a
-- spoken one. Recorded so the dashboard's monthly AI figure is the whole bill, not just
-- the verdict part of it.
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  model TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created_at ON ai_usage (created_at);

-- The dashboard lists plans waiting for approval and recently assigned ones.
CREATE INDEX IF NOT EXISTS idx_task_drafts_created_at ON task_drafts (created_at DESC);
