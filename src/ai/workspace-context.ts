import type { SqlExecutor } from '../db/pool.js';
import { listContacts } from '../db/repositories/contacts.js';
import { listLeaveEntries } from '../db/repositories/leave.js';
import { listPeopleWithLoad, type PersonWithLoad } from '../db/repositories/people.js';
import { listOpenTasks } from '../db/repositories/tasks.js';
import { listTeamsWithMembers } from '../db/repositories/teams.js';
import { COMPANIES } from '../types/domain.js';

export interface WorkspaceActorHint {
  slackUserId?: string | null;
  email?: string | null;
  name?: string | null;
}

function resolveActorFromLoadedPeople(
  people: PersonWithLoad[],
  actor?: WorkspaceActorHint,
): PersonWithLoad | null {
  if (!actor) return null;
  if (actor.slackUserId) {
    const byId = people.find((p) => p.slackUserId === actor.slackUserId);
    if (byId) return byId;
  }
  const normEmail = actor.email?.trim().toLowerCase();
  if (normEmail) {
    const byExact = people.find(
      (p) =>
        p.email?.toLowerCase() === normEmail ||
        p.altEmails?.some((a) => a.toLowerCase() === normEmail),
    );
    if (byExact) return byExact;
    const local = normEmail.split('@')[0];
    if (local) {
      const byLocal = people.filter(
        (p) => p.email?.toLowerCase().split('@')[0] === local,
      );
      if (byLocal.length === 1) return byLocal[0]!;
    }
  }
  const cleanName = actor.name?.trim().toLowerCase();
  if (cleanName) {
    const byName = people.filter(
      (p) =>
        p.displayName.trim().toLowerCase() === cleanName ||
        (p.realName ?? '').trim().toLowerCase() === cleanName,
    );
    if (byName.length === 1) return byName[0]!;
  }
  return null;
}

function extractDutiesSummary(p: PersonWithLoad): string | null {
  for (const f of Object.values(p.customFields ?? {})) {
    if (/responsibilit|duties|role/i.test(f.label) && f.value.trim()) {
      return f.value.trim();
    }
  }
  return null;
}

/**
 * Builds a rich, compact knowledge snapshot of the active logged-in user, all companies,
 * full Slack user profiles (title, department, duties/responsibilities, phone, handle,
 * timezone, custom Slack fields, leave, workload), business contacts, scheduled leaves,
 * and active tasks so Voice Agent, Text Agent, and Work Checker share complete context.
 */
