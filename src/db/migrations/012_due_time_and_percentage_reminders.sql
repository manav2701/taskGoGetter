-- Add optional exact deadline time (HH:MM in workspace timezone, e.g. Asia/Dubai)
-- and support 5 reminder rungs (50%, 85%, Due, +1d overdue, +3d final overdue + Manager).

ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS due_time TEXT;

ALTER TABLE nudges
  DROP CONSTRAINT IF EXISTS nudges_rung_check;

ALTER TABLE nudges
  ADD CONSTRAINT nudges_rung_check CHECK (rung BETWEEN 0 AND 5);
