CREATE TABLE IF NOT EXISTS leave_entries (
  id SERIAL PRIMARY KEY,
  slack_user_id TEXT NOT NULL REFERENCES people(slack_user_id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  leave_type TEXT NOT NULL DEFAULT 'Annual',
  status TEXT NOT NULL DEFAULT 'Approved',
  note TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leave_entries_dates ON leave_entries (start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_leave_entries_user ON leave_entries (slack_user_id);

-- Backfill any existing reminder-pause dates so nothing set on People is lost
INSERT INTO leave_entries (slack_user_id, start_date, end_date, leave_type, status, note, created_by)
SELECT slack_user_id, LEAST(CURRENT_DATE, on_leave_until), on_leave_until, 'Annual', 'Approved', 'Reminder pause', 'system'
FROM people
WHERE on_leave_until IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM leave_entries le
    WHERE le.slack_user_id = people.slack_user_id
      AND le.end_date = people.on_leave_until
  );
