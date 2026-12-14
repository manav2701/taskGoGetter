ALTER TABLE people
  ADD COLUMN IF NOT EXISTS dashboard_role TEXT NOT NULL DEFAULT 'member';

-- Workspace owners and initial executive leads start with manager dashboard access;
-- everyone else defaults to member (Slack-only access until promoted in People & Contacts).
UPDATE people
SET dashboard_role = 'manager'
WHERE dashboard_role = 'member'
  AND (is_owner = TRUE OR slack_user_id IN ('U0B273PRXR8', 'U0CJLH1A3PF'));