export async function buildWorkspaceKnowledgePrompt(input: {
  db: SqlExecutor;
  timeZone: string;
  todayIso: string;
  actor?: WorkspaceActorHint;
}): Promise<string> {
  const { db, timeZone, todayIso, actor } = input;
  const [people, contacts, openTasks, leaves, teams] = await Promise.all([
    listPeopleWithLoad(db, todayIso),
    listContacts(db),
    listOpenTasks(db),
    listLeaveEntries(db, { startDate: todayIso, limit: 60 }).catch(() => []),
    listTeamsWithMembers(db).catch(() => []),
  ]);

  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));
  const teamsById = new Map(teams.map((t) => [t.id, t]));
  const activeActor = resolveActorFromLoadedPeople(people, actor);

  const formatPersonLine = (p: PersonWithLoad): string => {
    const parts: string[] = [p.displayName];
    if (p.realName && p.realName !== p.displayName) parts.push(`fullName=${p.realName}`);
    if (p.handle) parts.push(`@${p.handle}`);
    if (p.slackUserId) parts.push(`id=${p.slackUserId}`);
    if (p.companies?.length) parts.push(`companies=[${p.companies.join(', ')}]`);
    if (p.roleTitle) parts.push(`title=${p.roleTitle}`);
    if (p.department) parts.push(`dept=${p.department}`);
    const duties = extractDutiesSummary(p);
    if (duties && duties !== p.roleTitle) parts.push(`duties="${duties.slice(0, 180)}"`);
    if (p.email) parts.push(`email=${p.email}`);
    if (p.altEmails?.length) parts.push(`altEmails=[${p.altEmails.join(', ')}]`);
    if (p.phone) parts.push(`phone=${p.phone}`);
    parts.push(`tz=${p.tzLabel || p.tz}`);
    if (p.statusText) {
      parts.push(`status="${[p.statusEmoji, p.statusText].filter(Boolean).join(' ')}"`);
    }
    if (p.startDate) parts.push(`start=${p.startDate}`);
    const cf = Object.values(p.customFields ?? {})
      .filter((f) => !/responsibilit|department|title|phone|start date/i.test(f.label))
      .slice(0, 6)
      .map((f) => {
        if (/reporting/i.test(f.label)) {
          const names = f.value
            .split(',')
            .map((id) => peopleById.get(id.trim())?.displayName ?? id.trim())
            .join(', ');
          return `${f.label}:${names}`;
        }
        return `${f.label}:${f.value}`;
      })
      .join('; ');
    if (cf) parts.push(`slackFields={${cf}}`);
    parts.push(`open=${p.openTaskCount},overdue=${p.overdueTaskCount}`);
    if (p.onLeaveUntil && p.onLeaveUntil >= todayIso) {
      parts.push(`onLeaveUntil=${p.onLeaveUntil}`);
    }
    return `- ${parts.join(' | ')}`;
  };

  const peopleLines = people.slice(0, 100).map(formatPersonLine);

  const contactLines = contacts.slice(0, 80).map((c) => {
    const parts: string[] = [c.name];
    if (c.roleTitle) parts.push(`role=${c.roleTitle}`);
    if (c.companies.length) parts.push(`companies=[${c.companies.join(', ')}]`);
    if (c.email) parts.push(`email=${c.email}`);
    if (c.phone) parts.push(`phone=${c.phone}`);
    if (c.slackUserId) parts.push(`slackId=${c.slackUserId}`);
    return `- ${parts.join(' | ')}`;
  });

  const sortedOpen = [...openTasks].sort((a, b) =>
    (a.dueDate ?? '9999-99-99').localeCompare(b.dueDate ?? '9999-99-99'),
  );
  const taskLines = sortedOpen.slice(0, 60).map((t) => {
    const ownerName = t.ownerSlackId
      ? (peopleById.get(t.ownerSlackId)?.displayName ?? t.ownerSlackId)
      : 'Unassigned';
    const teamName = t.teamId ? teamsById.get(t.teamId)?.name : null;
    return `- [${t.slackItemId}] ${t.company ? `[${t.company}] ` : ''}${teamName ? `[Team: ${teamName}] ` : ''}${t.title} | owner=${ownerName} | status=${t.status} | pri=${t.priority ?? 'normal'} | due=${t.dueDate ?? 'none'}${t.doneWhen ? ` | doneWhen="${t.doneWhen.slice(0, 90)}"` : ''}`;
  });

  const sections: string[] = [
    `WORKSPACE DIRECTORY & CONTEXT (Companies: ${COMPANIES.join(', ')} | Timezone: ${timeZone} | Today: ${todayIso}):`,
  ];

  if (activeActor) {
    const actorTasks = openTasks.filter((t) => t.ownerSlackId === activeActor.slackUserId);
    sections.push(
      `CURRENT LOGGED-IN USER (THE SPEAKER / REQUESTER — use this identity whenever they say "me", "my", "myself", or "I"):\n` +
        `${formatPersonLine(activeActor)}\n` +
        `- Login email: ${actor?.email ?? activeActor.email ?? 'N/A'}\n` +
        `- Active open tasks for ${activeActor.displayName}: ${
          actorTasks.length > 0
            ? actorTasks
                .slice(0, 8)
                .map((t) => `[${t.slackItemId}] ${t.title} (${t.status}, due ${t.dueDate ?? 'none'})`)
                .join('; ')
            : 'None'
        }`,
    );
  } else if (actor?.name || actor?.email) {
    sections.push(
      `CURRENT LOGGED-IN USER: ${actor.name ?? 'User'} (${actor.email ?? 'no email'})`,
    );
  }

  sections.push(
    peopleLines.length > 0
      ? `TEAM SLACK PROFILES & DUTIES (${people.length}):\n${peopleLines.join('\n')}`
      : 'TEAM SLACK PROFILES: None synced yet.',
  );

  if (teams.length > 0) {
    sections.push(
      `SEPARATE TEAMS & TEAM MANAGERS (${teams.length}):\n${teams
        .map((t) => {
          const mgrs = t.managers.map((m) => m.displayName).join(', ') || 'None';
          const mems = t.members.map((m) => m.displayName).join(', ') || 'None';
          return `- [team#${t.id}] ${t.name}${t.company ? ` (${t.company})` : ''} | openTasks=${t.openTaskCount} | managers=[${mgrs}] | members=[${mems}]${t.description ? ` | desc="${t.description.slice(0, 120)}"` : ''}`;
        })
        .join('\n')}`,
    );
  }

  const activeLeaves = leaves.filter((l) => l.status === 'Approved' || l.status === 'Pending');
  if (activeLeaves.length > 0) {
    sections.push(
      `SCHEDULED & ACTIVE LEAVES (${activeLeaves.length}):\n${activeLeaves
        .map(
          (l) =>
            `- [leave#${l.id}] ${l.personName} (${l.slackUserId}): ${l.startDate} to ${l.endDate} | type=${l.leaveType} | status=${l.status}${l.note ? ` | note="${l.note}"` : ''}`,
        )
        .join('\n')}`,
    );
  }
  if (contactLines.length > 0) {
    sections.push(`BUSINESS CONTACTS (${contacts.length}):\n${contactLines.join('\n')}`);
  }
  if (taskLines.length > 0) {
    sections.push(
      `CURRENT OPEN TASKS (${openTasks.length} total, showing ${taskLines.length}):\n${taskLines.join('\n')}`,
    );
  }

  return sections.join('\n\n').slice(0, 20_000);
}
