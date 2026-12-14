-- Explicit 0-100 AI proof score on verdicts
ALTER TABLE verdicts
  ADD COLUMN IF NOT EXISTS ai_score INTEGER;

UPDATE verdicts
SET ai_score = LEAST(100, GREATEST(0, ROUND(COALESCE(confidence, 0) * 100)::integer))
WHERE ai_score IS NULL;
