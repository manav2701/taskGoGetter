import type { WebClient } from '@slack/web-api';
import type { HomeView, KnownBlock, ModalView } from '@slack/types';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { listLeaveEntries } from '../db/repositories/leave.js';
import {
  getActiveRoster,
  resolveIsDashboardManager,
  resolvePersonForSession,
} from '../db/repositories/people.js';
import { listPendingReviewQueue } from '../db/repositories/proofs.js';
import { listTasksFiltered } from '../db/repositories/tasks.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import {
  addWorkdays,
  DOW_SHORT,
  getLocalParts,
  isoWeekday,
  MONTH_NAMES,
  monthDateBounds,
} from '../engine/dates.js';
import {
  COMPANIES,
  LEAVE_TYPES,
  TASK_PRIORITIES,
  type LeaveEntryRecord,
  type PersonRecord,
  type TaskPriority,
  type TaskRecord,
} from '../types/domain.js';
import { ACTION_IDS, CALLBACK_IDS } from './blocks.js';

const PRIORITY_ORDER: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const STATUS_ORDER: Record<string, number> = {
  Blocked: 0,
  'In progress': 1,
  'Not started': 2,
  Submitted: 3,
  Done: 4,
};

const MO_REPLY_TTL_MS = 15 * 60 * 1000;
const recentMoReplies = new Map<string, { question: string; answer: string; at: number }>();

export function setRecentMoReply(userId: string, question: string, answer: string): void {
  recentMoReplies.set(userId, { question, answer, at: Date.now() });
}

export function getRecentMoReply(userId: string): { question: string; answer: string } | null {
  const entry = recentMoReplies.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.at > MO_REPLY_TTL_MS) {
    recentMoReplies.delete(userId);
    return null;
  }
  return { question: entry.question, answer: entry.answer };
}

export function sortTasksByPriorityAndDue(tasks: TaskRecord[]): TaskRecord[] {
  return [...tasks].sort((a, b) => {
    const pDiff =
      PRIORITY_ORDER[a.priority ?? 'normal'] - PRIORITY_ORDER[b.priority ?? 'normal'];
    if (pDiff !== 0) return pDiff;
    const dA = a.dueDate ?? '9999-99-99';
    const dB = b.dueDate ?? '9999-99-99';
    if (dA !== dB) return dA.localeCompare(dB);
    return (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
  });
}

function priorityEmoji(priority?: TaskPriority): string {
  switch (priority) {
    case 'urgent':
      return ':red_circle:';
    case 'high':
      return ':large_orange_diamond:';
    case 'low':
      return ':small_blue_diamond:';
    default:
      return ':white_circle:';
  }
}

function statusEmoji(status: string): string {
  switch (status) {
    case 'Done':
      return ':white_check_mark:';
    case 'Blocked':
      return ':octagonal_sign:';
    case 'Submitted':
      return ':hourglass_flowing_sand:';
    case 'In progress':
      return ':hammer_and_wrench:';
    default:
      return ':radio_button:';
  }
}

function asciiProgressBar(filledCount: number, totalCount: number, width = 10): string {
  const safeTotal = Math.max(1, totalCount);
  const ratio = Math.min(1, Math.max(0, filledCount / safeTotal));
  const filled = filledCount > 0 ? Math.max(1, Math.round(ratio * width)) : 0;
  return `${'■'.repeat(filled)}${'□'.repeat(width - filled)}`;
}

function formatHumanDate(iso: string): string {
  const dow = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
    isoWeekday(iso)
  ] ?? DOW_SHORT[isoWeekday(iso)];
  const parts = iso.split('-').map(Number);
  const m = MONTH_NAMES[(parts[1] ?? 1) - 1] ?? '';
  return `${dow} ${parts[2] ?? ''} ${m}`.trim();
}

