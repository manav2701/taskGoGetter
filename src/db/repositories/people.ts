import type { SqlExecutor } from '../pool.js';
import type { PersonRecord } from '../../types/domain.js';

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

function mapPersonRow(r: PersonRow): PersonRecord {
  return {
    slackUserId: r.slack_user_id,
    displayName: r.display_name,
    realName: r.real_name,
    email: r.email,
    tz: r.tz,
    active: r.active,
    onLeaveUntil: normalizeDate(r.on_leave_until),
    companies: normalizeStringArray(r.companies),
    roleTitle: r.role_title ?? null,
    phone: r.phone ?? null,
    altEmails: normalizeStringArray(r.alt_emails),
    updatedAt: new Date(r.updated_at),
  };
}

const PERSON_COLUMNS = `
  slack_user_id, display_name, real_name, email, tz, active,
  TO_CHAR(on_leave_until, 'YYYY-MM-DD') AS on_leave_until,
  companies, role_title, phone, alt_emails, updated_at
`;

export async function upsertPeople(
  db: SqlExecutor,
  people: Array<{
    slackUserId: string;
    displayName: string;
    realName?: string | null;
    email?: string | null;
    tz?: string;
    active?: boolean;
    companies?: string[];
    roleTitle?: string | null;
    phone?: string | null;
  }>,
): Promise<void> {
  if (people.length === 0) return;

  await db.transaction(async (tx) => {
    for (const p of people) {
      const hasCompanies = p.companies !== undefined;
      await tx.query(
        `
        INSERT INTO people (
          slack_user_id, display_name, real_name, email, tz, active,
          companies, role_title, phone, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, NOW())
        ON CONFLICT (slack_user_id) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          real_name = COALESCE(EXCLUDED.real_name, people.real_name),
          email = COALESCE(EXCLUDED.email, people.email),
          tz = EXCLUDED.tz,
          active = EXCLUDED.active,
          companies = CASE WHEN $10 THEN EXCLUDED.companies ELSE people.companies END,
          role_title = COALESCE(EXCLUDED.role_title, people.role_title),
          phone = COALESCE(EXCLUDED.phone, people.phone),
          updated_at = NOW()
        `,
        [
          p.slackUserId,
          p.displayName,
          p.realName ?? null,
          p.email ?? null,
          p.tz ?? 'Asia/Dubai',
          p.active ?? true,
          JSON.stringify(p.companies ?? []),
          p.roleTitle ?? null,
          p.phone ?? null,
          hasCompanies,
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

export async function findPersonByEmail(
  db: SqlExecutor,
  email: string,
): Promise<PersonRecord | null> {
  const norm = email.trim().toLowerCase();
  if (!norm) return null;

  const roster = await getActiveRoster(db);
  for (const p of roster) {
    if (p.email?.toLowerCase() === norm) return p;
    if (p.altEmails?.some((a) => a.toLowerCase() === norm)) return p;
  }

  // Fallback: match email from contacts directory that links to a Slack user
  const contactRes = await db.query<{ slack_user_id: string }>(
    `SELECT slack_user_id FROM contacts
     WHERE LOWER(email) = $1 AND slack_user_id IS NOT NULL AND active = TRUE
     LIMIT 1`,
    [norm],
  );
  const linkedId = contactRes.rows[0]?.slack_user_id;
  if (linkedId) {
    return roster.find((p) => p.slackUserId === linkedId) ?? null;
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

  params.push(slackUserId);
  await db.query(
    `UPDATE people SET ${sets.join(', ')} WHERE slack_user_id = $${params.length}`,
    params,
  );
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
           p.companies, p.role_title, p.phone, p.alt_emails, p.updated_at,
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
