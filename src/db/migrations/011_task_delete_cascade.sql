-- Allow controlled deletion of verdicts strictly inside permanent task deletion transactions
-- while keeping verdicts strictly append-only during normal operations.

CREATE OR REPLACE FUNCTION prevent_verdicts_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('pulse.allow_verdict_delete', true) = '1' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'verdicts table is append-only; insert a new verdict row instead';
END;
$$ LANGUAGE plpgsql;
