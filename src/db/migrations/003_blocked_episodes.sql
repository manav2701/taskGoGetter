-- Blocked tasks used to leave the escalation ladder permanently: tapping "Blocked"
-- stopped every future reminder, so a blocker that cleared itself was never noticed.
-- An episode records one stretch of being blocked and when to check back in.

CREATE TABLE IF NOT EXISTS blocked_episodes (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(slack_item_id) ON DELETE CASCADE,
  reason TEXT,
  blocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  blocked_by TEXT,
  cleared_at TIMESTAMPTZ,
  cleared_by TEXT,
  -- How many "still stuck?" check-ins have been sent during this episode.
  checkin_count INTEGER NOT NULL DEFAULT 0,
  last_checkin_at TIMESTAMPTZ,
  -- The next working day on which a check-in is due.
  next_checkin_date DATE NOT NULL,
  manager_notified_at TIMESTAMPTZ
);

-- A task can only be in one stretch of being blocked at a time. The partial unique
-- index makes that a database guarantee, so a double tap on Blocked cannot open two.
CREATE UNIQUE INDEX IF NOT EXISTS idx_blocked_episodes_one_open
  ON blocked_episodes (task_id)
  WHERE cleared_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_blocked_episodes_due
  ON blocked_episodes (next_checkin_date)
  WHERE cleared_at IS NULL;
