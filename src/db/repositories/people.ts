import type { SqlExecutor } from '../pool.js';
import type { AppConfig } from '../../config/env.js';
import type { DashboardRole, PersonRecord, SlackCustomFieldValue } from '../../types/domain.js';
import { normalizeCompanyName } from './contacts.js';

interface PersonRow {
  slack_user_id: string;
  display_name: string;
  real_name: string | null;
  email: string | null;
  tz: string;
  active: boolean;
  on_leave_until: string | Date | null;
  companies: unknown;
  role_title: string | null;
  phone: string | null;
  alt_emails: unknown;
  handle: string | null;
  tz_label: string | null;
  avatar_url: string | null;
  status_text: string | null;
  status_emoji: string | null;
  department: string | null;
  start_date: string | null;
  pronouns: string | null;
  is_admin: boolean | null;
  is_owner: boolean | null;
  dashboard_role?: string | null;
  custom_fields: unknown;
  profile_synced_at: Date | string | null;
  updated_at: Date | string;
}

function normalizeDate(val: string | Date | null): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  return val.toISOString().slice(0, 10);
}

function normalizeStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === 'string');
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeCompanyArray(val: unknown): string[] {
  return Array.from(
    new Set(
      normalizeStringArray(val)
        .map((c) => normalizeCompanyName(c))
        .filter((c): c is string => Boolean(c)),
    ),
  );
}

