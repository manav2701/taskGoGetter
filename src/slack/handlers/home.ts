import type { App } from '@slack/bolt';
import { runPulseAssistantTurn } from '../../ai/assistant-chat.js';
import { draftTasksFromPrompt } from '../../ai/draft-tasks.js';
import type { AiRouter } from '../../ai/router.js';
import { buildAssigneeAiWorkPrompt } from '../../ai/assignee-prompt.js';
import type { AppConfig } from '../../config/env.js';
import type { SqlExecutor } from '../../db/pool.js';
import { listContacts, normalizeCompanyName } from '../../db/repositories/contacts.js';
import { createLeaveEntry } from '../../db/repositories/leave.js';
import {
  getActiveRoster,
  resolvePersonForSession,
} from '../../db/repositories/people.js';
import { getTaskById, updateTaskLocalFields } from '../../db/repositories/tasks.js';
import { recordAppEvent } from '../../db/repositories/telemetry.js';
import { recordAiUsage } from '../../db/repositories/usage.js';
import {
  addWorkdays,
  getLocalParts,
  isValidIsoDate,
  normalizeDueTime,
} from '../../engine/dates.js';
import { buildSubtasksFromStrings, createAndNotifyTasks } from '../../plan/assign.js';
import type { ProofPipeline } from '../../proof/pipeline.js';
import {
  LEAVE_TYPES,
  TASK_PRIORITIES,
  type LeaveType,
  type TaskPriority,
} from '../../types/domain.js';
import {
  buildAskMoModal,
  buildLeaveRequestModal,
  buildSelfTaskModal,
  buildTeamAssignModal,
  publishPulseAppHome,
  setRecentMoReply,
} from '../app-home.js';
import { ACTION_IDS, buildBlockedModal, buildProofModal, CALLBACK_IDS } from '../blocks.js';
import type { PulseSlackClient } from '../client.js';
import type { SlackListRepo } from '../list-repo.js';