function clip(s: string, maxLen: number): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export function buildSelfTaskModal(input: {
  todayIso: string;
  defaultDueDate: string;
  defaultCompany?: string | null;
}): ModalView {
  const coOptions = [
    { text: { type: 'plain_text' as const, text: 'Auto-detect / My company' }, value: 'auto' },
    ...COMPANIES.map((c) => ({
      text: { type: 'plain_text' as const, text: c },
      value: c,
    })),
  ];
  const initCo =
    input.defaultCompany && (COMPANIES as readonly string[]).includes(input.defaultCompany)
      ? coOptions.find((o) => o.value === input.defaultCompany)
      : coOptions[0];

  const priOptions = TASK_PRIORITIES.map((p) => ({
    text: { type: 'plain_text' as const, text: p.charAt(0).toUpperCase() + p.slice(1) },
    value: p,
  }));

  return {
    type: 'modal',
    callback_id: CALLBACK_IDS.SELF_TASK_MODAL,
    title: { type: 'plain_text', text: 'New Self-Task' },
    submit: { type: 'plain_text', text: 'Create & Notify' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: ':zap: Pulse AI elaborates short briefs into concrete deliverables, syncs to your Slack List, and tracks reminders + proof verification automatically.',
          },
        ],
      },
      {
        type: 'input',
        block_id: 'self_task_prompt_block',
        label: { type: 'plain_text', text: 'What do you need to get done?' },
        element: {
          type: 'plain_text_input',
          action_id: 'self_task_prompt_input',
          multiline: true,
          placeholder: {
            type: 'plain_text',
            text: 'e.g. Audit 20 FCB Academy sponsorship contacts and share spreadsheet link',
          },
        },
      },
      {
        type: 'input',
        block_id: 'self_task_company_block',
        label: { type: 'plain_text', text: 'Company' },
        element: {
          type: 'static_select',
          action_id: 'self_task_company_input',
          initial_option: initCo,
          options: coOptions,
        },
      },
      {
        type: 'input',
        block_id: 'self_task_priority_block',
        label: { type: 'plain_text', text: 'Priority' },
        element: {
          type: 'static_select',
          action_id: 'self_task_priority_input',
          initial_option: priOptions.find((p) => p.value === 'normal'),
          options: priOptions,
        },
      },
      {
        type: 'input',
        block_id: 'self_task_due_block',
        label: { type: 'plain_text', text: 'Due date' },
        element: {
          type: 'datepicker',
          action_id: 'self_task_due_input',
          initial_date: input.defaultDueDate,
        },
      },
      {
        type: 'input',
        block_id: 'self_task_time_block',
        optional: true,
        label: { type: 'plain_text', text: 'Due time (24h Asia/Dubai, optional)' },
        element: {
          type: 'plain_text_input',
          action_id: 'self_task_time_input',
          initial_value: '18:00',
          placeholder: { type: 'plain_text', text: '18:00 or 5pm' },
        },
      },
    ],
  };
}

export function buildTeamAssignModal(input: {
  defaultDueDate: string;
}): ModalView {
  const coOptions = [
    { text: { type: 'plain_text' as const, text: 'Auto-detect from person / prompt' }, value: 'auto' },
    ...COMPANIES.map((c) => ({
      text: { type: 'plain_text' as const, text: c },
      value: c,
    })),
  ];
  const priOptions = TASK_PRIORITIES.map((p) => ({
    text: { type: 'plain_text' as const, text: p.charAt(0).toUpperCase() + p.slice(1) },
    value: p,
  }));

  return {
    type: 'modal',
    callback_id: CALLBACK_IDS.TEAM_ASSIGN_MODAL,
    title: { type: 'plain_text', text: 'Assign Task to Team' },
    submit: { type: 'plain_text', text: 'Delegate Task' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'input',
        block_id: 'team_assign_owner_block',
        label: { type: 'plain_text', text: 'Assign to' },
        element: {
          type: 'users_select',
          action_id: 'team_assign_owner_input',
          placeholder: { type: 'plain_text', text: 'Choose teammate...' },
        },
      },
      {
        type: 'input',
        block_id: 'team_assign_prompt_block',
        label: { type: 'plain_text', text: 'Task brief (AI elaborates short briefs)' },
        element: {
          type: 'plain_text_input',
          action_id: 'team_assign_prompt_input',
          multiline: true,
          placeholder: {
            type: 'plain_text',
            text: 'e.g. Finalize sponsor deck and share updated PDF before deadline',
          },
        },
      },
      {
        type: 'input',
        block_id: 'team_assign_company_block',
        label: { type: 'plain_text', text: 'Company' },
        element: {
          type: 'static_select',
          action_id: 'team_assign_company_input',
          initial_option: coOptions[0],
          options: coOptions,
        },
      },
      {
        type: 'input',
        block_id: 'team_assign_priority_block',
        label: { type: 'plain_text', text: 'Priority' },
        element: {
          type: 'static_select',
          action_id: 'team_assign_priority_input',
          initial_option: priOptions.find((p) => p.value === 'normal'),
          options: priOptions,
        },
      },
      {
        type: 'input',
        block_id: 'team_assign_due_block',
        label: { type: 'plain_text', text: 'Due date' },
        element: {
          type: 'datepicker',
          action_id: 'team_assign_due_input',
          initial_date: input.defaultDueDate,
        },
      },
      {
        type: 'input',
        block_id: 'team_assign_time_block',
        optional: true,
        label: { type: 'plain_text', text: 'Due time (24h Asia/Dubai, optional)' },
        element: {
          type: 'plain_text_input',
          action_id: 'team_assign_time_input',
          initial_value: '18:00',
        },
      },
    ],
  };
}

