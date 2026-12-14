import type { SqlExecutor } from '../pool.js';
import type { RecurringCadence, RecurringRule, TaskPriority } from '../../types/domain.js';

interface RecurringRow {
  id: number | string;
  slack_list_id: string;
  title: string;
  owner_slack_id: string | null;
  done_when: string;
  company: string | null;
  priority: string | null;
  cadence: RecurringCadence;
  day_of_week: number | null;
  day_of_month: number | null;
  lead_days: number;
  active: boolean;
  last_generated_for_date: string | null;
  created_by: string | null;
  created_at: Date | string;
}

function normalizePriority(val: string | null | undefined): TaskPriority {
  if (val === 'urgent' || val === 'high' || val === 'normal' || val === 'low') return val;
  return 'normal';
}

function mapRecurringRow(r: RecurringRow): RecurringRule {
  return {
    id: Number(r.id),
    slackListId: r.slack_list_id,
    title: r.title,
    ownerSlackId: r.owner_slack_id,
    doneWhen: r.done_when,
    company: r.company ?? null,
    priority: normalizePriority(r.priority),
    cadence: r.cadence,
    dayOfWeek: r.day_of_week,
    dayOfMonth: r.day_of_month,
    leadDays: r.lead_days,
    active: r.active,
    lastGeneratedForDate: r.last_generated_for_date,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at),
  };
}

export async function createRecurringRule(
  db: SqlExecutor,
  input: {
    slackListId: string;
    title: string;
    ownerSlackId: string | null;
    doneWhen: string;
    company?: string | null;
    priority?: TaskPriority;
    cadence: RecurringCadence;
    dayOfWeek?: number | null;
    dayOfMonth?: number | null;
    leadDays?: number;
    createdBy?: string | null;
  },
): Promise<RecurringRule> {
  const res = await db.query<RecurringRow>(
    `
    INSERT INTO recurring_rules (
      slack_list_id, title, owner_slack_id, done_when, company, priority, cadence,
      day_of_week, day_of_month, lead_days, created_by
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id, slack_list_id, title, owner_slack_id, done_when, company, priority, cadence,
              day_of_week, day_of_month, lead_days, active,
              TO_CHAR(last_generated_for_date, 'YYYY-MM-DD') AS last_generated_for_date,
              created_by, created_at
    `,
    [
      input.slackListId,
      input.title,
      input.ownerSlackId,
      input.doneWhen,
      input.company ?? null,
      input.priority ?? 'normal',
      input.cadence,
      input.dayOfWeek ?? null,
      input.dayOfMonth ?? null,
      input.leadDays ?? 2,
      input.createdBy ?? null,
    ],
  );
  return mapRecurringRow(res.rows[0]!);
}

export async function listActiveRecurringRules(
  db: SqlExecutor,
  slackListId?: string,
): Promise<RecurringRule[]> {
  const res = slackListId
    ? await db.query<RecurringRow>(
        `SELECT id, slack_list_id, title, owner_slack_id, done_when, company, priority, cadence,
                day_of_week, day_of_month, lead_days, active,
                TO_CHAR(last_generated_for_date, 'YYYY-MM-DD') AS last_generated_for_date,
                created_by, created_at
         FROM recurring_rules WHERE active = TRUE AND slack_list_id = $1 ORDER BY id ASC`,
        [slackListId],
      )
    : await db.query<RecurringRow>(
        `SELECT id, slack_list_id, title, owner_slack_id, done_when, company, priority, cadence,
                day_of_week, day_of_month, lead_days, active,
                TO_CHAR(last_generated_for_date, 'YYYY-MM-DD') AS last_generated_for_date,
                created_by, created_at
         FROM recurring_rules WHERE active = TRUE ORDER BY id ASC`,
      );
  return res.rows.map(mapRecurringRow);
}

export async function listAllRecurringRules(db: SqlExecutor): Promise<RecurringRule[]> {
  const res = await db.query<RecurringRow>(
    `SELECT id, slack_list_id, title, owner_slack_id, done_when, company, priority, cadence,
            day_of_week, day_of_month, lead_days, active,
            TO_CHAR(last_generated_for_date, 'YYYY-MM-DD') AS last_generated_for_date,
            created_by, created_at
     FROM recurring_rules ORDER BY active DESC, id DESC`,
  );
  return res.rows.map(mapRecurringRow);
}

export async function markRecurringRuleGenerated(
  db: SqlExecutor,
  ruleId: number,
  forDate: string,
): Promise<void> {
  await db.query(
    `UPDATE recurring_rules SET last_generated_for_date = $2::date WHERE id = $1`,
    [ruleId, forDate],
  );
}

export async function deactivateRecurringRule(db: SqlExecutor, ruleId: number): Promise<void> {
  await db.query(`UPDATE recurring_rules SET active = FALSE WHERE id = $1`, [ruleId]);
}

export async function setRecurringRuleActive(
  db: SqlExecutor,
  ruleId: number,
  active: boolean,
): Promise<void> {
  await db.query(`UPDATE recurring_rules SET active = $2 WHERE id = $1`, [ruleId, active]);
}

export async function deleteRecurringRule(db: SqlExecutor, ruleId: number): Promise<void> {
  await db.query(`DELETE FROM recurring_rules WHERE id = $1`, [ruleId]);
}
