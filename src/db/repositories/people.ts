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
  updated_at: Date | string;
}

function normalizeDate(val: string | Date | null): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  return val.toISOString().slice(0, 10);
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
    updatedAt: new Date(r.updated_at),
  };
}

export async function upsertPeople(
  db: SqlExecutor,
  people: Array<{
    slackUserId: string;
    displayName: string;
    realName?: string | null;
    email?: string | null;
    tz?: string;
    active?: boolean;
  }>,
): Promise<void> {
  if (people.length === 0) return;

  await db.transaction(async (tx) => {
    for (const p of people) {
      await tx.query(
        `
        INSERT INTO people (slack_user_id, display_name, real_name, email, tz, active, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (slack_user_id) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          real_name = COALESCE(EXCLUDED.real_name, people.real_name),
          email = COALESCE(EXCLUDED.email, people.email),
          tz = EXCLUDED.tz,
          active = EXCLUDED.active,
          updated_at = NOW()
        `,
        [
          p.slackUserId,
          p.displayName,
          p.realName ?? null,
          p.email ?? null,
          p.tz ?? 'Asia/Dubai',
          p.active ?? true,
        ],
      );
    }
  });
}

export async function getActiveRoster(db: SqlExecutor): Promise<PersonRecord[]> {
  const res = await db.query<PersonRow>(
    `SELECT slack_user_id, display_name, real_name, email, tz, active,
            TO_CHAR(on_leave_until, 'YYYY-MM-DD') AS on_leave_until, updated_at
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
    `SELECT slack_user_id, display_name, real_name, email, tz, active,
            TO_CHAR(on_leave_until, 'YYYY-MM-DD') AS on_leave_until, updated_at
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
           TO_CHAR(p.on_leave_until, 'YYYY-MM-DD') AS on_leave_until, p.updated_at,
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