export function registerHomeHandlers(
  app: App,
  deps: {
    config: AppConfig;
    db: SqlExecutor;
    slack: PulseSlackClient;
    listRepo: SlackListRepo;
    ai: AiRouter;
    proofPipeline: ProofPipeline;
  },
): void {
  const { config, db, slack, listRepo, ai, proofPipeline } = deps;

  // Render employee / manager Pulse Home tab whenever opened in Slack
  app.event('app_home_opened', async ({ event, client }) => {
    await publishPulseAppHome({
      client,
      db,
      config,
      slackUserId: event.user,
    });
  });

  app.action(ACTION_IDS.HOME_REFRESH, async ({ ack, body, client }) => {
    await ack();
    await publishPulseAppHome({ client, db, config, slackUserId: body.user.id });
  });

  app.action('pulse_home_open_web', async ({ ack }) => {
    await ack();
  });

  app.action(ACTION_IDS.HOME_NEW_SELF_TASK, async ({ ack, body, client }) => {
    await ack();
    if (body.type !== 'block_actions') return;
    const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
    const defaultDueDate = addWorkdays(todayIso, 2, config.TZ);
    const person = await resolvePersonForSession(db, { slackUserId: body.user.id });

    await client.views.open({
      trigger_id: body.trigger_id,
      view: buildSelfTaskModal({
        todayIso,
        defaultDueDate,
        defaultCompany: person?.companies?.length === 1 ? person.companies[0] : null,
      }),
    });
  });

  app.action(ACTION_IDS.HOME_ASSIGN_TEAM, async ({ ack, body, client }) => {
    await ack();
    if (body.type !== 'block_actions') return;
    const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
    const defaultDueDate = addWorkdays(todayIso, 2, config.TZ);

    await client.views.open({
      trigger_id: body.trigger_id,
      view: buildTeamAssignModal({ defaultDueDate }),
    });
  });

  app.action(ACTION_IDS.HOME_ASK_MO, async ({ ack, body, client }) => {
    await ack();
    if (body.type !== 'block_actions') return;
    await client.views.open({
      trigger_id: body.trigger_id,
      view: buildAskMoModal(),
    });
  });

  app.action(ACTION_IDS.HOME_REQUEST_LEAVE, async ({ ack, body, client }) => {
    await ack();
    if (body.type !== 'block_actions') return;
    const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
    await client.views.open({
      trigger_id: body.trigger_id,
      view: buildLeaveRequestModal({ todayIso }),
    });
  });

  app.action(ACTION_IDS.HOME_TASK_OVERFLOW, async ({ ack, body, action, client }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'overflow' || !action.selected_option?.value) {
      return;
    }

    try {
      const sel = JSON.parse(action.selected_option.value) as {
        op: 'done' | 'start' | 'blocked' | 'prompt';
        taskId: string;
        listId: string;
      };
      const task = await getTaskById(db, sel.taskId);
      if (!task) return;

      if (sel.op === 'done') {
        await client.views.open({
          trigger_id: body.trigger_id,
          view: buildProofModal({ task }),
        });
      } else if (sel.op === 'blocked') {
        await client.views.open({
          trigger_id: body.trigger_id,
          view: buildBlockedModal({ task }),
        });
      } else if (sel.op === 'start') {
        await listRepo.updateTaskCells(task.slackListId, task.slackItemId, { status: 'In progress' });
        await updateTaskLocalFields(db, task.slackItemId, { status: 'In progress' });
        await publishPulseAppHome({ client, db, config, slackUserId: body.user.id });
      } else if (sel.op === 'prompt') {
        const promptText = buildAssigneeAiWorkPrompt(task);
        await slack.postMessage({
          kind: 'dm',
          userId: body.user.id,
          text: `:robot_face: *AI Work Prompt for "${task.title}":*\n\`\`\`\n${promptText}\n\`\`\``,
          contextLabel: `home_ai_prompt:${task.slackItemId}`,
        });
      }
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'home_overflow_action',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  async function createTaskFromSlackModal(opts: {
    actorSlackId: string;
    ownerSlackId: string;
    brief: string;
    companyRaw: string;
    priorityRaw: string;
    dueDate: string;
    dueTimeRaw: string;
    client: typeof slack.web;
  }): Promise<void> {
    const [roster, contacts] = await Promise.all([getActiveRoster(db), listContacts(db)]);
    const actorPerson = roster.find((p) => p.slackUserId === opts.actorSlackId);
    const ownerPerson = roster.find((p) => p.slackUserId === opts.ownerSlackId);
    const defaultCompany =
      opts.companyRaw !== 'auto' ? normalizeCompanyName(opts.companyRaw) : null;
    const priority: TaskPriority = (TASK_PRIORITIES as readonly string[]).includes(opts.priorityRaw)
      ? (opts.priorityRaw as TaskPriority)
      : 'normal';
    const dueTime = normalizeDueTime(opts.dueTimeRaw) ?? '18:00';

    let title = opts.brief.split(/[\r\n]/)[0]!.slice(0, 140);
    let description = opts.brief;
    let subtasks: string[] = [];
    let doneWhen = `Share completion proof link, file, or summary for: ${title}`;
    let resolvedCompany = defaultCompany ?? (ownerPerson?.companies?.length === 1 ? ownerPerson.companies[0]! : null);

    if (ai.configured) {
      try {
        const drafted = await draftTasksFromPrompt({
          ai,
          promptText: `${opts.brief}\n\n[Assigned owner MUST be: ${ownerPerson?.displayName ?? opts.ownerSlackId} | Due date MUST be: ${opts.dueDate} | Due time: ${dueTime} Asia/Dubai${defaultCompany ? ` | Company: ${defaultCompany}` : ''}]`,
          roster,
          contacts,
          defaultCompany,
          defaultPriority: priority,
          actor: {
            slackUserId: opts.actorSlackId,
            displayName: actorPerson?.displayName,
            email: actorPerson?.email,
          },
          timeZone: config.TZ,
        });
        await recordAiUsage(db, {
          kind: 'draft',
          model: (await ai.settings()).textModel || 'auto',
          tokensIn: drafted.tokensIn,
          tokensOut: drafted.tokensOut,
          costUsd: drafted.estimatedCostUsd,
          createdBy: opts.actorSlackId,
        }).catch(() => undefined);

        const p = drafted.proposals[0];
        if (p) {
          title = p.title || title;
          description = p.description || description;
          subtasks = p.subtasks ?? [];
          doneWhen = p.doneWhen || doneWhen;
          resolvedCompany = defaultCompany ?? p.company ?? resolvedCompany;
        }
      } catch (err) {
        await recordAppEvent(db, {
          level: 'warn',
          category: 'home_modal_draft',
          message: err instanceof Error ? err.message : String(err),
        }).catch(() => undefined);
      }
    }

    await createAndNotifyTasks({
      db,
      slack,
      listRepo,
      listId: config.PULSE_LIST_ID,
      rows: [
        {
          title,
          ownerSlackId: opts.ownerSlackId,
          dueDate: opts.dueDate,
          dueTime,
          doneWhen,
          company: resolvedCompany,
          priority,
          description,
          subtasks: buildSubtasksFromStrings(subtasks),
        },
      ],
      actorId: opts.actorSlackId,
      managerId: config.PULSE_MANAGER_ID,
      contextTag: `slack_home:${Date.now()}`,
    });

    await publishPulseAppHome({ client: opts.client, db, config, slackUserId: opts.actorSlackId });
    if (opts.ownerSlackId !== opts.actorSlackId) {
      await publishPulseAppHome({ client: opts.client, db, config, slackUserId: opts.ownerSlackId });
    }
  }

  app.view(CALLBACK_IDS.SELF_TASK_MODAL, async ({ ack, body, view, client }) => {
    const v = view.state.values;
    const brief = v.self_task_prompt_block?.self_task_prompt_input?.value?.trim() ?? '';
    const dueDate = v.self_task_due_block?.self_task_due_input?.selected_date ?? '';
    const todayIso = getLocalParts(new Date(), config.TZ).dateIso;

    if (!brief) {
      await ack({
        response_action: 'errors',
        errors: { self_task_prompt_block: 'Please describe the task.' },
      });
      return;
    }
    if (!isValidIsoDate(dueDate) || dueDate < todayIso) {
      await ack({
        response_action: 'errors',
        errors: { self_task_due_block: `Choose a date on or after ${todayIso}.` },
      });
      return;
    }
    await ack();

    void createTaskFromSlackModal({
      actorSlackId: body.user.id,
      ownerSlackId: body.user.id,
      brief,
      companyRaw: v.self_task_company_block?.self_task_company_input?.selected_option?.value ?? 'auto',
      priorityRaw: v.self_task_priority_block?.self_task_priority_input?.selected_option?.value ?? 'normal',
      dueDate,
      dueTimeRaw: v.self_task_time_block?.self_task_time_input?.value ?? '18:00',
      client,
    });
  });

  app.view(CALLBACK_IDS.TEAM_ASSIGN_MODAL, async ({ ack, body, view, client }) => {
    const v = view.state.values;
    const ownerSlackId = v.team_assign_owner_block?.team_assign_owner_input?.selected_user ?? '';
    const brief = v.team_assign_prompt_block?.team_assign_prompt_input?.value?.trim() ?? '';
    const dueDate = v.team_assign_due_block?.team_assign_due_input?.selected_date ?? '';
    const todayIso = getLocalParts(new Date(), config.TZ).dateIso;

    if (!ownerSlackId) {
      await ack({
        response_action: 'errors',
        errors: { team_assign_owner_block: 'Select who should own this task.' },
      });
      return;
    }
    if (!brief) {
      await ack({
        response_action: 'errors',
        errors: { team_assign_prompt_block: 'Please describe what needs doing.' },
      });
      return;
    }
    if (!isValidIsoDate(dueDate) || dueDate < todayIso) {
      await ack({
        response_action: 'errors',
        errors: { team_assign_due_block: `Choose a date on or after ${todayIso}.` },
      });
      return;
    }
    await ack();

    void createTaskFromSlackModal({
      actorSlackId: body.user.id,
      ownerSlackId,
      brief,
      companyRaw: v.team_assign_company_block?.team_assign_company_input?.selected_option?.value ?? 'auto',
      priorityRaw: v.team_assign_priority_block?.team_assign_priority_input?.selected_option?.value ?? 'normal',
      dueDate,
      dueTimeRaw: v.team_assign_time_block?.team_assign_time_input?.value ?? '18:00',
      client,
    });
  });

  app.view(CALLBACK_IDS.ASK_MO_MODAL, async ({ ack, body, view, client }) => {
    const question =
      view.state.values.ask_mo_question_block?.ask_mo_question_input?.value?.trim() ?? '';
    if (!question) {
      await ack({
        response_action: 'errors',
        errors: { ask_mo_question_block: 'Type a question or request for Mo.' },
      });
      return;
    }
    await ack();

    void (async () => {
      try {
        const person = await resolvePersonForSession(db, { slackUserId: body.user.id });
        const out = await runPulseAssistantTurn({
          ctx: {
            config,
            db,
            slack,
            listRepo,
            ai,
            proofPipeline,
            actorEmail: person?.email ?? undefined,
            actorName: person?.displayName ?? body.user.id,
            actorSlackId: body.user.id,
          },
          message: question,
          channelLabel: 'slack',
        });

        setRecentMoReply(body.user.id, question, out.reply);
        await publishPulseAppHome({ client, db, config, slackUserId: body.user.id });

        await slack.postMessage({
          kind: 'dm',
          userId: body.user.id,
          text: `*You asked:* ${question}\n*Mo:* ${out.reply}`,
          contextLabel: `home_ask_mo:${body.user.id}`,
        });
      } catch (err) {
        await recordAppEvent(db, {
          level: 'error',
          category: 'home_ask_mo',
          message: err instanceof Error ? err.message : String(err),
        }).catch(() => undefined);
      }
    })();
  });

  app.view(CALLBACK_IDS.LEAVE_MODAL, async ({ ack, body, view, client }) => {
    const v = view.state.values;
    const rawType = v.leave_type_block?.leave_type_input?.selected_option?.value ?? 'Annual';
    const leaveType: LeaveType = (LEAVE_TYPES as readonly string[]).includes(rawType)
      ? (rawType as LeaveType)
      : 'Annual';
    const startDate = v.leave_start_block?.leave_start_input?.selected_date ?? '';
    const endDate = v.leave_end_block?.leave_end_input?.selected_date ?? '';
    const note = v.leave_note_block?.leave_note_input?.value?.trim() || null;

    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || endDate < startDate) {
      await ack({
        response_action: 'errors',
        errors: { leave_end_block: 'End date must be on or after start date.' },
      });
      return;
    }
    await ack();

    try {
      const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
      await createLeaveEntry(
        db,
        {
          slackUserId: body.user.id,
          leaveType,
          startDate,
          endDate,
          status: 'Approved',
          note,
          createdBy: body.user.id,
        },
        todayIso,
      );
      await slack.postMessage({
        kind: 'dm',
        userId: body.user.id,
        text: `:palm_tree: Recorded *${leaveType}* leave (${startDate} to ${endDate}). Slack task reminders pause automatically during those dates.`,
        contextLabel: `home_leave:${body.user.id}`,
      });
      await publishPulseAppHome({ client, db, config, slackUserId: body.user.id });
    } catch (err) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'home_leave_modal',
        message: err instanceof Error ? err.message : String(err),
      }).catch(() => undefined);
    }
  });
}