export function buildAskMoModal(): ModalView {
  return {
    type: 'modal',
    callback_id: CALLBACK_IDS.ASK_MO_MODAL,
    title: { type: 'plain_text', text: 'Ask Mo AI Assistant' },
    submit: { type: 'plain_text', text: 'Ask Mo' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: 'Mo answers right on your Pulse Home tab and sends a copy to Messages so you can keep chatting.',
          },
        ],
      },
      {
        type: 'input',
        block_id: 'ask_mo_question_block',
        label: { type: 'plain_text', text: 'Ask Mo anything about tasks, deadlines, or leave' },
        element: {
          type: 'plain_text_input',
          action_id: 'ask_mo_question_input',
          multiline: true,
          placeholder: {
            type: 'plain_text',
            text: 'e.g. What are my most urgent tasks this week? Or who is on leave tomorrow?',
          },
        },
      },
    ],
  };
}

export function buildLeaveRequestModal(input: { todayIso: string }): ModalView {
  const typeOptions = LEAVE_TYPES.map((t) => ({
    text: { type: 'plain_text' as const, text: t },
    value: t,
  }));
  return {
    type: 'modal',
    callback_id: CALLBACK_IDS.LEAVE_MODAL,
    title: { type: 'plain_text', text: 'Request Leave' },
    submit: { type: 'plain_text', text: 'Save Leave' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: 'Pulse automatically pauses Slack task reminders while you are on approved leave.',
          },
        ],
      },
      {
        type: 'input',
        block_id: 'leave_type_block',
        label: { type: 'plain_text', text: 'Leave type' },
        element: {
          type: 'static_select',
          action_id: 'leave_type_input',
          initial_option: typeOptions[0],
          options: typeOptions,
        },
      },
      {
        type: 'input',
        block_id: 'leave_start_block',
        label: { type: 'plain_text', text: 'Start date' },
        element: {
          type: 'datepicker',
          action_id: 'leave_start_input',
          initial_date: input.todayIso,
        },
      },
      {
        type: 'input',
        block_id: 'leave_end_block',
        label: { type: 'plain_text', text: 'End date' },
        element: {
          type: 'datepicker',
          action_id: 'leave_end_input',
          initial_date: input.todayIso,
        },
      },
      {
        type: 'input',
        block_id: 'leave_note_block',
        optional: true,
        label: { type: 'plain_text', text: 'Handover note (optional)' },
        element: {
          type: 'plain_text_input',
          action_id: 'leave_note_input',
          placeholder: { type: 'plain_text', text: 'Urgent items covered by...' },
        },
      },
    ],
  };
}

