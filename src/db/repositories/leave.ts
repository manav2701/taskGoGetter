import type { SqlExecutor } from '../pool.js';
import {
  LEAVE_STATUSES,
  LEAVE_TYPES,
  type LeaveEntryRecord,
  type LeaveStatus,
  type LeaveType,
} from '../../types/domain.js';
import { normalizeCompanyName } from './contacts.js';

interface LeaveRow {
  id: number | string;
  slack_user_id: string;
  person_name: string | null;
  person_email: string | null;
  companies: unknown;
  role_title: string | null;
  avatar_url: string | null;
  start_date: string | Date;
  end_date: string | Date;
  leave_type: string;
  status: string;
  note: string | null;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function normalizeIsoDate(val: string | Date): string {
  return typeof val === 'string' ? val.slice(0, 10) : val.toISOString().slice(0, 10);
}

function normalizeCompanies(val: unknown): string[] {
  let raw = val;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((v): v is string => typeof v === 'string')
        .map((c) => normalizeCompanyName(c))
        .filter((c): c is string => Boolean(c)),
    ),
  );
}

export function normalizeLeaveType(raw: string | null | undefined): LeaveType {
  const trimmed = (raw ?? '').trim().toLowerCase();
  const match = LEAVE_TYPES.find((t) => t.toLowerCase() === trimmed);
  return match ?? 'Annual';
}

export function normalizeLeaveStatus(raw: string | null | undefined): LeaveStatus {
  const trimmed = (raw ?? '').trim().toLowerCase();
  const match = LEAVE_STATUSES.find((s) => s.toLowerCase() === trimmed);
  return match ?? 'Approved';
}

function mapLeaveRow(r: LeaveRow): LeaveEntryRecord {
  return {
    id: Number(r.id),
    slackUserId: r.slack_user_id,
    personName: r.person_name ?? r.slack_user_id,
    personEmail: r.person_email ?? null,
    companies: normalizeCompanies(r.companies),
    roleTitle: r.role_title ?? null,
    avatarUrl: r.avatar_url ?? null,
    startDate: normalizeIsoDate(r.start_date),
    endDate: normalizeIsoDate(r.end_date),
    leaveType: normalizeLeaveType(r.leave_type),
    status: normalizeLeaveStatus(r.status),
    note: r.note ?? null,
    createdBy: r.created_by ?? null,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  };
}

/**
 * Recomputes `people.on_leave_until` from approved `leave_entries` covering `todayIso`
 * so all existing task & blocked-checkin reminder skips stay automatically synchronized.
 */
export async function syncPersonOnLeaveUntil(
  db: SqlExecutor,
  slackUserId: string,
  todayIso: string,
): Promise<string | null> {
  const res = await db.query<{ max_end: string | null }>(
    `SELECT TO_CHAR(MAX(end_date), 'YYYY-MM-DD') AS max_end
     FROM leave_entries
     WHERE slack_user_id = $1
       AND status = 'Approved'
       AND start_date <= $2::date
       AND end_date >= $2::date`,
    [slackUserId, todayIso],
  );
  const untilDate = res.rows[0]?.max_end ?? null;
  await db.query(
    `UPDATE people SET on_leave_until = $2::date, updated_at = NOW() WHERE slack_user_id = $1`,
    [slackUserId, untilDate],
  );
  return untilDate;
}

export async function createLeaveEntry(
  db: SqlExecutor,
  input: {
    slackUserId: string;
    startDate: string;
    endDate: string;
    leaveType?: string | null;
    status?: string | null;
    note?: string | null;
    createdBy?: string | null;
  },
  todayIso: string,
): Promise<LeaveEntryRecord> {
  const startDate = input.startDate <= input.endDate ? input.startDate : input.endDate;
  const endDate = input.startDate <= input.endDate ? input.endDate : input.startDate;
  const leaveType = normalizeLeaveType(input.leaveType);
  const status = normalizeLeaveStatus(input.status);
  const note = input.note?.trim() || null;

  const res = await db.query<LeaveRow>(
    `WITH inserted AS (
       INSERT INTO leave_entries (slack_user_id, start_date, end_date, leave_type, status, note, created_by)
       VALUES ($1, $2::date, $3::date, $4, $5, $6, $7)
       RETURNING *
     )
     SELECT i.id, i.slack_user_id, pe.display_name AS person_name, pe.email AS person_email,
            pe.companies, pe.role_title, pe.avatar_url,
            TO_CHAR(i.start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(i.end_date, 'YYYY-MM-DD') AS end_date,
            i.leave_type, i.status, i.note, i.created_by, i.created_at, i.updated_at
     FROM inserted i
     LEFT JOIN people pe ON pe.slack_user_id = i.slack_user_id`,
    [input.slackUserId, startDate, endDate, leaveType, status, note, input.createdBy ?? null],
  );

  await syncPersonOnLeaveUntil(db, input.slackUserId, todayIso);
  return mapLeaveRow(res.rows[0]!);
}

