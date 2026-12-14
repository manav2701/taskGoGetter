-- Rename company display names Esquire -> Esqyre and Fracture -> Fractur
-- across existing rows, and expand `people` to store full Slack user profiles.

UPDATE tasks
SET company = 'Esqyre'
WHERE LOWER(company) = 'esquire';

UPDATE tasks
SET company = 'Fractur'
WHERE LOWER(company) = 'fracture';

UPDATE recurring_rules
SET company = 'Esqyre'
WHERE LOWER(company) = 'esquire';

UPDATE recurring_rules
SET company = 'Fractur'
WHERE LOWER(company) = 'fracture';

UPDATE people
SET companies = COALESCE(
  (
    SELECT jsonb_agg(
      CASE
        WHEN LOWER(v) = 'esquire' THEN 'Esqyre'
        WHEN LOWER(v) = 'fracture' THEN 'Fractur'
        ELSE v
      END
    )
    FROM jsonb_array_elements_text(companies) AS v
  ),
  '[]'::jsonb
)
WHERE companies::text ILIKE '%esquire%' OR companies::text ILIKE '%fracture%';

UPDATE contacts
SET companies = COALESCE(
  (
    SELECT jsonb_agg(
      CASE
        WHEN LOWER(v) = 'esquire' THEN 'Esqyre'
        WHEN LOWER(v) = 'fracture' THEN 'Fractur'
        ELSE v
      END
    )
    FROM jsonb_array_elements_text(companies) AS v
  ),
  '[]'::jsonb
)
WHERE companies::text ILIKE '%esquire%' OR companies::text ILIKE '%fracture%';

ALTER TABLE people
  ADD COLUMN IF NOT EXISTS handle TEXT,
  ADD COLUMN IF NOT EXISTS tz_label TEXT,
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS status_text TEXT,
  ADD COLUMN IF NOT EXISTS status_emoji TEXT,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS start_date TEXT,
  ADD COLUMN IF NOT EXISTS pronouns TEXT,
  ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS profile_synced_at TIMESTAMPTZ;