export function buildAppHomeView(input: {
  userId: string;
  person: PersonRecord | null;
  isManager: boolean;
  ownOpenTasks: TaskRecord[];
  ownDoneMonthTasks: TaskRecord[];
  allOpenTasks: TaskRecord[];
  allDoneMonthTasks: TaskRecord[];
  reviewQueueCount: number;
  people: PersonRecord[];
  upcomingLeaves: LeaveEntryRecord[];
  moReply: { question: string; answer: string } | null;
  todayIso: string;
  hourLocal: number;
  monthLabel: string;
  baseUrl?: string;
}): HomeView {
  const {
    person,
    isManager,
    ownOpenTasks,
    ownDoneMonthTasks,
    allOpenTasks,
    allDoneMonthTasks,
    reviewQueueCount,
    people,
    upcomingLeaves,
    moReply,
    todayIso,
    hourLocal,
    monthLabel,
    baseUrl,
  } = input;

  const firstName =
    (person?.displayName ?? '').trim().split(/\s+/)[0] ||
    'there';
  const greeting =
    hourLocal < 12 ? 'Good morning' : hourLocal < 17 ? 'Good afternoon' : 'Good evening';
  const roleLabel = isManager
    ? 'Manager'
    : 'Member';
  const companiesLabel = person?.companies?.length ? person.companies.join(', ') : 'AH Holdings';

  const blocks: KnownBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:zap: *Project Pulse*\n${greeting}, *${firstName}* · ${formatHumanDate(todayIso)} · _${roleLabel} (${companiesLabel})_`,
      },
    },
  ];

  // Action Bar (modeled on Wander/Looma SS3)
  const actionButtons: Array<
    | {
        type: 'button';
        text: { type: 'plain_text'; text: string };
        style?: 'primary' | 'danger';
        action_id: string;
        value?: string;
      }
    | {
        type: 'button';
        text: { type: 'plain_text'; text: string };
        url: string;
        action_id: string;
      }
  > = [
    {
      type: 'button',
      text: { type: 'plain_text', text: '+ New Self-Task' },
      style: 'primary',
      action_id: ACTION_IDS.HOME_NEW_SELF_TASK,
      value: 'self',
    },
  ];

  if (isManager) {
    actionButtons.push({
      type: 'button',
      text: { type: 'plain_text', text: '+ Assign to Team' },
      action_id: ACTION_IDS.HOME_ASSIGN_TEAM,
      value: 'team',
    });
  }

  actionButtons.push(
    {
      type: 'button',
      text: { type: 'plain_text', text: 'Ask Mo' },
      action_id: ACTION_IDS.HOME_ASK_MO,
      value: 'mo',
    },
    {
      type: 'button',
      text: { type: 'plain_text', text: 'Request Leave' },
      action_id: ACTION_IDS.HOME_REQUEST_LEAVE,
      value: 'leave',
    },
  );

  if (isManager && baseUrl) {
    const cleanUrl = baseUrl.replace(/\/+$/, '');
    actionButtons.push({
      type: 'button',
      text: { type: 'plain_text', text: 'Web Dashboard' },
      url: `${cleanUrl}/app`,
      action_id: 'pulse_home_open_web',
    });
  }

  actionButtons.push({
    type: 'button',
    text: { type: 'plain_text', text: 'Refresh' },
    action_id: ACTION_IDS.HOME_REFRESH,
    value: 'refresh',
  });

  blocks.push({
    type: 'actions',
    elements: actionButtons.slice(0, 5),
  });
  if (actionButtons.length > 5) {
    blocks.push({
      type: 'actions',
      elements: actionButtons.slice(5, 10),
    });
  }

  if (moReply) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:speech_balloon: *Mo replied to "${clip(moReply.question, 80)}":*\n${clip(moReply.answer, 1400)}`,
      },
    });
  }

  // Own Workload Stats (sorted & counted across Not started / In progress / Submitted / Blocked / Done)
  const pendingOwn = ownOpenTasks.filter((t) => t.status === 'Not started');
  const inProgressOwn = ownOpenTasks.filter((t) => t.status === 'In progress');
  const reviewOwn = ownOpenTasks.filter((t) => t.status === 'Submitted');
  const blockedOwn = ownOpenTasks.filter((t) => t.status === 'Blocked');
  const overdueOwn = ownOpenTasks.filter((t) => t.dueDate && t.dueDate < todayIso);
  const totalOwnWorkload = ownOpenTasks.length + ownDoneMonthTasks.length;

  blocks.push({ type: 'divider' });
  blocks.push({
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: `*Your work report · ${monthLabel}*`,
    },
    fields: [
      {
        type: 'mrkdwn',
        text: `:radio_button: *Pending (Not started)*\n${asciiProgressBar(pendingOwn.length, totalOwnWorkload)}\n${pendingOwn.length} open`,
      },
      {
        type: 'mrkdwn',
        text: `:hammer_and_wrench: *In progress*\n${asciiProgressBar(inProgressOwn.length, totalOwnWorkload)}\n${inProgressOwn.length} active · ${reviewOwn.length} in review`,
      },
      {
        type: 'mrkdwn',
        text: `:white_check_mark: *Done (${monthLabel})*\n${asciiProgressBar(ownDoneMonthTasks.length, totalOwnWorkload)}\n${ownDoneMonthTasks.length} completed`,
      },
      {
        type: 'mrkdwn',
        text: `:warning: *Attention*\n${overdueOwn.length} overdue · ${blockedOwn.length} blocked`,
      },
    ],
  });

  // Employee's Open Tasks Sorted by Priority (Urgent -> High -> Normal -> Low, then Due Date)
  const sortedOwnOpen = sortTasksByPriorityAndDue(ownOpenTasks);
  blocks.push({
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: `*Your active tasks by priority* (${sortedOwnOpen.length})`,
    },
  });

  if (sortedOwnOpen.length === 0) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: '_All clear! Use *+ New Self-Task* above anytime to add work for yourself._',
      },
    });
  } else {
    for (const t of sortedOwnOpen.slice(0, 8)) {
      const co = t.company ? `[${t.company}] ` : '';
      const pri = (t.priority ?? 'normal').toUpperCase();
      const overdueTag = t.dueDate && t.dueDate < todayIso ? ' · :warning: *OVERDUE*' : '';
      const dueStr = t.dueDate ? `${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : 'No due date';
      const val = JSON.stringify({ taskId: t.slackItemId, listId: t.slackListId });

      const options: Array<{
        text: { type: 'plain_text'; text: string };
        value: string;
      }> = [
        {
          text: { type: 'plain_text', text: 'Mark done (submit proof)' },
          value: JSON.stringify({ op: 'done', taskId: t.slackItemId, listId: t.slackListId }),
        },
      ];
      if (t.status === 'Not started') {
        options.push({
          text: { type: 'plain_text', text: 'Set In progress' },
          value: JSON.stringify({ op: 'start', taskId: t.slackItemId, listId: t.slackListId }),
        });
      }
      options.push(
        {
          text: { type: 'plain_text', text: 'Flag Blocked' },
          value: JSON.stringify({ op: 'blocked', taskId: t.slackItemId, listId: t.slackListId }),
        },
        {
          text: { type: 'plain_text', text: 'Get AI Work Prompt' },
          value: JSON.stringify({ op: 'prompt', taskId: t.slackItemId, listId: t.slackListId }),
        },
      );
      void val;

      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${priorityEmoji(t.priority)} *${pri}* · ${statusEmoji(t.status)} *${co}${clip(t.title, 95)}*\n_${t.status}_ · Due ${dueStr}${overdueTag}`,
        },
        accessory: {
          type: 'overflow',
          action_id: ACTION_IDS.HOME_TASK_OVERFLOW,
          options,
        },
      });
    }
    if (sortedOwnOpen.length > 8) {
      blocks.push({
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `_Showing top 8 of ${sortedOwnOpen.length} tasks by priority. Ask Mo for the full list._`,
          },
        ],
      });
    }
  }

  // Done recently by user
  if (ownDoneMonthTasks.length > 0) {
    const doneLines = ownDoneMonthTasks
      .slice(0, 4)
      .map((t) => `:white_check_mark: ${t.company ? `[${t.company}] ` : ''}${clip(t.title, 70)}`)
      .join('\n');
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Completed in ${monthLabel}* (${ownDoneMonthTasks.length})\n${doneLines}`,
      },
    });
  }

  // Upcoming approved leaves summary (compact like SS3 "Who's out")
  if (upcomingLeaves.length > 0) {
    const leaveLines = upcomingLeaves
      .slice(0, 4)
      .map((l) => `• *${l.personName}* (${l.leaveType}: ${l.startDate} to ${l.endDate})`)
      .join('\n');
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Who's out / scheduled leave*\n${leaveLines}`,
      },
    });
  }

  // Manager Consolidated Team View (strictly visible ONLY to managers)
  if (isManager) {
    const teamOverdue = allOpenTasks.filter((t) => t.dueDate && t.dueDate < todayIso);
    const teamBlocked = allOpenTasks.filter((t) => t.status === 'Blocked');
    const teamSorted = sortTasksByPriorityAndDue(allOpenTasks);
    const peopleMap = new Map(people.map((p) => [p.slackUserId, p.displayName]));

    blocks.push({ type: 'divider' });
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:bar_chart: *Manager Consolidated Team View*`,
      },
      fields: [
        { type: 'mrkdwn', text: `*Team open:*\n${allOpenTasks.length} tasks` },
        { type: 'mrkdwn', text: `*Team overdue:*\n${teamOverdue.length} late · ${teamBlocked.length} blocked` },
        { type: 'mrkdwn', text: `*Waiting proof review:*\n${reviewQueueCount}` },
        { type: 'mrkdwn', text: `*Team done (${monthLabel}):*\n${allDoneMonthTasks.length} completed` },
      ],
    });

    if (teamSorted.length > 0) {
      const topTeamLines = teamSorted.slice(0, 8).map((t) => {
        const ownerName = t.ownerSlackId ? (peopleMap.get(t.ownerSlackId) ?? `<@${t.ownerSlackId}>`) : 'Unassigned';
        const co = t.company ? `[${t.company}] ` : '';
        const late = t.dueDate && t.dueDate < todayIso ? ' :warning:' : '';
        return `${priorityEmoji(t.priority)} *${(t.priority ?? 'normal').toUpperCase()}* · ${co}*${clip(t.title, 68)}* -> ${ownerName} (_${t.status}_, due ${t.dueDate ?? 'N/A'})${late}`;
      });
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Team priority queue (top ${Math.min(8, teamSorted.length)} of ${teamSorted.length})*\n${topTeamLines.join('\n')}`,
        },
      });
    }

    // Compact per-member consolidated summary (for members who have open or done work)
    const perMemberStats: string[] = [];
    for (const p of people) {
      const open = allOpenTasks.filter((t) => t.ownerSlackId === p.slackUserId);
      const done = allDoneMonthTasks.filter((t) => t.ownerSlackId === p.slackUserId);
      const late = open.filter((t) => t.dueDate && t.dueDate < todayIso);
      if (open.length === 0 && done.length === 0) continue;
      perMemberStats.push(
        `*${p.displayName}*: ${open.length} open${late.length ? ` (${late.length} late)` : ''} · ${done.length} done`,
      );
    }
    if (perMemberStats.length > 0) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Per-member consolidated rollup*\n${perMemberStats.slice(0, 12).join('\n')}`,
        },
      });
    }
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: ':bulb: _Tip: message Pulse in *Messages* like a person ("assign me a task to review deck by Friday 5pm", "what\'s urgent today?", or "set my leave Dec 20-22")._',
      },
    ],
  });

  return {
    type: 'home',
    blocks: blocks.slice(0, 95),
  };
}

export async function publishPulseAppHome(deps: {
  client: WebClient;
  db: SqlExecutor;
  config: AppConfig;
  slackUserId: string;
}): Promise<void> {
  const { client, db, config, slackUserId } = deps;
  try {
    const now = new Date();
    const parts = getLocalParts(now, config.TZ);
    const todayIso = parts.dateIso;
    const [yr, mo] = todayIso.split('-').map(Number);
    const year = yr ?? now.getUTCFullYear();
    const month = mo ?? now.getUTCMonth() + 1;
    const { firstOfMonth, lastOfMonth, ymStr } = monthDateBounds(year, month);
    const monthLabel = `${MONTH_NAMES[month - 1] ?? ymStr} ${year}`;
    const horizonEnd = addWorkdays(todayIso, 14, config.TZ);

    const [person, roster, allTasksWithDone, reviewQueue, upcomingLeaves] = await Promise.all([
      resolvePersonForSession(db, { slackUserId }),
      getActiveRoster(db),
      listTasksFiltered(db, { includeDone: true, limit: 300 }),
      listPendingReviewQueue(db).catch(() => []),
      listLeaveEntries(db, {
        startDate: todayIso,
        endDate: horizonEnd,
        status: 'Approved',
        limit: 12,
      }).catch(() => []),
    ]);

    const isManager =
      !config.DASHBOARD_MANAGER_ONLY ||
      resolveIsDashboardManager({
        email: person?.email,
        person,
        config,
      });

    const openTasks = allTasksWithDone.filter((t) => t.status !== 'Done');
    const doneThisMonth = allTasksWithDone.filter((t) => {
      if (t.status !== 'Done') return false;
      const doneIso = getLocalParts(t.updatedAt, config.TZ).dateIso;
      return doneIso >= firstOfMonth && doneIso <= lastOfMonth;
    });

    const ownOpenTasks = openTasks.filter((t) => t.ownerSlackId === slackUserId);
    const ownDoneMonthTasks = doneThisMonth.filter((t) => t.ownerSlackId === slackUserId);

    const view = buildAppHomeView({
      userId: slackUserId,
      person,
      isManager,
      ownOpenTasks,
      ownDoneMonthTasks,
      allOpenTasks: isManager ? openTasks : [],
      allDoneMonthTasks: isManager ? doneThisMonth : [],
      reviewQueueCount: isManager ? reviewQueue.length : 0,
      people: roster,
      upcomingLeaves,
      moReply: getRecentMoReply(slackUserId),
      todayIso,
      hourLocal: parts.hour,
      monthLabel,
      baseUrl: config.BASE_URL,
    });

    await client.views.publish({
      user_id: slackUserId,
      view,
    });
  } catch (error) {
    await recordAppEvent(db, {
      level: 'warn',
      category: 'slack_app_home',
      message: `Could not publish App Home for ${slackUserId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }).catch(() => undefined);
  }
}
