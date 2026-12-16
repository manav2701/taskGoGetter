import crypto from 'node:crypto';
import { draftTasksFromPrompt, resolveOwnerFromRoster } from '../ai/draft-tasks.js';
import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { listContacts, normalizeCompanyName } from '../db/repositories/contacts.js';
import {
  cancelActiveLeavesForPerson,
  createLeaveEntry,
  listLeaveEntries,
  updateLeaveStatus,
} from '../db/repositories/leave.js';
import {
  getLatestUnconsumedDraftByUser,
  getTaskDraft,
  saveTaskDraft,
} from '../db/repositories/drafts.js';
import { getActiveRoster, listPeopleWithLoad, setPersonOnLeaveUntil } from '../db/repositories/people.js';
import { listPendingReviewQueue } from '../db/repositories/proofs.js';
import {
  createRecurringRule,
  deleteRecurringRule,
  listAllRecurringRules,
  setRecurringRuleActive,
} from '../db/repositories/recurring.js';
import {
  addTaskComment,
  deleteTaskCompletely,
  getTaskById,
  listOpenTasks,
  listTasksFiltered,
  updateTaskLocalFields,
} from '../db/repositories/tasks.js';
import {
  deleteTeam,
  findTeamByName,
  listTeamsWithMembers,
  saveTeam,
} from '../db/repositories/teams.js';
import { getLatestSweepRun, recordAppEvent } from '../db/repositories/telemetry.js';
import { recordAiUsage } from '../db/repositories/usage.js';
import {
  addCalendarDays,
  addWorkdays,
  getLocalParts,
  isValidIsoDate,
  monthDateBounds,
  normalizeDueTime,
  parseYearMonth,
} from '../engine/dates.js';
import {
  assignDraftTasks,
  buildSubtasksFromStrings,
  createAndNotifyTasks,
  notifyReassignedTaskOwner,
} from '../plan/assign.js';
import type { ProofPipeline } from '../proof/pipeline.js';
import type { SlackUploadedFileMeta } from '../proof/downloader.js';
import { approveSubmittedProof, sendBackSubmittedProof } from '../proof/review-actions.js';
import { buildNudgeDmBlocks } from '../slack/blocks.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import {
  COMPANIES,
  LEAVE_STATUSES,
  LEAVE_TYPES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type LeaveStatus,
  type RecurringCadence,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
} from '../types/domain.js';

export interface PulseToolContext {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  proofPipeline?: ProofPipeline;
  actorEmail?: string;
  actorName?: string;
  actorSlackId?: string | null;
  pendingSlackFiles?: SlackUploadedFileMeta[];
  requireConfirmation?: boolean;
}

export interface PulseToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface PulseToolResult {
  prose: string;
  data: Record<string, unknown>;
}

