import type { SqlExecutor } from '../db/pool.js';
import { listContacts } from '../db/repositories/contacts.js';
import { listLeaveEntries } from '../db/repositories/leave.js';
import { listPeopleWithLoad } from '../db/repositories/people.js';
import { listOpenTasks } from '../db/repositories/tasks.js';
import { COMPANIES } from '../types/domain.js';

/**
 * Builds a rich, compact knowledge snapshot of all companies, full Slack user
 * profiles (title, department, phone, handle, timezone, custom Slack fields, leave,
 * workload), business contacts, and active tasks so both Voice Agent and Text Agent
 * start every session with complete situational awareness.
 */
export async function buildWorkspaceKnowledgePrompt(input: {
  db: SqlExecutor;
  timeZone: string;
  todayIso: string;
}): Promise<string> {
  const { db, timeZone, todayIso } = input;
  const [people, contacts, openTasks, leaves] = await Promise.all([
    listPeopleWithLoad(db, todayIso),
    listContacts(db),
    listOpenTasks(db),
    listLeaveEntries(db, { startDate: todayIso, limit: 60 }).catch(() => []),
  ]);

  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));

  const peopleLines = people.slice(0, 100).map((p) => {
    const parts: string[] = [p.displayName];
    if (p.realName && p.realName !== p.displayName) parts.push(`fullName=${p.realName}`);
    if (p.handle) parts.push(`@${p.handle}`);
    if (p.slackUserId) parts.push(`id=${p.slackUserId}`);
    if (p.companies?.length) parts.push(`companies=[${p.companies.join(', ')}]`);
    if (p.roleTitle) parts.push(`title=${p.roleTitle}`);
    if (p.department) parts.push(`dept=${p.department}`);
    if (p.email) parts.push(`email=${p.email}`);
    if (p.phone) parts.push(`phone=${p.phone}`);
    parts.push(`tz=${p.tzLabel || p.tz}`);
    if (p.statusText) {
      parts.push(`status="${[p.statusEmoji, p.statusText].filter(Boolean).join(' ')}"`);
    }
    if (p.startDate) parts.push(`start=${p.startDate}`);
    const cf = Object.values(p.customFields ?? {})
      .slice(0, 8)
      .map((f) => `${f.label}:${f.value}`)
      .join('; ');
    if (cf) parts.push(`slackFields={${cf}}`);
    parts.push(`open=${p.openTaskCount},overdue=${p.overdueTaskCount}`);
    if (p.onLeaveUntil && p.onLeaveUntil >= todayIso) {
      parts.push(`onLeaveUntil=${p.onLeaveUntil}`);
    }
    return `- ${parts.join(' | ')}`;
  });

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
    return `- [${t.slackItemId}] ${t.company ? `[${t.company}] ` : ''}${t.title} | owner=${ownerName} | status=${t.status} | pri=${t.priority ?? 'normal'} | due=${t.dueDate ?? 'none'}${t.doneWhen ? ` | doneWhen="${t.doneWhen.slice(0, 90)}"` : ''}`;
  });

  const sections = [
    `WORKSPACE DIRECTORY & CONTEXT (Companies: ${COMPANIES.join(', ')} | Timezone: ${timeZone} | Today: ${todayIso}):`,
    peopleLines.length > 0
      ? `TEAM SLACK PROFILES (${people.length}):\n${peopleLines.join('\n')}`
      : 'TEAM SLACK PROFILES: None synced yet.',
  ];
  const activeLeaves = leaves.filter((l) => l.status === 'Approved' || l.status === 'Pending');
  if (activeLeaves.length > 0) {
    sections.push(
      `SCHEDULED & ACTIVE LEAVES (${activeLeaves.length}):\n${activeLeaves
        .map(
          (l) =>
            `- ${l.personName}: ${l.startDate} to ${l.endDate} | type=${l.leaveType} | status=${l.status}${l.note ? ` | note="${l.note}"` : ''}`,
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

  return sections.join('\n\n').slice(0, 18_000);
}