export async function updateLeaveStatus(
  db: SqlExecutor,
  id: number,
  status: LeaveStatus,
  todayIso: string,
): Promise<LeaveEntryRecord | null> {
  const res = await db.query<LeaveRow>(
    `WITH updated AS (
       UPDATE leave_entries
       SET status = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *
     )
     SELECT u.id, u.slack_user_id, pe.display_name AS person_name, pe.email AS person_email,
            pe.companies, pe.role_title, pe.avatar_url,
            TO_CHAR(u.start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(u.end_date, 'YYYY-MM-DD') AS end_date,
            u.leave_type, u.status, u.note, u.created_by, u.created_at, u.updated_at
     FROM updated u
     LEFT JOIN people pe ON pe.slack_user_id = u.slack_user_id`,
    [id, status],
  );
  const row = res.rows[0];
  if (!row) return null;
  await syncPersonOnLeaveUntil(db, row.slack_user_id, todayIso);
  return mapLeaveRow(row);
}

export async function deleteLeaveEntry(
  db: SqlExecutor,
  id: number,
  todayIso: string,
): Promise<boolean> {
  const res = await db.query<{ slack_user_id: string }>(
    `DELETE FROM leave_entries WHERE id = $1 RETURNING slack_user_id`,
    [id],
  );
  const userId = res.rows[0]?.slack_user_id;
  if (!userId) return false;
  await syncPersonOnLeaveUntil(db, userId, todayIso);
  return true;
}

export async function cancelActiveLeavesForPerson(
  db: SqlExecutor,
  slackUserId: string,
  todayIso: string,
): Promise<void> {
  await db.query(
    `UPDATE leave_entries
     SET status = 'Cancelled', updated_at = NOW()
     WHERE slack_user_id = $1
       AND status = 'Approved'
       AND start_date <= $2::date
       AND end_date >= $2::date`,
    [slackUserId, todayIso],
  );
  await syncPersonOnLeaveUntil(db, slackUserId, todayIso);
}

export async function listLeaveEntries(
  db: SqlExecutor,
  opts: {
    startDate?: string;
    endDate?: string;
    slackUserId?: string;
    company?: string;
    status?: string;
    limit?: number;
  } = {},
): Promise<LeaveEntryRecord[]> {
  const where: string[] = [];
  const params: unknown[] = [];

  if (opts.startDate) {
    params.push(opts.startDate);
    where.push(`le.end_date >= $${params.length}::date`);
  }
  if (opts.endDate) {
    params.push(opts.endDate);
    where.push(`le.start_date <= $${params.length}::date`);
  }
  if (opts.slackUserId) {
    params.push(opts.slackUserId);
    where.push(`le.slack_user_id = $${params.length}`);
  }
  if (opts.status) {
    params.push(opts.status);
    where.push(`le.status = $${params.length}`);
  }

  params.push(opts.limit ?? 300);
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const res = await db.query<LeaveRow>(
    `SELECT le.id, le.slack_user_id, pe.display_name AS person_name, pe.email AS person_email,
            pe.companies, pe.role_title, pe.avatar_url,
            TO_CHAR(le.start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(le.end_date, 'YYYY-MM-DD') AS end_date,
            le.leave_type, le.status, le.note, le.created_by, le.created_at, le.updated_at
     FROM leave_entries le
     LEFT JOIN people pe ON pe.slack_user_id = le.slack_user_id
     ${whereSql}
     ORDER BY le.start_date ASC, pe.display_name ASC, le.id DESC
     LIMIT $${params.length}`,
    params,
  );

  let list = res.rows.map(mapLeaveRow);
  if (opts.company?.trim()) {
    const norm = normalizeCompanyName(opts.company) ?? opts.company.trim();
    list = list.filter((e) =>
      e.companies.some((c) => c.toLowerCase() === norm.toLowerCase()),
    );
  }
  return list;
}

export async function listActiveLeaveUserIdsOnDate(
  db: SqlExecutor,
  dateIso: string,
): Promise<Set<string>> {
  const res = await db.query<{ slack_user_id: string }>(
    `SELECT DISTINCT slack_user_id
     FROM leave_entries
     WHERE status = 'Approved'
       AND start_date <= $1::date
       AND end_date >= $1::date`,
    [dateIso],
  );
  return new Set(res.rows.map((r) => r.slack_user_id));
}