export const PULSE_TOOLS: PulseToolDefinition[] = [
  {
    name: 'get_pulse_overview',
    description:
      'Get high-level task counts (open, overdue, blocked, pending review), breakdown by company (FCB Academy UAE, Esqyre, Fractur), and latest sweep status.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_companies_and_contacts',
    description:
      'List the three umbrella companies (FCB Academy UAE, Esqyre, Fractur), full Slack profiles of active team members (title, department, phone, timezone, status, custom Slack fields, open workload, leave dates), and business contacts.',
    inputSchema: {
      type: 'object',
      properties: {
        company: {
          type: 'string',
          enum: [...COMPANIES],
          description: 'Optional company filter.',
        },
      },
    },
  },
  {
    name: 'list_tasks',
    description:
      'List tasks filtered by company, owner name/ID, status, priority, overdue state, search keyword, or date range.',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', enum: [...COMPANIES] },
        owner: { type: 'string', description: 'Person name, email, or Slack ID.' },
        status: { type: 'string', enum: [...TASK_STATUSES] },
        priority: { type: 'string', enum: [...TASK_PRIORITIES] },
        overdueOnly: { type: 'boolean' },
        includeDone: { type: 'boolean' },
        search: { type: 'string' },
        dueFrom: { type: 'string', description: 'YYYY-MM-DD' },
        dueTo: { type: 'string', description: 'YYYY-MM-DD' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: 'get_calendar_schedule',
    description:
      'Get all delegated tasks arranged day-by-day on a calendar for a date window (defaults to today through the next 14 days).',
    inputSchema: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'YYYY-MM-DD (defaults to today)' },
        endDate: { type: 'string', description: 'YYYY-MM-DD (defaults to +14 days)' },
        company: { type: 'string', enum: [...COMPANIES] },
        owner: { type: 'string', description: 'Optional owner name or Slack ID' },
      },
    },
  },
  {
    name: 'assign_and_elaborate_tasks',
    description:
      'Elaborate one or more tasks from a manager request (with Main Task, Subtasks, Owner, Company, Date + exact Time in Asia/Dubai, and Done-when criteria). In interactive voice/chat sessions, saves a pending draft for Manager confirmation before sending live.',
    inputSchema: {
      type: 'object',
      properties: {
        request: {
          type: 'string',
          description:
            'What needs doing, who should do it, exact date & time it is due (same-day deadlines allowed), and which company it is for.',
        },
        company: {
          type: 'string',
          enum: [...COMPANIES],
          description: 'Optional default company if not stated in the request.',
        },
        owner: {
          type: 'string',
          description: 'Optional default owner name/email/Slack ID if not in request.',
        },
        dueDate: {
          type: 'string',
          description: 'Optional fallback YYYY-MM-DD due date (today is valid for same-day deadlines).',
        },
        dueTime: {
          type: 'string',
          description: 'Optional 24h HH:MM deadline time in Asia/Dubai (e.g. "17:00" for 5pm). Defaults to "18:00".',
        },
        priority: {
          type: 'string',
          enum: [...TASK_PRIORITIES],
        },
        previewOnly: {
          type: 'boolean',
          description: 'If true, returns the drafted/elaborated plan for manager review without assigning yet.',
        },
        confirmed: {
          type: 'boolean',
          description: 'Set true ONLY after the manager has reviewed the elaborated plan and explicitly confirmed delegation.',
        },
      },
      required: ['request'],
    },
  },
  {
    name: 'confirm_and_delegate_draft',
    description:
      'Confirm and execute a previously previewed/elaborated draft (by draftId), creating the task(s) in Slack List and sending Slack DMs to assignees. Call ONLY after the manager explicitly confirms.',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: {
          type: 'string',
          description: 'The draftId returned by assign_and_elaborate_tasks.',
        },
      },
      required: ['draftId'],
    },
  },
  {
    name: 'update_task',
    description:
      'Update an existing task (reassign owner, reschedule due date or due time, change status/priority/company, add subtasks, toggle a subtask done, or add a comment). Syncs back to Slack List.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID (e.g. Rec_...), if known.' },
        taskTitle: { type: 'string', description: 'Task title fragment if taskId is not known.' },
        status: { type: 'string', enum: [...TASK_STATUSES] },
        dueDate: { type: 'string', description: 'YYYY-MM-DD' },
        dueTime: { type: 'string', description: 'HH:MM 24h deadline time in Asia/Dubai (e.g. "17:00")' },
        owner: { type: 'string', description: 'New owner name, email, or Slack ID.' },
        company: { type: 'string', enum: [...COMPANIES] },
        priority: { type: 'string', enum: [...TASK_PRIORITIES] },
        title: { type: 'string' },
        doneWhen: { type: 'string' },
        description: { type: 'string' },
        addSubtasks: { type: 'array', items: { type: 'string' } },
        toggleSubtaskTitle: { type: 'string', description: 'Title fragment of subtask to toggle.' },
        comment: { type: 'string', description: 'Comment/note to post on the task timeline.' },
      },
    },
  },
  {
    name: 'send_task_reminder',
    description:
      'Send an immediate follow-up reminder DM in Slack to a task owner with Mark done / Snooze / Blocked buttons.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        taskTitle: { type: 'string', description: 'Task title fragment to locate the task.' },
        customNote: { type: 'string', description: 'Optional extra note from manager.' },
      },
    },
  },
  {
    name: 'submit_task_proof',
    description:
      'Submit proof of work (a URL link and/or completion note) for a task, trigger AI verification against Done-when criteria, update Slack List status, and return the verdict.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        taskTitle: { type: 'string', description: 'Task title fragment to locate the task.' },
        proofUrl: { type: 'string', description: 'URL link to the work (Google Doc, PR, live page, etc.).' },
        note: { type: 'string', description: 'Description or context of the completed work.' },
      },
    },
  },
  {
    name: 'list_review_queue',
    description: 'List proofs waiting for manager review (needs_review or unverified).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'review_proof',
    description: 'Approve and close a pending proof submission, or send it back to the owner with feedback.',
    inputSchema: {
      type: 'object',
      properties: {
        proofId: { type: 'integer' },
        decision: { type: 'string', enum: ['approve', 'send_back'] },
        note: { type: 'string', description: 'Required feedback note when decision is send_back.' },
      },
      required: ['proofId', 'decision'],
    },
  },
  {
    name: 'manage_leave',
    description:
      'Log a team member leave entry (startDate..untilDate, leaveType, note) which also pauses task reminders automatically, or pass untilDate="off" to resume immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        person: { type: 'string', description: 'Person name, email, or Slack ID.' },
        untilDate: {
          type: 'string',
          description: 'YYYY-MM-DD end of leave, or "off" / empty string to clear active leave.',
        },
        startDate: { type: 'string', description: 'Optional YYYY-MM-DD start of leave (defaults to today).' },
        leaveType: { type: 'string', enum: [...LEAVE_TYPES] },
        status: { type: 'string', enum: [...LEAVE_STATUSES], description: 'Defaults to Approved (pauses task reminders).' },
        note: { type: 'string', description: 'Optional leave note or coverage contact.' },
      },
      required: ['person', 'untilDate'],
    },
  },
  {
    name: 'list_leaves',
    description: 'List team leave entries for a given month (YYYY-MM) and optional company/person filter, plus the monthly PDF export path.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'YYYY-MM (defaults to current month).' },
        company: { type: 'string', enum: [...COMPANIES] },
        person: { type: 'string', description: 'Optional person name, email, or Slack ID (supports "me").' },
      },
    },
  },
  {
    name: 'update_leave_status',
    description: 'Approve, reject, or cancel a leave request by leaveId or person, automatically syncing Slack reminder pauses.',
    inputSchema: {
      type: 'object',
      properties: {
        leaveId: { type: 'integer', description: 'Leave entry ID (e.g. from list_leaves).' },
        person: { type: 'string', description: 'Optional person name/ID if leaveId is not known (updates latest matching leave).' },
        status: { type: 'string', enum: ['Approved', 'Pending', 'Rejected', 'Cancelled'] },
      },
      required: ['status'],
    },
  },
  {
    name: 'manage_recurring_rules',
    description: 'List, create, pause, resume, or delete recurring task rules.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'pause', 'resume', 'delete'] },
        ruleId: { type: 'integer' },
        title: { type: 'string' },
        owner: { type: 'string' },
        company: { type: 'string', enum: [...COMPANIES] },
        priority: { type: 'string', enum: [...TASK_PRIORITIES] },
        cadence: { type: 'string', enum: ['daily_workdays', 'weekly', 'monthly'] },
        dayOfWeek: { type: 'integer', minimum: 0, maximum: 6 },
        dayOfMonth: { type: 'integer', minimum: 1, maximum: 31 },
        doneWhen: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'list_teams',
    description:
      'List all separate Teams in Project Pulse along with each team\'s Team Managers, Members, company alignment, and open task count.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'manage_team',
    description:
      'Create, update, or delete a separate Team, assigning multiple Team Managers and Members (and optionally granting Dashboard Manager access to Team Managers).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'delete'] },
        teamId: { type: 'integer', description: 'Optional existing team ID to edit or delete.' },
        name: { type: 'string', description: 'Team name (e.g. "Growth & Partnerships", "Fractur Engineering").' },
        description: { type: 'string', description: 'Optional team focus or remit.' },
        company: { type: 'string', enum: [...COMPANIES], description: 'Optional company affiliation.' },
        managers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Names, emails, or Slack IDs of one or more Team Managers.',
        },
        members: {
          type: 'array',
          items: { type: 'string' },
          description: 'Names, emails, or Slack IDs of team members.',
        },
        grantDashboardManager: {
          type: 'boolean',
          description: 'When true (default), assigned Team Managers also receive Dashboard Manager role.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'delete_task',
    description:
      'Permanently delete a task from both Project Pulse database and the Slack List. Use when a manager asks to completely remove an assigned task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        taskTitle: { type: 'string', description: 'Task title fragment to locate the task if taskId is unknown.' },
      },
    },
  },
];

function toGeminiSchemaNode(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(toGeminiSchemaNode);

  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(src)) {
    if (key === 'type' && typeof val === 'string') {
      out.type = val.toUpperCase();
    } else if (key === 'properties' && val && typeof val === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pName, pVal] of Object.entries(val as Record<string, unknown>)) {
        props[pName] = toGeminiSchemaNode(pVal);
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = toGeminiSchemaNode(val);
    } else if (
      key === 'description' ||
      key === 'enum' ||
      key === 'required' ||
      key === 'format' ||
      key === 'nullable'
    ) {
      out[key] = val;
    }
  }
  return out;
}

export function getGeminiFunctionDeclarations(excludeNames: string[] = []): Array<Record<string, unknown>> {
  const skip = new Set(excludeNames);
  return PULSE_TOOLS.filter((t) => !skip.has(t.name)).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toGeminiSchemaNode(t.inputSchema),
  }));
}

async function resolvePersonId(
  ctx: PulseToolContext,
  hint: string | undefined,
): Promise<{ userId: string | null; displayName: string | null; error?: string }> {
  if (!hint?.trim()) return { userId: null, displayName: null };
  const [roster, contacts] = await Promise.all([
    getActiveRoster(ctx.db),
    listContacts(ctx.db),
  ]);
  const res = resolveOwnerFromRoster(hint, roster, contacts, ctx.actorSlackId);
  if (!res.userId) {
    return { userId: null, displayName: null, error: res.note ?? `Could not find person "${hint}"` };
  }
  const person = roster.find((p) => p.slackUserId === res.userId);
  return { userId: res.userId, displayName: person?.displayName ?? res.userId };
}

async function resolveTaskTarget(
  ctx: PulseToolContext,
  args: { taskId?: string; taskTitle?: string },
): Promise<{ task: TaskRecord | null; error?: string }> {
  if (args.taskId?.trim()) {
    const task = await getTaskById(ctx.db, args.taskId.trim());
    return task ? { task } : { task: null, error: `No task found with ID "${args.taskId}".` };
  }
  const query = args.taskTitle?.trim().toLowerCase();
  if (!query) {
    return { task: null, error: 'Provide either taskId or taskTitle.' };
  }
  const open = await listOpenTasks(ctx.db);
  const exact = open.filter((t) => t.title.toLowerCase() === query);
  if (exact.length === 1) return { task: exact[0]! };

  const partial = open.filter((t) => t.title.toLowerCase().includes(query));
  if (partial.length === 1) return { task: partial[0]! };
  if (partial.length > 1) {
    return {
      task: null,
      error: `Multiple open tasks matched "${args.taskTitle}": ${partial
        .slice(0, 5)
        .map((t) => `${t.title} (${t.slackItemId})`)
        .join(', ')}. Be more specific or pass taskId.`,
    };
  }
  return { task: null, error: `No open task matched "${args.taskTitle}".` };
}

