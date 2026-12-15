-- Apply concise dashboard role summaries, multi-company leadership roles
-- (Mahmoud CEO + Rabih Co-founder across all 3 companies; Matheus & Mateus on Fractur),
-- and consistent capitalized display names without altering Slack workspaces.

UPDATE people
SET role_title = 'CEO',
    companies = '["FCB Academy UAE", "Esqyre", "Fractur"]'::jsonb,
    updated_at = NOW()
WHERE slack_user_id = 'U0B2AMN70KE' OR LOWER(COALESCE(email, '')) = 'mahmoud@esqyre.com';

UPDATE people
SET role_title = 'Co-founder',
    companies = '["FCB Academy UAE", "Esqyre", "Fractur"]'::jsonb,
    updated_at = NOW()
WHERE slack_user_id = 'U0B2L3GBT7T' OR LOWER(COALESCE(email, '')) = 'rabih@esqyre.com';

UPDATE people
SET companies = '["Fractur"]'::jsonb,
    updated_at = NOW()
WHERE slack_user_id IN ('U0B2ADZDTJA', 'U0B276PAGQ2')
   OR LOWER(COALESCE(email, '')) IN ('mateus@axiadigitalsolutions.com', 'matheus@mpuppe.com');

UPDATE people
SET role_title = 'Daily Operations & Process Support',
    updated_at = NOW()
WHERE slack_user_id = 'U0B3361UAKA' OR LOWER(COALESCE(email, '')) = 'anjoom@esqyre.com';

UPDATE people
SET role_title = 'Director of Growth & Partnerships',
    updated_at = NOW()
WHERE slack_user_id = 'U0B26RHQS8N' OR LOWER(COALESCE(email, '')) = 'atif@esqyre.com';

UPDATE people
SET role_title = 'Academy Operations & Player Management',
    updated_at = NOW()
WHERE slack_user_id = 'U0B26RGM7V4' OR LOWER(COALESCE(email, '')) = 'josh@esqyre.com';

UPDATE people
SET role_title = 'PR & Corporate Communications Lead',
    updated_at = NOW()
WHERE slack_user_id = 'U0BP1EWA4QM' OR LOWER(COALESCE(email, '')) = 'tina@esqyre.com';

UPDATE people
SET display_name = INITCAP(display_name),
    updated_at = NOW()
WHERE display_name ~ '^[a-z]' OR display_name ~ '\s[a-z]';
