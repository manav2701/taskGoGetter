-- Runtime-editable settings, so the AI provider and models can be changed from the
-- dashboard without a redeploy. Env vars remain the bootstrap defaults.

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

-- Which model produced a verdict is already recorded per row in `verdicts.model`,
-- so changing the setting never rewrites history: the audit trail keeps showing the
-- model that actually made each decision.
