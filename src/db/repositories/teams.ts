import type { SqlExecutor } from '../pool.js';
import type { DashboardRole } from '../../types/domain.js';

export type TeamMemberRole = 'manager' | 'member';

export interface TeamMemberSummary {
  teamId: number;
  slackUserId: string;
  role: TeamMemberRole;
  displayName: string;
  email: string | null;
  roleTitle: string | null;
  department: string | null;
  dashboardRole: DashboardRole;
  addedAt: Date;
}

export interface TeamRecord {
  id: number;
  name: string;
  description: string | null;
  company: string | null;
  slackChannelId: string | null;
  active: boolean;
  openTaskCount: number;
  managers: TeamMemberSummary[];
  members: TeamMemberSummary[];
  allMembers: TeamMemberSummary[];
  createdAt: Date;
  updatedAt: Date;
}

interface TeamRow {
  id: number | string;
  name: string;
  description: string | null;
  company: string | null;
  slack_channel_id: string | null;
  active: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

interface TeamMemberRow {
  team_id: number | string;
  slack_user_id: string;
  role: string;
  added_at: Date | string;
  display_name: string;
  email: string | null;
  role_title: string | null;
  department: string | null;
  dashboard_role: string | null;
}

function normalizeTeamRole(val: string | null | undefined): TeamMemberRole {
  return val === 'manager' ? 'manager' : 'member';
}

function normalizeDashboardRole(val: string | null | undefined): DashboardRole {
  return val === 'manager' ? 'manager' : 'member';
}

export async function listTeamsWithMembers(
  db: SqlExecutor,
  opts: { includeInactive?: boolean } = {},
): Promise<TeamRecord[]> {
  const teamWhere = opts.includeInactive ? '' : 'WHERE active = TRUE';
  const [teamsRes, membersRes, taskCountsRes] = await Promise.all([
    db.query<TeamRow>(
      `SELECT id, name, description, company, slack_channel_id, active, created_at, updated_at
       FROM teams
       ${teamWhere}
       ORDER BY LOWER(name) ASC, id ASC`,
    ),
    db.query<TeamMemberRow>(
      `SELECT tm.team_id, tm.slack_user_id, tm.role, tm.added_at,
              p.display_name, p.email, p.role_title, p.department, p.dashboard_role
       FROM team_members tm
       JOIN people p ON p.slack_user_id = tm.slack_user_id
       ORDER BY CASE tm.role WHEN 'manager' THEN 0 ELSE 1 END ASC,
                LOWER(p.display_name) ASC`,
    ),
    db.query<{ team_id: number | string; open_count: number | string }>(
      `SELECT team_id, COUNT(*)::int AS open_count
       FROM tasks
       WHERE NOT archived AND status <> 'Done' AND team_id IS NOT NULL
       GROUP BY team_id`,
    ),
  ]);

  const countByTeam = new Map<number, number>();
  for (const r of taskCountsRes.rows) {
    countByTeam.set(Number(r.team_id), Number(r.open_count));
  }

  const membersByTeam = new Map<number, TeamMemberSummary[]>();
  for (const r of membersRes.rows) {
    const teamId = Number(r.team_id);
    const list = membersByTeam.get(teamId) ?? [];
    list.push({
      teamId,
      slackUserId: r.slack_user_id,
      role: normalizeTeamRole(r.role),
      displayName: r.display_name,
      email: r.email,
      roleTitle: r.role_title,
      department: r.department,
      dashboardRole: normalizeDashboardRole(r.dashboard_role),
      addedAt: new Date(r.added_at),
    });
    membersByTeam.set(teamId, list);
  }

  return teamsRes.rows.map((t) => {
    const id = Number(t.id);
    const allMembers = membersByTeam.get(id) ?? [];
    return {
      id,
      name: t.name,
      description: t.description,
      company: t.company,
      slackChannelId: t.slack_channel_id,
      active: t.active,
      openTaskCount: countByTeam.get(id) ?? 0,
      managers: allMembers.filter((m) => m.role === 'manager'),
      members: allMembers.filter((m) => m.role === 'member'),
      allMembers,
      createdAt: new Date(t.created_at),
      updatedAt: new Date(t.updated_at),
    };
  });
}

export async function getTeamById(
  db: SqlExecutor,
  teamId: number,
): Promise<TeamRecord | null> {
  const all = await listTeamsWithMembers(db, { includeInactive: true });
  return all.find((t) => t.id === teamId) ?? null;
}

export async function findTeamByName(
  db: SqlExecutor,
  name: string,
): Promise<TeamRecord | null> {
  const clean = name.trim().toLowerCase();
  if (!clean) return null;
  const all = await listTeamsWithMembers(db, { includeInactive: true });
  return (
    all.find((t) => t.name.toLowerCase() === clean) ??
    all.find((t) => t.name.toLowerCase().includes(clean)) ??
    null
  );
}

export async function saveTeam(
  db: SqlExecutor,
  input: {
    id?: number | null;
    name: string;
    description?: string | null;
    company?: string | null;
    slackChannelId?: string | null;
    managerIds?: string[];
    memberIds?: string[];
    grantDashboardManager?: boolean;
  },
): Promise<TeamRecord> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error('Team name is required.');
  }

  const description = input.description?.trim() ? input.description.trim() : null;
  const company = input.company?.trim() ? input.company.trim() : null;
  const slackChannelId = input.slackChannelId?.trim() ? input.slackChannelId.trim() : null;
  const managerSet = new Set((input.managerIds ?? []).map((id) => id.trim()).filter(Boolean));
  const memberSet = new Set((input.memberIds ?? []).map((id) => id.trim()).filter(Boolean));
  for (const m of managerSet) memberSet.delete(m);

  const teamId = await db.transaction(async (tx) => {
    let savedId: number;
    if (input.id && Number.isFinite(input.id) && input.id > 0) {
      const res = await tx.query<{ id: number | string }>(
        `UPDATE teams
         SET name = $1,
             description = $2,
             company = $3,
             slack_channel_id = $4,
             active = TRUE,
             updated_at = NOW()
         WHERE id = $5
         RETURNING id`,
        [cleanName, description, company, slackChannelId, input.id],
      );
      if (!res.rows[0]) {
        throw new Error(`Team #${input.id} not found.`);
      }
      savedId = Number(res.rows[0].id);
    } else {
      const existing = await tx.query<{ id: number | string }>(
        `SELECT id FROM teams WHERE LOWER(name) = LOWER($1) LIMIT 1`,
        [cleanName],
      );
      if (existing.rows[0]) {
        savedId = Number(existing.rows[0].id);
        await tx.query(
          `UPDATE teams
           SET name = $1,
               description = $2,
               company = $3,
               slack_channel_id = $4,
               active = TRUE,
               updated_at = NOW()
           WHERE id = $5`,
          [cleanName, description, company, slackChannelId, savedId],
        );
      } else {
        const ins = await tx.query<{ id: number | string }>(
          `INSERT INTO teams (name, description, company, slack_channel_id)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [cleanName, description, company, slackChannelId],
        );
        savedId = Number(ins.rows[0]!.id);
      }
    }

    if (input.managerIds !== undefined || input.memberIds !== undefined) {
      const requestedIds = [...managerSet, ...memberSet];
      if (requestedIds.length > 0) {
        const validRes = await tx.query<{ slack_user_id: string }>(
          `SELECT slack_user_id FROM people WHERE slack_user_id = ANY($1::text[])`,
          [requestedIds],
        );
        const validSet = new Set(validRes.rows.map((r) => r.slack_user_id));

        await tx.query(`DELETE FROM team_members WHERE team_id = $1`, [savedId]);

        for (const uid of managerSet) {
          if (!validSet.has(uid)) continue;
          await tx.query(
            `INSERT INTO team_members (team_id, slack_user_id, role)
             VALUES ($1, $2, 'manager')
             ON CONFLICT (team_id, slack_user_id) DO UPDATE SET role = 'manager'`,
            [savedId, uid],
          );
        }

        for (const uid of memberSet) {
          if (!validSet.has(uid)) continue;
          await tx.query(
            `INSERT INTO team_members (team_id, slack_user_id, role)
             VALUES ($1, $2, 'member')
             ON CONFLICT (team_id, slack_user_id) DO UPDATE SET role = 'member'`,
            [savedId, uid],
          );
        }

        if (input.grantDashboardManager !== false && managerSet.size > 0) {
          const validManagers = [...managerSet].filter((id) => validSet.has(id));
          if (validManagers.length > 0) {
            await tx.query(
              `UPDATE people
               SET dashboard_role = 'manager', updated_at = NOW()
               WHERE slack_user_id = ANY($1::text[])`,
              [validManagers],
            );
          }
        }
      } else {
        await tx.query(`DELETE FROM team_members WHERE team_id = $1`, [savedId]);
      }
    }

    return savedId;
  });

  const full = await getTeamById(db, teamId);
  if (!full) throw new Error(`Team #${teamId} failed to reload after save.`);
  return full;
}

export async function deleteTeam(db: SqlExecutor, teamId: number): Promise<boolean> {
  const res = await db.query(`DELETE FROM teams WHERE id = $1`, [teamId]);
  return (res.rowCount ?? 0) > 0;
}

export async function setDashboardManagersBulk(
  db: SqlExecutor,
  input: {
    managerUserIds: string[];
    revokeUnchecked?: boolean;
  },
): Promise<{ promotedCount: number; revokedCount: number }> {
  const cleanIds = [...new Set(input.managerUserIds.map((id) => id.trim()).filter(Boolean))];
  return db.transaction(async (tx) => {
    let promotedCount = 0;
    if (cleanIds.length > 0) {
      const promoRes = await tx.query(
        `UPDATE people
         SET dashboard_role = 'manager', updated_at = NOW()
         WHERE slack_user_id = ANY($1::text[]) AND dashboard_role <> 'manager'`,
        [cleanIds],
      );
      promotedCount = promoRes.rowCount ?? 0;
    }

    let revokedCount = 0;
    if (input.revokeUnchecked) {
      const revRes = cleanIds.length > 0
        ? await tx.query(
            `UPDATE people
             SET dashboard_role = 'member', updated_at = NOW()
             WHERE dashboard_role = 'manager' AND NOT (slack_user_id = ANY($1::text[]))`,
            [cleanIds],
          )
        : await tx.query(
            `UPDATE people
             SET dashboard_role = 'member', updated_at = NOW()
             WHERE dashboard_role = 'manager'`,
          );
      revokedCount = revRes.rowCount ?? 0;
    }

    return { promotedCount, revokedCount };
  });
}

export function explainDashboardManagerReasons(input: {
  person: {
    slackUserId: string;
    email?: string | null;
    altEmails?: string[];
    dashboardRole?: DashboardRole;
    isOwner?: boolean;
  };
  config: {
    PULSE_MANAGER_ID: string;
    adminRecipientId: string;
    TEST_ONLY_USER_ID?: string;
    dashboardManagerEmails: string[];
  };
}): string[] {
  const { person, config } = input;
  const reasons: string[] = [];
  if (person.dashboardRole === 'manager') reasons.push('Assigned Manager');
  if (person.isOwner) reasons.push('Slack Owner');
  if (person.slackUserId === config.PULSE_MANAGER_ID) reasons.push('Root Env (PULSE_MANAGER_ID)');
  if (
    person.slackUserId === config.adminRecipientId &&
    person.slackUserId !== config.PULSE_MANAGER_ID
  ) {
    reasons.push('Root Env (Fallback Admin)');
  }
  if (config.TEST_ONLY_USER_ID && person.slackUserId === config.TEST_ONLY_USER_ID) {
    reasons.push('Root Env (TEST_ONLY_USER_ID)');
  }
  const emails = [person.email, ...(person.altEmails ?? [])]
    .filter((e): e is string => Boolean(e))
    .map((e) => e.trim().toLowerCase());
  if (emails.some((e) => config.dashboardManagerEmails.includes(e))) {
    reasons.push('Env (DASHBOARD_MANAGER_EMAILS)');
  }
  return reasons;
}