const TITLE_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'that',
  'this',
  'all',
  'technical',
  'related',
  'task',
  'tasks',
  'item',
]);

function normalizeTitleTokens(title: string): Set<string> {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !TITLE_STOPWORDS.has(w));
  return new Set(words);
}

export function isLikelyDuplicateTaskTitle(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;

  const ta = normalizeTitleTokens(a);
  const tb = normalizeTitleTokens(b);
  if (ta.size === 0 || tb.size === 0) return false;

  let overlap = 0;
  for (const w of ta) {
    if (tb.has(w)) overlap += 1;
  }
  const union = ta.size + tb.size - overlap;
  const jaccard = union > 0 ? overlap / union : 0;
  const minContain = overlap / Math.min(ta.size, tb.size);
  return jaccard >= 0.65 || (overlap >= 3 && minContain >= 0.8);
}

function findRecentDuplicateTask(
  openTasks: TaskRecord[],
  candidate: { ownerSlackId: string; title: string },
  now: Date,
  windowMs = 15 * 60_000,
): TaskRecord | null {
  const cutoffMs = now.getTime() - windowMs;
  for (const existing of openTasks) {
    if (existing.ownerSlackId !== candidate.ownerSlackId) continue;
    const createdMs = existing.createdAt?.getTime() ?? 0;
    if (createdMs < cutoffMs) continue;
    if (isLikelyDuplicateTaskTitle(existing.title, candidate.title)) {
      return existing;
    }
  }
  return null;
}