function normalizeCustomFields(val: unknown): Record<string, SlackCustomFieldValue> {
  let obj: unknown = val;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: Record<string, SlackCustomFieldValue> = {};
  for (const [k, raw] of Object.entries(obj as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const label = String((raw as { label?: unknown }).label ?? k).trim();
    const value = String((raw as { value?: unknown }).value ?? '').trim();
    if (value) out[k] = { label: label || k, value };
  }
  return out;
}

function mapPersonRow(r: PersonRow): PersonRecord {
  return {
    slackUserId: r.slack_user_id,
    displayName: r.display_name,
    realName: r.real_name,
    email: r.email,
    tz: r.tz,
    active: r.active,
    onLeaveUntil: normalizeDate(r.on_leave_until),
    companies: normalizeCompanyArray(r.companies),
    roleTitle: r.role_title ?? null,
    phone: r.phone ?? null,
    altEmails: normalizeStringArray(r.alt_emails),
    handle: r.handle ?? null,
    tzLabel: r.tz_label ?? null,
    avatarUrl: r.avatar_url ?? null,
    statusText: r.status_text ?? null,
    statusEmoji: r.status_emoji ?? null,
    department: r.department ?? null,
    startDate: r.start_date ?? null,
    pronouns: r.pronouns ?? null,
    isAdmin: Boolean(r.is_admin),
    isOwner: Boolean(r.is_owner),
    dashboardRole: r.dashboard_role === 'manager' ? 'manager' : 'member',
    customFields: normalizeCustomFields(r.custom_fields),
    profileSyncedAt: r.profile_synced_at ? new Date(r.profile_synced_at) : null,
    updatedAt: new Date(r.updated_at),
  };
}

const PERSON_COLUMNS = `
  slack_user_id, display_name, real_name, email, tz, active,
  TO_CHAR(on_leave_until, 'YYYY-MM-DD') AS on_leave_until,
  companies, role_title, phone, alt_emails,
  handle, tz_label, avatar_url, status_text, status_emoji,
  department, start_date, pronouns, is_admin, is_owner, dashboard_role,
  custom_fields, profile_synced_at, updated_at
`;

export interface UpsertPersonInput {
  slackUserId: string;
  displayName: string;
  realName?: string | null;
  email?: string | null;
  tz?: string;
  active?: boolean;
  companies?: string[];
  /** When true, only populate companies if the row currently has none (preserves manual edits). */
  companiesOnlyIfEmpty?: boolean;
  roleTitle?: string | null;
  /** When true, preserve any existing non-empty dashboard role_title on sync. */
  roleTitleOnlyIfEmpty?: boolean;
  phone?: string | null;
  handle?: string | null;
  tzLabel?: string | null;
  avatarUrl?: string | null;
  statusText?: string | null;
  statusEmoji?: string | null;
  department?: string | null;
  startDate?: string | null;
  pronouns?: string | null;
  isAdmin?: boolean;
  isOwner?: boolean;
  customFields?: Record<string, SlackCustomFieldValue>;
  profileSyncedAt?: Date | null;
}

export async function upsertPeople(db: SqlExecutor, people: UpsertPersonInput[]): Promise<void> {
  if (people.length === 0) return;

  await db.transaction(async (tx) => {
    for (const p of people) {
      const hasCompanies = p.companies !== undefined;
      const cleanCompanies = normalizeCompanyArray(p.companies ?? []);
      const companiesOnlyIfEmpty = Boolean(p.companiesOnlyIfEmpty);
      const roleTitleOnlyIfEmpty = Boolean(p.roleTitleOnlyIfEmpty);
      const hasCustomFields = p.customFields !== undefined;

      await tx.query(
        `
        INSERT INTO people (
          slack_user_id, display_name, real_name, email, tz, active,
          companies, role_title, phone,
          handle, tz_label, avatar_url, status_text, status_emoji,
          department, start_date, pronouns, is_admin, is_owner,
          custom_fields, profile_synced_at, updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6,
          $7::jsonb, $8, $9,
          $10, $11, $12, $13, $14,
          $15, $16, $17, $18, $19,
          $20::jsonb, $21, NOW()
        )
        ON CONFLICT (slack_user_id) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          real_name = COALESCE(EXCLUDED.real_name, people.real_name),
          email = COALESCE(EXCLUDED.email, people.email),
          tz = EXCLUDED.tz,
          active = EXCLUDED.active,
          companies = CASE
            WHEN $22 AND NOT $23 THEN EXCLUDED.companies
            WHEN $22 AND $23 AND (people.companies IS NULL OR jsonb_array_length(people.companies) = 0) THEN EXCLUDED.companies
            ELSE people.companies
          END,
          role_title = CASE
            WHEN $25 AND NULLIF(people.role_title, '') IS NOT NULL THEN people.role_title
            ELSE COALESCE(NULLIF(EXCLUDED.role_title, ''), people.role_title)
          END,
          phone = COALESCE(NULLIF(EXCLUDED.phone, ''), people.phone),
          handle = COALESCE(NULLIF(EXCLUDED.handle, ''), people.handle),
          tz_label = COALESCE(NULLIF(EXCLUDED.tz_label, ''), people.tz_label),
          avatar_url = COALESCE(NULLIF(EXCLUDED.avatar_url, ''), people.avatar_url),
          status_text = EXCLUDED.status_text,
          status_emoji = EXCLUDED.status_emoji,
          department = COALESCE(NULLIF(EXCLUDED.department, ''), people.department),
          start_date = COALESCE(NULLIF(EXCLUDED.start_date, ''), people.start_date),
          pronouns = COALESCE(NULLIF(EXCLUDED.pronouns, ''), people.pronouns),
          is_admin = EXCLUDED.is_admin,
          is_owner = EXCLUDED.is_owner,
          custom_fields = CASE WHEN $24 THEN EXCLUDED.custom_fields ELSE people.custom_fields END,
          profile_synced_at = COALESCE(EXCLUDED.profile_synced_at, people.profile_synced_at),
          updated_at = NOW()
        `,
        [
          p.slackUserId,
          p.displayName,
          p.realName ?? null,
          p.email ?? null,
          p.tz ?? 'Asia/Dubai',
          p.active ?? true,
          JSON.stringify(cleanCompanies),
          p.roleTitle ?? null,
          p.phone ?? null,
          p.handle ?? null,
          p.tzLabel ?? null,
          p.avatarUrl ?? null,
          p.statusText ?? null,
          p.statusEmoji ?? null,
          p.department ?? null,
          p.startDate ?? null,
          p.pronouns ?? null,
          p.isAdmin ?? false,
          p.isOwner ?? false,
          JSON.stringify(p.customFields ?? {}),
          p.profileSyncedAt ?? null,
          hasCompanies,
          companiesOnlyIfEmpty,
          hasCustomFields,
          roleTitleOnlyIfEmpty,
        ],
      );
    }
  });
}

export async function getActiveRoster(db: SqlExecutor): Promise<PersonRecord[]> {
  const res = await db.query<PersonRow>(
    `SELECT ${PERSON_COLUMNS}
     FROM people
     WHERE active = TRUE
     ORDER BY display_name ASC`,
  );
  return res.rows.map(mapPersonRow);
}

export async function getPeopleByIds(
  db: SqlExecutor,
  userIds: string[],
): Promise<Map<string, PersonRecord>> {
  const map = new Map<string, PersonRecord>();
  if (userIds.length === 0) return map;

  const res = await db.query<PersonRow>(
    `SELECT ${PERSON_COLUMNS}
     FROM people
     WHERE slack_user_id = ANY($1::text[])`,
    [userIds],
  );
  for (const row of res.rows) {
    const p = mapPersonRow(row);
    map.set(p.slackUserId, p);
  }
  return map;
}

const CORPORATE_EMAIL_DOMAINS = new Set([
  'fractur.co',
  'fracture.co',
  'esqyre.com',
  'esquire.com',
  'fcpathway.com',
  'fcbayernacademy.ae',
  'ahholdings.ae',
]);

export async function findPersonByEmail(
  db: SqlExecutor,
  email: string,
  fallbackName?: string | null,
): Promise<PersonRecord | null> {
  const norm = email.trim().toLowerCase();
  const roster = await getActiveRoster(db);

  if (norm) {
    // 1. Exact primary email or altEmails match
    for (const p of roster) {
      if (p.email?.toLowerCase() === norm) return p;
      if (p.altEmails?.some((a) => a.toLowerCase() === norm)) return p;
    }

    // 2. Fallback: match email from contacts directory linked to a Slack user
    const contactRes = await db.query<{ slack_user_id: string }>(
      `SELECT slack_user_id FROM contacts
       WHERE LOWER(email) = $1 AND slack_user_id IS NOT NULL AND active = TRUE
       LIMIT 1`,
      [norm],
    );
    const linkedId = contactRes.rows[0]?.slack_user_id;
    if (linkedId) {
      const hit = roster.find((p) => p.slackUserId === linkedId);
      if (hit) return hit;
    }

    // 3. Unique local-part match across sister company domains (e.g. name@esqyre.com <-> name@fractur.co)
    const [localPart, domain] = norm.split('@');
    if (localPart && domain && CORPORATE_EMAIL_DOMAINS.has(domain)) {
      const localMatches = roster.filter((p) => {
        const candidates = [p.email, ...(p.altEmails ?? [])]
          .filter((e): e is string => Boolean(e))
          .map((e) => e.trim().toLowerCase().split('@')[0]);
        return candidates.includes(localPart);
      });
      if (localMatches.length === 1) return localMatches[0]!;
    }
  }

  // 4. Unique normalized name match (if email uses an alias like edouard vs edward)
  const cleanName = (fallbackName ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (cleanName) {
    const nameMatches = roster.filter(
      (p) =>
        p.displayName.trim().toLowerCase() === cleanName ||
        (p.realName ?? '').trim().toLowerCase() === cleanName,
    );
    if (nameMatches.length === 1) return nameMatches[0]!;
  }

  return null;
}

export async function setPersonProfile(
  db: SqlExecutor,
  slackUserId: string,
  patch: {
    companies?: string[];
    roleTitle?: string | null;
    phone?: string | null;
    altEmails?: string[];
    dashboardRole?: DashboardRole;
  },
): Promise<void> {
  const sets: string[] = ['updated_at = NOW()'];
  const params: unknown[] = [];

  if (patch.companies !== undefined) {
    params.push(JSON.stringify(patch.companies));
    sets.push(`companies = $${params.length}::jsonb`);
  }
  if (patch.roleTitle !== undefined) {
    params.push(patch.roleTitle);
    sets.push(`role_title = $${params.length}`);
  }
  if (patch.phone !== undefined) {
    params.push(patch.phone);
    sets.push(`phone = $${params.length}`);
  }
  if (patch.altEmails !== undefined) {
    params.push(JSON.stringify(patch.altEmails));
    sets.push(`alt_emails = $${params.length}::jsonb`);
  }
  if (patch.dashboardRole !== undefined) {
    params.push(patch.dashboardRole === 'manager' ? 'manager' : 'member');
    sets.push(`dashboard_role = $${params.length}`);
  }

  params.push(slackUserId);
  await db.query(
    `UPDATE people SET ${sets.join(', ')} WHERE slack_user_id = $${params.length}`,
    params,
  );
}

/**
 * Determines whether a signed-in user holds Manager Dashboard access:
 * 1. Assigned `dashboard_role = 'manager'` in Postgres (`people` table)
 * 2. Slack Workspace Owner (`is_owner = true`)
 * 3. Configured root ID (`PULSE_MANAGER_ID`, `PULSE_FALLBACK_ADMIN_ID`, or `TEST_ONLY_USER_ID`)
 * 4. Configured in `DASHBOARD_MANAGER_EMAILS`
 */
export function resolveIsDashboardManager(input: {
  email?: string | null;
  person?: PersonRecord | null;
  config: Pick<
    AppConfig,
    'PULSE_MANAGER_ID' | 'adminRecipientId' | 'TEST_ONLY_USER_ID' | 'dashboardManagerEmails'
  >;
}): boolean {
  const { email, person, config } = input;
  if (person) {
    if (person.dashboardRole === 'manager') return true;
    if (person.isOwner) return true;
    if (
      person.slackUserId === config.PULSE_MANAGER_ID ||
      person.slackUserId === config.adminRecipientId ||
      (config.TEST_ONLY_USER_ID && person.slackUserId === config.TEST_ONLY_USER_ID)
    ) {
      return true;
    }
    const personEmails = [person.email, ...(person.altEmails ?? [])]
      .filter((e): e is string => Boolean(e))
      .map((e) => e.trim().toLowerCase());
    if (personEmails.some((e) => config.dashboardManagerEmails.includes(e))) {
      return true;
    }
  }
  const cleanEmail = (email ?? '').trim().toLowerCase();
  if (cleanEmail && config.dashboardManagerEmails.includes(cleanEmail)) {
    return true;
  }
  return false;
}

/**
 * Resolves a session/actor's live Postgres `PersonRecord` by Slack ID first,
 * falling back to email, sister-company domain match, or unique name match.
 */
export async function resolvePersonForSession(
  db: SqlExecutor,
  actor: { slackUserId?: string | null; email?: string | null; name?: string | null },
): Promise<PersonRecord | null> {
  if (actor.slackUserId) {
    const byId = await getPeopleByIds(db, [actor.slackUserId]).catch(() => new Map<string, PersonRecord>());
    const hit = byId.get(actor.slackUserId);
    if (hit) return hit;
  }
  if (actor.email || actor.name) {
    return findPersonByEmail(db, actor.email ?? '', actor.name).catch(() => null);
  }
  return null;
}

export interface PersonWithLoad extends PersonRecord {
  openTaskCount: number;
  overdueTaskCount: number;
}

export async function listPeopleWithLoad(
  db: SqlExecutor,
  todayIso: string,
): Promise<PersonWithLoad[]> {
  const res = await db.query<
    PersonRow & {
      open_count: string | number;
      overdue_count: string | number;
    }
  >(
    `
    SELECT p.slack_user_id, p.display_name, p.real_name, p.email, p.tz, p.active,
           TO_CHAR(p.on_leave_until, 'YYYY-MM-DD') AS on_leave_until,
           p.companies, p.role_title, p.phone, p.alt_emails,
           p.handle, p.tz_label, p.avatar_url, p.status_text, p.status_emoji,
           p.department, p.start_date, p.pronouns, p.is_admin, p.is_owner, p.dashboard_role,
           p.custom_fields, p.profile_synced_at, p.updated_at,
           COUNT(t.slack_item_id) FILTER (WHERE t.slack_item_id IS NOT NULL) AS open_count,
           COUNT(t.slack_item_id) FILTER (WHERE t.due_date IS NOT NULL AND t.due_date < $1::date) AS overdue_count
    FROM people p
    LEFT JOIN tasks t
      ON t.owner_slack_id = p.slack_user_id
     AND NOT t.archived
     AND t.status <> 'Done'
    WHERE p.active = TRUE
    GROUP BY p.slack_user_id
    ORDER BY open_count DESC, p.display_name ASC
    `,
    [todayIso],
  );

  return res.rows.map((r) => ({
    ...mapPersonRow(r),
    openTaskCount: Number(r.open_count ?? 0),
    overdueTaskCount: Number(r.overdue_count ?? 0),
  }));
}

export async function setPersonOnLeaveUntil(
  db: SqlExecutor,
  slackUserId: string,
  untilDate: string | null,
): Promise<void> {
  await db.query(
    `UPDATE people SET on_leave_until = $2::date, updated_at = NOW() WHERE slack_user_id = $1`,
    [slackUserId, untilDate],
  );
}