export async function executePulseTool(
  ctx: PulseToolContext,
  name: string,
  rawArgs: Record<string, unknown> = {},
): Promise<PulseToolResult> {
  const now = new Date();
  const todayIso = getLocalParts(now, ctx.config.TZ).dateIso;
  const actorId = ctx.actorSlackId || ctx.config.PULSE_MANAGER_ID;
  const actorName = ctx.actorName || ctx.actorEmail || 'Manager';

  switch (name) {
    case 'get_pulse_overview': {
      const [openTasks, reviewQueue, latestSweep] = await Promise.all([
        listOpenTasks(ctx.db),
        listPendingReviewQueue(ctx.db),
        getLatestSweepRun(ctx.db),
      ]);
      const overdue = openTasks.filter((t) => t.dueDate && t.dueDate < todayIso);
      const blocked = openTasks.filter((t) => t.status === 'Blocked');
      const byCompany: Record<string, { open: number; overdue: number }> = {};
      for (const co of [...COMPANIES, 'Unassigned']) {
        byCompany[co] = { open: 0, overdue: 0 };
      }
      for (const t of openTasks) {
        const key = t.company && byCompany[t.company] ? t.company : 'Unassigned';
        byCompany[key]!.open += 1;
        if (t.dueDate && t.dueDate < todayIso) byCompany[key]!.overdue += 1;
      }

      return {
        prose: `${openTasks.length} open tasks (${overdue.length} overdue, ${blocked.length} blocked), and ${reviewQueue.length} proofs waiting for review. Dry run is ${ctx.config.DRY_RUN ? 'ON' : 'OFF'}.`,
        data: {
          todayIso,
          openCount: openTasks.length,
          overdueCount: overdue.length,
          blockedCount: blocked.length,
          reviewQueueCount: reviewQueue.length,
          byCompany,
          dryRun: ctx.config.DRY_RUN,
          testOnlyUserId: ctx.config.TEST_ONLY_USER_ID ?? null,
          lastSweepAt: latestSweep?.startedAt.toISOString() ?? null,
          lastSweepStatus: latestSweep?.status ?? null,
        },
      };
    }

    case 'list_companies_and_contacts': {
      const companyFilter = normalizeCompanyName(
        typeof rawArgs.company === 'string' ? rawArgs.company : undefined,
      );
      const [people, contacts] = await Promise.all([
        listPeopleWithLoad(ctx.db, todayIso),
        listContacts(ctx.db, companyFilter ?? undefined),
      ]);
      const filteredPeople = companyFilter
        ? people.filter((p) =>
            (p.companies ?? []).some((c) => c.toLowerCase() === companyFilter.toLowerCase()),
          )
        : people;

      return {
        prose: `Found ${filteredPeople.length} active team members and ${contacts.length} business contacts${companyFilter ? ` for ${companyFilter}` : ''}.`,
        data: {
          companies: [...COMPANIES],
          team: filteredPeople.map((p) => ({
            slackUserId: p.slackUserId,
            name: p.displayName,
            realName: p.realName,
            handle: p.handle ?? null,
            email: p.email,
            roleTitle: p.roleTitle ?? null,
            department: p.department ?? null,
            phone: p.phone ?? null,
            tz: p.tz,
            tzLabel: p.tzLabel ?? null,
            statusEmoji: p.statusEmoji ?? null,
            statusText: p.statusText ?? null,
            startDate: p.startDate ?? null,
            pronouns: p.pronouns ?? null,
            isAdmin: Boolean(p.isAdmin),
            isOwner: Boolean(p.isOwner),
            customFields: p.customFields ?? {},
            companies: p.companies ?? [],
            openTaskCount: p.openTaskCount,
            overdueTaskCount: p.overdueTaskCount,
            onLeaveUntil: p.onLeaveUntil,
          })),
          contacts: contacts.map((c) => ({
            id: c.id,
            name: c.name,
            email: c.email,
            phone: c.phone,
            roleTitle: c.roleTitle,
            companies: c.companies,
            slackUserId: c.slackUserId,
          })),
        },
      };
    }

    case 'list_tasks': {
      const company = normalizeCompanyName(
        typeof rawArgs.company === 'string' ? rawArgs.company : undefined,
      );
      let ownerSlackId: string | undefined;
      if (typeof rawArgs.owner === 'string' && rawArgs.owner.trim()) {
        const res = await resolvePersonId(ctx, rawArgs.owner);
        if (res.error) throw new Error(res.error);
        ownerSlackId = res.userId ?? undefined;
      }

      const [tasks, roster] = await Promise.all([
        listTasksFiltered(ctx.db, {
          company: company ?? undefined,
          ownerSlackId,
          status:
            typeof rawArgs.status === 'string' ? (rawArgs.status as TaskStatus) : undefined,
          priority:
            typeof rawArgs.priority === 'string'
              ? (rawArgs.priority as TaskPriority)
              : undefined,
          overdueOnly: Boolean(rawArgs.overdueOnly),
          includeDone: Boolean(rawArgs.includeDone),
          todayIso,
          dueFrom: typeof rawArgs.dueFrom === 'string' ? rawArgs.dueFrom : undefined,
          dueTo: typeof rawArgs.dueTo === 'string' ? rawArgs.dueTo : undefined,
          search: typeof rawArgs.search === 'string' ? rawArgs.search : undefined,
          limit: typeof rawArgs.limit === 'number' ? rawArgs.limit : 40,
        }),
        getActiveRoster(ctx.db),
      ]);

      const nameMap = new Map(roster.map((p) => [p.slackUserId, p.displayName]));
      const items = tasks.map((t) => ({
        taskId: t.slackItemId,
        title: t.title,
        company: t.company ?? null,
        priority: t.priority ?? 'normal',
        status: t.status,
        owner: t.ownerSlackId ? (nameMap.get(t.ownerSlackId) ?? t.ownerSlackId) : 'Unassigned',
        ownerSlackId: t.ownerSlackId,
        dueDate: t.dueDate,
        overdue: Boolean(t.dueDate && t.dueDate < todayIso && t.status !== 'Done'),
        doneWhen: t.doneWhen,
        subtasksCount: t.subtasks?.length ?? 0,
        subtasksDone: t.subtasks?.filter((s) => s.done).length ?? 0,
      }));

      return {
        prose:
          items.length === 0
            ? 'No matching tasks found.'
            : `Found ${items.length} task${items.length === 1 ? '' : 's'}: ${items
                .slice(0, 5)
                .map((i) => `${i.title} (${i.owner}, due ${i.dueDate ?? 'unset'})`)
                .join('; ')}.`,
        data: { count: items.length, tasks: items },
      };
    }

    case 'get_calendar_schedule': {
      const startDate =
        typeof rawArgs.startDate === 'string' && isValidIsoDate(rawArgs.startDate)
          ? rawArgs.startDate
          : todayIso;
      const endDate =
        typeof rawArgs.endDate === 'string' && isValidIsoDate(rawArgs.endDate)
          ? rawArgs.endDate
          : addCalendarDays(startDate, 14);
      const company = normalizeCompanyName(
        typeof rawArgs.company === 'string' ? rawArgs.company : undefined,
      );
      let ownerSlackId: string | undefined;
      if (typeof rawArgs.owner === 'string' && rawArgs.owner.trim()) {
        const res = await resolvePersonId(ctx, rawArgs.owner);
        if (res.error) throw new Error(res.error);
        ownerSlackId = res.userId ?? undefined;
      }

      const [tasks, roster] = await Promise.all([
        listTasksFiltered(ctx.db, {
          company: company ?? undefined,
          ownerSlackId,
          dueFrom: startDate,
          dueTo: endDate,
          includeDone: false,
          limit: 200,
        }),
        getActiveRoster(ctx.db),
      ]);
      const nameMap = new Map(roster.map((p) => [p.slackUserId, p.displayName]));
      const byDate = new Map<string, Array<Record<string, unknown>>>();
      for (const t of tasks) {
        const key = t.dueDate ?? 'unscheduled';
        const list = byDate.get(key) ?? [];
        list.push({
          taskId: t.slackItemId,
          title: t.title,
          company: t.company ?? null,
          priority: t.priority ?? 'normal',
          status: t.status,
          owner: t.ownerSlackId ? (nameMap.get(t.ownerSlackId) ?? t.ownerSlackId) : 'Unassigned',
        });
        byDate.set(key, list);
      }

      const days = Array.from(byDate.entries()).map(([date, dayTasks]) => ({
        date,
        tasks: dayTasks,
      }));
      return {
        prose: `${tasks.length} open task${tasks.length === 1 ? '' : 's'} scheduled between ${startDate} and ${endDate}.`,
        data: { startDate, endDate, totalTasks: tasks.length, days },
      };
    }

    case 'assign_and_elaborate_tasks': {
      const request = typeof rawArgs.request === 'string' ? rawArgs.request.trim() : '';
      if (!request) throw new Error('request is required.');
      if (!ctx.ai?.configured) {
        throw new Error('No AI provider key is configured to draft/elaborate tasks.');
      }

      const defaultCompany = normalizeCompanyName(
        typeof rawArgs.company === 'string' ? rawArgs.company : undefined,
      );
      const defaultPriority =
        typeof rawArgs.priority === 'string' &&
        (TASK_PRIORITIES as readonly string[]).includes(rawArgs.priority)
          ? (rawArgs.priority as TaskPriority)
          : undefined;
      const explicitOwnerRaw = typeof rawArgs.owner === 'string' ? rawArgs.owner.trim() : '';
      const explicitOwnerRes = explicitOwnerRaw
        ? await resolvePersonId(ctx, explicitOwnerRaw)
        : { userId: null, displayName: null };
      const [roster, contacts] = await Promise.all([
        getActiveRoster(ctx.db),
        listContacts(ctx.db),
      ]);
      if (explicitOwnerRaw && !explicitOwnerRes.userId) {
        return {
          prose: `Could not match owner "${explicitOwnerRaw}" to a Slack teammate (${explicitOwnerRes.error ?? 'unknown member'}). Available team: ${roster
            .slice(0, 14)
            .map((p) => p.displayName)
            .join(', ')}. Please clarify who should own this task.`,
          data: { needsClarification: true, unresolvedOwnerHint: explicitOwnerRaw },
        };
      }

      const explicitDueDate =
        typeof rawArgs.dueDate === 'string' && isValidIsoDate(rawArgs.dueDate)
          ? rawArgs.dueDate
          : null;
      const fallbackDue = explicitDueDate ?? addWorkdays(todayIso, 2, ctx.config.TZ);
      const argDueTime = normalizeDueTime(
        typeof rawArgs.dueTime === 'string' ? rawArgs.dueTime : undefined,
      );

      const explicitContext: string[] = [];
      if (explicitOwnerRes.displayName) {
        explicitContext.push(`Assigned owner MUST be: ${explicitOwnerRes.displayName}`);
      }
      if (defaultCompany) explicitContext.push(`Company: ${defaultCompany}`);
      if (explicitDueDate) explicitContext.push(`Due date MUST be: ${explicitDueDate}`);
      if (argDueTime) explicitContext.push(`Due time: ${argDueTime} Asia/Dubai`);
      const promptForDraft = explicitContext.length
        ? `${request}\n\n[${explicitContext.join(' | ')}]`
        : request;

      const drafted = await draftTasksFromPrompt({
        ai: ctx.ai,
        promptText: promptForDraft,
        roster,
        contacts,
        defaultCompany,
        defaultPriority,
        actor: {
          slackUserId: actorId,
          displayName: actorName,
          email: ctx.actorEmail,
        },
        now,
        timeZone: ctx.config.TZ,
      });

      await recordAiUsage(ctx.db, {
        kind: 'draft',
        model: (await ctx.ai.settings()).textModel || 'auto',
        tokensIn: drafted.tokensIn,
        tokensOut: drafted.tokensOut,
        costUsd: drafted.estimatedCostUsd,
        createdBy: actorId,
      }).catch(() => undefined);

      const singleTask = drafted.proposals.length === 1;
      const enriched = drafted.proposals.map((p) => ({
        ...p,
        resolvedOwnerId:
          singleTask && explicitOwnerRes.userId
            ? explicitOwnerRes.userId
            : (p.resolvedOwnerId ?? explicitOwnerRes.userId ?? null),
        dueDate:
          singleTask && explicitDueDate
            ? explicitDueDate
            : (p.dueDate ?? fallbackDue),
        dueTime: argDueTime ?? normalizeDueTime(p.dueTime) ?? '18:00',
        company: (singleTask && defaultCompany) ? defaultCompany : (p.company ?? defaultCompany ?? null),
      }));

      const nameMap = new Map(roster.map((p) => [p.slackUserId, p.displayName]));
      const formatPlanSummary = (items: typeof enriched): string =>
        items
          .map((p, idx) => {
            const ownerName = p.resolvedOwnerId
              ? (nameMap.get(p.resolvedOwnerId) ?? p.resolvedOwnerId)
              : (p.ownerHint || 'Unassigned');
            const subLines = p.subtasks?.length
              ? ` | Subtasks: ${p.subtasks.map((s, si) => `${si + 1}) ${s}`).join('; ')}`
              : '';
            return `[${idx + 1}] Main task: ${p.title} | Owner: ${ownerName}${
              p.company ? ` (${p.company})` : ''
            } | By when: ${p.dueDate} at ${p.dueTime ?? '18:00'} Asia/Dubai${subLines} | Done when: ${p.doneWhen}`;
          })
          .join('\n');

      if (!ctx.requireConfirmation && rawArgs.previewOnly) {
        return {
          prose: `Drafted ${enriched.length} elaborated task${enriched.length === 1 ? '' : 's'} for review:\n${formatPlanSummary(enriched)}`,
          data: { previewOnly: true, proposals: enriched },
        };
      }

      const unresolvedOwners = enriched.filter((p) => !p.resolvedOwnerId);
      if (unresolvedOwners.length > 0) {
        const draftId = crypto.randomUUID();
        await saveTaskDraft(ctx.db, {
          id: draftId,
          createdBy: actorId,
          listId: ctx.config.PULSE_LIST_ID,
          prompt: request,
          tasks: enriched,
        });
        return {
          prose: `Elaborated ${enriched.length} task(s), but I need you to confirm who owns: ${unresolvedOwners
            .map((u) => `"${u.title}"`)
            .join(', ')}. Available team: ${roster
            .slice(0, 12)
            .map((p) => p.displayName)
            .join(', ')}.`,
          data: { needsClarification: true, draftId, proposals: enriched },
        };
      }

      if (ctx.requireConfirmation && rawArgs.confirmed !== true) {
        const draftId = crypto.randomUUID();
        await saveTaskDraft(ctx.db, {
          id: draftId,
          createdBy: actorId,
          listId: ctx.config.PULSE_LIST_ID,
          prompt: request,
          tasks: enriched,
        });
        return {
          prose:
            `Elaborated ${enriched.length} task${enriched.length === 1 ? '' : 's'} (awaiting Manager confirmation — NOT delegated yet):\n` +
            `${formatPlanSummary(enriched)}\n` +
            `Present this simple summary to the manager (Main task, Subtasks, Owner, By when Date + Time, Done when) and ask them to confirm before calling confirm_and_delegate_draft (draftId=${draftId}).`,
          data: {
            awaitingManagerConfirmation: true,
            draftId,
            proposals: enriched,
          },
        };
      }

      const existingOpen = await listOpenTasks(ctx.db);
      const uniqueRows: typeof enriched = [];
      const deduplicated: Array<{ title: string; existingTaskId: string; existingTitle: string }> = [];

      for (const p of enriched) {
        const dup = findRecentDuplicateTask(
          existingOpen,
          { ownerSlackId: p.resolvedOwnerId!, title: p.title },
          now,
        );
        if (dup) {
          deduplicated.push({
            title: p.title,
            existingTaskId: dup.slackItemId,
            existingTitle: dup.title,
          });
        } else {
          uniqueRows.push(p);
        }
      }

      if (uniqueRows.length === 0) {
        const firstDup = deduplicated[0]!;
        return {
          prose: `Skipped duplicate creation because "${firstDup.existingTitle}" (${firstDup.existingTaskId}) was already created moments ago for the same owner.`,
          data: { created: [], failed: [], ownersNotified: 0, deduplicated },
        };
      }

      const res = await createAndNotifyTasks({
        db: ctx.db,
        slack: ctx.slack,
        listRepo: ctx.listRepo,
        listId: ctx.config.PULSE_LIST_ID,
        rows: uniqueRows.map((p) => ({
          title: p.title,
          ownerSlackId: p.resolvedOwnerId!,
          dueDate: p.dueDate!,
          dueTime: p.dueTime ?? '18:00',
          doneWhen: p.doneWhen,
          company: p.company ?? null,
          priority: p.priority ?? 'normal',
          description: p.description ?? null,
          subtasks: buildSubtasksFromStrings(p.subtasks),
        })),
        actorId,
        managerId: ctx.config.PULSE_MANAGER_ID,
        contextTag: `agent_assign:${Date.now()}`,
      });

      const dedupNote =
        deduplicated.length > 0
          ? ` (skipped ${deduplicated.length} recent duplicate${deduplicated.length === 1 ? '' : 's'})`
          : '';
      return {
        prose: `Confirmed & delegated ${res.created.length} task${res.created.length === 1 ? '' : 's'}${
          ctx.config.DRY_RUN ? ' (dry run: Slack DMs logged)' : ` and notified ${res.ownersNotified} owner(s) in Slack`
        }: ${res.created
          .map(
            (c) =>
              `${c.company ? `[${c.company}] ` : ''}${c.title} -> ${
                nameMap.get(c.ownerSlackId) ?? c.ownerSlackId
              } (due ${c.dueDate}${c.dueTime ? ` at ${c.dueTime}` : ''})`,
          )
          .join('; ')}.${dedupNote}`,
        data: { created: res.created, failed: res.failed, ownersNotified: res.ownersNotified, deduplicated },
      };
    }

    case 'confirm_and_delegate_draft': {
      const rawDraftId = typeof rawArgs.draftId === 'string' ? rawArgs.draftId.trim() : '';
      const isUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawDraftId);
      let draft = isUuid ? await getTaskDraft(ctx.db, rawDraftId) : null;
      if (!draft) {
        draft = await getLatestUnconsumedDraftByUser(ctx.db, actorId);
      }
      if (!draft || draft.consumedAt) {
        throw new Error(
          `Draft ${rawDraftId || '(none)'} was already delegated or does not exist. Draft the task first with assign_and_elaborate_tasks.`,
        );
      }
      const draftId = draft.id;
      const resolvedRows = (draft.tasks ?? []).filter((t) => Boolean(t.resolvedOwnerId && t.dueDate));
      if (resolvedRows.length === 0) {
        throw new Error(`Draft ${draftId} has missing owner or due date; clarify details first.`);
      }
      const res = await assignDraftTasks({
        db: ctx.db,
        slack: ctx.slack,
        listRepo: ctx.listRepo,
        draftId,
        rows: resolvedRows.map((t) => ({
          title: t.title,
          ownerSlackId: t.resolvedOwnerId!,
          dueDate: t.dueDate!,
          dueTime: t.dueTime ?? '18:00',
          doneWhen: t.doneWhen,
          company: t.company ?? null,
          priority: t.priority ?? 'normal',
          description: t.description ?? null,
          subtasks: t.subtasks ?? [],
        })),
        actorId,
        managerId: ctx.config.PULSE_MANAGER_ID,
      });
      const roster = await getActiveRoster(ctx.db);
      const nameMap = new Map(roster.map((p) => [p.slackUserId, p.displayName]));
      return {
        prose: `Confirmed & delegated ${res.created.length} task${res.created.length === 1 ? '' : 's'} live to Slack: ${res.created
          .map(
            (c) =>
              `${c.title} -> ${nameMap.get(c.ownerSlackId) ?? c.ownerSlackId} (due ${c.dueDate}${
                c.dueTime ? ` at ${c.dueTime}` : ''
              })`,
          )
          .join('; ')}.`,
        data: { created: res.created, failed: res.failed, ownersNotified: res.ownersNotified },
      };
    }

    case 'update_task': {
      const { task, error } = await resolveTaskTarget(ctx, {
        taskId: typeof rawArgs.taskId === 'string' ? rawArgs.taskId : undefined,
        taskTitle: typeof rawArgs.taskTitle === 'string' ? rawArgs.taskTitle : undefined,
      });
      if (!task) throw new Error(error ?? 'Task not found.');

      const patch: Parameters<typeof updateTaskLocalFields>[2] = {};
      const slackPatch: Parameters<SlackListRepo['updateTaskCells']>[2] = {};

      if (typeof rawArgs.status === 'string' && (TASK_STATUSES as readonly string[]).includes(rawArgs.status)) {
        patch.status = rawArgs.status as TaskStatus;
        slackPatch.status = rawArgs.status as TaskStatus;
      }
      if (typeof rawArgs.dueDate === 'string' && isValidIsoDate(rawArgs.dueDate)) {
        patch.dueDate = rawArgs.dueDate;
        slackPatch.dueDate = rawArgs.dueDate;
      }
      if (typeof rawArgs.dueTime === 'string') {
        const dt = normalizeDueTime(rawArgs.dueTime);
        if (dt) patch.dueTime = dt;
      }
      if (typeof rawArgs.owner === 'string' && rawArgs.owner.trim()) {
        const ownerRes = await resolvePersonId(ctx, rawArgs.owner);
        if (ownerRes.error) throw new Error(ownerRes.error);
        patch.ownerSlackId = ownerRes.userId;
        slackPatch.ownerSlackId = ownerRes.userId;
      }
      if (typeof rawArgs.company === 'string') {
        const co = normalizeCompanyName(rawArgs.company);
        patch.company = co;
        slackPatch.company = co;
      }
      if (
        typeof rawArgs.priority === 'string' &&
        (TASK_PRIORITIES as readonly string[]).includes(rawArgs.priority)
      ) {
        patch.priority = rawArgs.priority as TaskPriority;
        slackPatch.priority = rawArgs.priority as TaskPriority;
      }
      if (typeof rawArgs.title === 'string' && rawArgs.title.trim()) {
        patch.title = rawArgs.title.trim();
        slackPatch.title = rawArgs.title.trim();
      }
      if (typeof rawArgs.doneWhen === 'string' && rawArgs.doneWhen.trim()) {
        patch.doneWhen = rawArgs.doneWhen.trim();
        slackPatch.doneWhen = rawArgs.doneWhen.trim();
      }
      if (typeof rawArgs.description === 'string') {
        patch.description = rawArgs.description.trim() || null;
      }

      const nextSubtasks = [...(task.subtasks ?? [])];
      if (Array.isArray(rawArgs.addSubtasks)) {
        for (const s of rawArgs.addSubtasks) {
          if (typeof s === 'string' && s.trim()) {
            nextSubtasks.push({
              id: crypto.randomUUID().slice(0, 8),
              title: s.trim(),
              done: false,
            });
          }
        }
        patch.subtasks = nextSubtasks;
      }
      if (typeof rawArgs.toggleSubtaskTitle === 'string' && rawArgs.toggleSubtaskTitle.trim()) {
        const needle = rawArgs.toggleSubtaskTitle.trim().toLowerCase();
        const hit = nextSubtasks.find((s) => s.title.toLowerCase().includes(needle));
        if (hit) {
          hit.done = !hit.done;
          patch.subtasks = nextSubtasks;
        }
      }

      if (Object.keys(slackPatch).length > 0) {
        await ctx.listRepo.updateTaskCells(task.slackListId, task.slackItemId, slackPatch);
      }
      if (Object.keys(patch).length > 0) {
        await updateTaskLocalFields(ctx.db, task.slackItemId, patch);
        await recordAppEvent(ctx.db, {
          level: 'info',
          category: 'task_updated',
          message: `${actorName} (${actorId}) updated task "${patch.title ?? task.title}" (${task.slackItemId}): ${Object.keys(patch).join(', ')}.`,
          meta: {
            taskId: task.slackItemId,
            title: patch.title ?? task.title,
            changedFields: Object.keys(patch),
            actorId,
            actorName,
          },
        });
      }
      let notifiedNewOwner = false;
      if (patch.ownerSlackId && patch.ownerSlackId !== task.ownerSlackId) {
        notifiedNewOwner = await notifyReassignedTaskOwner({
          db: ctx.db,
          slack: ctx.slack,
          actorId,
          task: {
            slackListId: task.slackListId,
            slackItemId: task.slackItemId,
            title: patch.title ?? task.title,
            ownerSlackId: patch.ownerSlackId,
            dueDate: patch.dueDate ?? task.dueDate,
            dueTime: patch.dueTime ?? task.dueTime,
            doneWhen: patch.doneWhen ?? task.doneWhen,
            company: patch.company !== undefined ? patch.company : task.company,
            priority: patch.priority ?? task.priority,
            description: patch.description !== undefined ? patch.description : task.description,
            subtasks: patch.subtasks ?? task.subtasks,
          },
        });
      }
      if (typeof rawArgs.comment === 'string' && rawArgs.comment.trim()) {
        await addTaskComment(ctx.db, {
          taskId: task.slackItemId,
          authorId: actorId,
          authorName: actorName,
          body: rawArgs.comment.trim(),
        });
      }

      const updated = await getTaskById(ctx.db, task.slackItemId);
      return {
        prose: `Updated "${updated?.title ?? task.title}" (status: ${updated?.status ?? task.status}, due: ${updated?.dueDate ?? 'unset'})${notifiedNewOwner ? ' and notified new owner in Slack' : ''}.`,
        data: { task: updated, notifiedNewOwner },
      };
    }

    case 'send_task_reminder': {
      const { task, error } = await resolveTaskTarget(ctx, {
        taskId: typeof rawArgs.taskId === 'string' ? rawArgs.taskId : undefined,
        taskTitle: typeof rawArgs.taskTitle === 'string' ? rawArgs.taskTitle : undefined,
      });
      if (!task) throw new Error(error ?? 'Task not found.');
      if (!task.ownerSlackId) {
        throw new Error(`"${task.title}" has no owner assigned yet.`);
      }

      const customNote =
        typeof rawArgs.customNote === 'string' && rawArgs.customNote.trim()
          ? rawArgs.customNote.trim()
          : null;
      const blocks = buildNudgeDmBlocks(task, 2);
      if (customNote) {
        blocks.splice(1, 0, {
          type: 'section',
          text: { type: 'mrkdwn', text: `*Note from ${actorName}:* ${customNote}` },
        });
      }

      const res = await ctx.slack.postMessage({
        kind: 'dm',
        userId: task.ownerSlackId,
        text: `Reminder: ${task.company ? `[${task.company}] ` : ''}${task.title}${
          customNote ? ` — ${customNote}` : ''
        }`,
        blocks,
        contextLabel: `manual_nudge:${task.slackItemId}`,
      });

      await addTaskComment(ctx.db, {
        taskId: task.slackItemId,
        authorId: actorId,
        authorName: actorName,
        body: `Sent reminder DM${res.dryRun ? ' (dry-run)' : ''}${customNote ? `: ${customNote}` : '.'}`,
      });

      return {
        prose: `${res.dryRun ? 'Logged (dry-run)' : 'Sent'} Slack reminder for "${task.title}" to <@${task.ownerSlackId}>.`,
        data: { ok: res.ok, dryRun: res.dryRun, taskId: task.slackItemId, ownerSlackId: task.ownerSlackId },
      };
    }

    case 'submit_task_proof': {
      if (!ctx.proofPipeline) {
        throw new Error('Proof pipeline is unavailable.');
      }
      const { task, error } = await resolveTaskTarget(ctx, {
        taskId: typeof rawArgs.taskId === 'string' ? rawArgs.taskId : undefined,
        taskTitle: typeof rawArgs.taskTitle === 'string' ? rawArgs.taskTitle : undefined,
      });
      if (!task) throw new Error(error ?? 'Task not found.');

      const proofUrl = typeof rawArgs.proofUrl === 'string' ? rawArgs.proofUrl.trim() : null;
      const note = typeof rawArgs.note === 'string' ? rawArgs.note.trim() : null;
      const slackFiles = ctx.pendingSlackFiles ?? [];
      if (!proofUrl && !note && slackFiles.length === 0) {
        throw new Error('Provide a proofUrl, attached Slack file, or completion note.');
      }

      const result = await ctx.proofPipeline.processSubmission({
        taskId: task.slackItemId,
        listId: task.slackListId,
        submittedBy: ctx.actorSlackId || actorName,
        url: proofUrl,
        files: slackFiles,
        note,
        skipAckDm: true,
      });

      return {
        prose: `Proof verified for "${task.title}" (AI Score: ${result.aiScore}/100, verdict: ${result.outcome.replace('_', ' ')}). ${result.summary}`,
        data: {
          taskId: task.slackItemId,
          proofId: result.proofId,
          outcome: result.outcome,
          aiScore: result.aiScore,
          summary: result.summary,
          missing: result.missing ?? null,
          confidence: result.confidence ?? null,
        },
      };
    }

    case 'list_review_queue': {
      const queue = await listPendingReviewQueue(ctx.db);
      return {
        prose:
          queue.length === 0
            ? 'No proofs are waiting for manager review.'
            : `${queue.length} submission${queue.length === 1 ? '' : 's'} waiting for review: ${queue
                .slice(0, 5)
                .map((q) => `#${q.proofId} "${q.taskTitle}" (${q.verdictOutcome})`)
                .join('; ')}.`,
        data: { count: queue.length, items: queue },
      };
    }

    case 'review_proof': {
      const proofId = Number(rawArgs.proofId);
      const decision = rawArgs.decision === 'send_back' ? 'send_back' : 'approve';
      if (!Number.isInteger(proofId) || proofId <= 0) {
        throw new Error('Valid proofId is required.');
      }
      if (decision === 'approve') {
        const res = await approveSubmittedProof({
          db: ctx.db,
          slack: ctx.slack,
          listRepo: ctx.listRepo,
          proofId,
          reviewerSlackId: actorId,
        });
        return {
          prose: `Approved proof #${proofId} and closed "${res.taskTitle}".`,
          data: { proofId, decision, taskTitle: res.taskTitle },
        };
      }
      const note = typeof rawArgs.note === 'string' ? rawArgs.note.trim() : '';
      if (!note) throw new Error('A feedback note is required when sending proof back.');
      const res = await sendBackSubmittedProof({
        db: ctx.db,
        slack: ctx.slack,
        listRepo: ctx.listRepo,
        proofId,
        reviewerSlackId: actorId,
        note,
      });
      return {
        prose: `Sent "${res.taskTitle}" back to In progress with note: ${note}`,
        data: { proofId, decision, taskTitle: res.taskTitle },
      };
    }

    case 'manage_leave': {
      const personHint = typeof rawArgs.person === 'string' ? rawArgs.person : '';
      const untilRaw = typeof rawArgs.untilDate === 'string' ? rawArgs.untilDate.trim() : '';
      const personRes = await resolvePersonId(ctx, personHint);
      if (personRes.error || !personRes.userId) {
        throw new Error(personRes.error ?? 'Person not found.');
      }
      const clearing = !untilRaw || untilRaw.toLowerCase() === 'off' || untilRaw.toLowerCase() === 'clear';
      if (clearing) {
        await cancelActiveLeavesForPerson(ctx.db, personRes.userId, todayIso);
        await setPersonOnLeaveUntil(ctx.db, personRes.userId, null);
        return {
          prose: `Resumed reminders for ${personRes.displayName}.`,
          data: { slackUserId: personRes.userId, onLeaveUntil: null },
        };
      }
      if (!isValidIsoDate(untilRaw)) {
        throw new Error('untilDate must be YYYY-MM-DD or "off".');
      }
      const startRaw = typeof rawArgs.startDate === 'string' ? rawArgs.startDate.trim() : '';
      const startDate = isValidIsoDate(startRaw) ? startRaw : (todayIso <= untilRaw ? todayIso : untilRaw);
      const leaveStatus =
        typeof rawArgs.status === 'string' && (LEAVE_STATUSES as readonly string[]).includes(rawArgs.status)
          ? rawArgs.status
          : 'Approved';
      const entry = await createLeaveEntry(
        ctx.db,
        {
          slackUserId: personRes.userId,
          startDate,
          endDate: untilRaw,
          leaveType: typeof rawArgs.leaveType === 'string' ? rawArgs.leaveType : 'Annual',
          status: leaveStatus,
          note: typeof rawArgs.note === 'string' ? rawArgs.note : 'Scheduled via AI assistant',
          createdBy: actorId,
        },
        todayIso,
      );
      return {
        prose: `Recorded ${entry.leaveType} leave (${entry.status}) for ${personRes.displayName} (${entry.startDate} to ${entry.endDate})${
          entry.status === 'Approved' ? ' and paused reminders accordingly' : ''
        }.`,
        data: { slackUserId: personRes.userId, leaveEntry: entry, onLeaveUntil: entry.endDate },
      };
    }

    case 'list_leaves': {
      const monthRaw = typeof rawArgs.month === 'string' ? rawArgs.month.trim() : null;
      const { year, month } = parseYearMonth(monthRaw, todayIso);
      const { ymStr, firstOfMonth, lastOfMonth } = monthDateBounds(year, month);
      const company = normalizeCompanyName(
        typeof rawArgs.company === 'string' ? rawArgs.company : undefined,
      );
      let slackUserId: string | undefined;
      if (typeof rawArgs.person === 'string' && rawArgs.person.trim()) {
        const res = await resolvePersonId(ctx, rawArgs.person);
        if (res.error) throw new Error(res.error);
        slackUserId = res.userId ?? undefined;
      }
      const entries = await listLeaveEntries(ctx.db, {
        startDate: firstOfMonth,
        endDate: lastOfMonth,
        company: company ?? undefined,
        slackUserId,
      });
      const pdfExportUrl = `/app/leave/export.pdf?month=${ymStr}${company ? `&company=${encodeURIComponent(company)}` : ''}`;
      return {
        prose: `Found ${entries.length} leave entry/entries for ${ymStr}${company ? ` in ${company}` : ''}. Monthly PDF export is available at ${pdfExportUrl}.`,
        data: { month: ymStr, count: entries.length, pdfExportUrl, entries },
      };
    }

    case 'update_leave_status': {
      const statusRaw = typeof rawArgs.status === 'string' ? rawArgs.status.trim() : '';
      if (!(LEAVE_STATUSES as readonly string[]).includes(statusRaw)) {
        throw new Error('status must be Approved, Pending, Rejected, or Cancelled.');
      }
      const nextStatus = statusRaw as LeaveStatus;
      let leaveId = Number(rawArgs.leaveId);
      if (!Number.isInteger(leaveId) || leaveId <= 0) {
        const personHint = typeof rawArgs.person === 'string' ? rawArgs.person.trim() : '';
        if (!personHint) throw new Error('Provide leaveId or person.');
        const personRes = await resolvePersonId(ctx, personHint);
        if (personRes.error || !personRes.userId) {
          throw new Error(personRes.error ?? `Person "${personHint}" not found.`);
        }
        const entries = await listLeaveEntries(ctx.db, {
          slackUserId: personRes.userId,
          limit: 10,
        });
        const target =
          entries.find((e) => e.endDate >= todayIso && e.status !== 'Cancelled') ?? entries[0];
        if (!target) {
          throw new Error(`No leave entry found for ${personRes.displayName}.`);
        }
        leaveId = target.id;
      }
      const updated = await updateLeaveStatus(ctx.db, leaveId, nextStatus, todayIso);
      if (!updated) throw new Error(`Leave entry #${leaveId} not found.`);
      return {
        prose: `Updated ${updated.personName}'s ${updated.leaveType} leave (${updated.startDate} to ${updated.endDate}) to ${updated.status} and synced reminder pauses.`,
        data: { leaveEntry: updated },
      };
    }

    case 'manage_recurring_rules': {
      const action = String(rawArgs.action ?? 'list');
      if (action === 'list') {
        const rules = await listAllRecurringRules(ctx.db);
        return {
          prose: `Found ${rules.length} recurring task rule${rules.length === 1 ? '' : 's'}.`,
          data: { rules },
        };
      }
      if (action === 'create') {
        const title = typeof rawArgs.title === 'string' ? rawArgs.title.trim() : '';
        const doneWhen = typeof rawArgs.doneWhen === 'string' ? rawArgs.doneWhen.trim() : '';
        if (!title || !doneWhen) throw new Error('title and doneWhen are required.');
        const ownerRes =
          typeof rawArgs.owner === 'string' ? await resolvePersonId(ctx, rawArgs.owner) : null;
        if (ownerRes?.error) throw new Error(ownerRes.error);
        const cadence =
          rawArgs.cadence === 'daily_workdays' || rawArgs.cadence === 'monthly'
            ? (rawArgs.cadence as RecurringCadence)
            : 'weekly';
        const company = normalizeCompanyName(
          typeof rawArgs.company === 'string' ? rawArgs.company : undefined,
        );
        const priority =
          typeof rawArgs.priority === 'string' &&
          (TASK_PRIORITIES as readonly string[]).includes(rawArgs.priority)
            ? (rawArgs.priority as TaskPriority)
            : 'normal';

        const rule = await createRecurringRule(ctx.db, {
          slackListId: ctx.config.PULSE_LIST_ID,
          title,
          ownerSlackId: ownerRes?.userId ?? null,
          doneWhen,
          company,
          priority,
          cadence,
          dayOfWeek: typeof rawArgs.dayOfWeek === 'number' ? rawArgs.dayOfWeek : 0,
          dayOfMonth: typeof rawArgs.dayOfMonth === 'number' ? rawArgs.dayOfMonth : 1,
          createdBy: actorId,
        });
        return {
          prose: `Created recurring rule #${rule.id}: "${rule.title}" (${rule.cadence}).`,
          data: { rule },
        };
      }
      const ruleId = Number(rawArgs.ruleId);
      if (!Number.isInteger(ruleId) || ruleId <= 0) throw new Error('Valid ruleId is required.');
      if (action === 'pause') {
        await setRecurringRuleActive(ctx.db, ruleId, false);
        return { prose: `Paused recurring rule #${ruleId}.`, data: { ruleId, active: false } };
      }
      if (action === 'resume') {
        await setRecurringRuleActive(ctx.db, ruleId, true);
        return { prose: `Resumed recurring rule #${ruleId}.`, data: { ruleId, active: true } };
      }
      if (action === 'delete') {
        await deleteRecurringRule(ctx.db, ruleId);
        return { prose: `Deleted recurring rule #${ruleId}.`, data: { ruleId, deleted: true } };
      }
      throw new Error(`Unsupported recurring action "${action}".`);
    }

    case 'list_teams': {
      const teams = await listTeamsWithMembers(ctx.db);
      const summary = teams
        .map(
          (t) =>
            `${t.name}${t.company ? ` (${t.company})` : ''}: Managers [${t.managers.map((m) => m.displayName).join(', ') || 'None'}], Members [${t.members.map((m) => m.displayName).join(', ') || 'None'}], ${t.openTaskCount} open task(s)`,
        )
        .join(' | ');
      return {
        prose: teams.length > 0 ? `Found ${teams.length} team(s): ${summary}` : 'No separate teams created yet.',
        data: { teams },
      };
    }

    case 'manage_team': {
      const action = String(rawArgs.action ?? 'save');
      if (action === 'delete') {
        let targetId = Number(rawArgs.teamId);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          const byName = typeof rawArgs.name === 'string' ? await findTeamByName(ctx.db, rawArgs.name) : null;
          if (!byName) throw new Error('Provide a valid teamId or team name to delete.');
          targetId = byName.id;
        }
        const ok = await deleteTeam(ctx.db, targetId);
        return {
          prose: ok ? `Deleted team #${targetId}.` : `Team #${targetId} not found.`,
          data: { deleted: ok, teamId: targetId },
        };
      }

      const name = typeof rawArgs.name === 'string' ? rawArgs.name.trim() : '';
      if (!name) throw new Error('Team name is required.');

      const resolveList = async (rawList: unknown): Promise<string[]> => {
        if (!Array.isArray(rawList)) return [];
        const ids: string[] = [];
        for (const item of rawList) {
          if (typeof item !== 'string' || !item.trim()) continue;
          const r = await resolvePersonId(ctx, item.trim());
          if (r.error) throw new Error(r.error);
          if (r.userId) ids.push(r.userId);
        }
        return ids;
      };

      const managerIds = rawArgs.managers !== undefined ? await resolveList(rawArgs.managers) : undefined;
      const memberIds = rawArgs.members !== undefined ? await resolveList(rawArgs.members) : undefined;
      const company =
        typeof rawArgs.company === 'string' && rawArgs.company.trim()
          ? normalizeCompanyName(rawArgs.company)
          : null;

      const team = await saveTeam(ctx.db, {
        id: Number.isInteger(Number(rawArgs.teamId)) ? Number(rawArgs.teamId) : undefined,
        name,
        description: typeof rawArgs.description === 'string' ? rawArgs.description : undefined,
        company,
        managerIds,
        memberIds,
        grantDashboardManager: rawArgs.grantDashboardManager !== false,
      });

      return {
        prose: `Saved team "${team.name}" with ${team.managers.length} manager(s) (${team.managers.map((m) => m.displayName).join(', ') || 'none'}) and ${team.members.length} member(s).`,
        data: { team },
      };
    }

    case 'delete_task': {
      const taskIdArg = typeof rawArgs.taskId === 'string' ? rawArgs.taskId.trim() : '';
      const taskTitleArg = typeof rawArgs.taskTitle === 'string' ? rawArgs.taskTitle.trim() : '';
      let task = taskIdArg ? await getTaskById(ctx.db, taskIdArg) : null;
      if (!task && taskTitleArg) {
        const matches = await listTasksFiltered(ctx.db, {
          search: taskTitleArg,
          includeDone: true,
          limit: 5,
        });
        task = matches[0] ?? null;
      }
      if (!task) {
        throw new Error('Could not find matching task to delete. Provide exact taskId or taskTitle.');
      }
      await ctx.listRepo.deleteTaskRow?.(task.slackListId, task.slackItemId);
      const deleted = await deleteTaskCompletely(ctx.db, task.slackItemId);
      await recordAppEvent(ctx.db, {
        level: 'info',
        category: 'task_deleted',
        message: `${actorId} permanently deleted task "${task.title}" (${task.slackItemId}) via tool.`,
      });
      return {
        prose: `Permanently deleted "${task.title}" (${task.slackItemId}) from Pulse and Slack.`,
        data: { deleted, taskId: task.slackItemId, title: task.title },
      };
    }

    default:
      throw new Error(`Unknown Pulse tool: ${name}`);
  }
}
