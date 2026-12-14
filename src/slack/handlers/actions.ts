import type { App } from '@slack/bolt';
import { buildAssigneeAiWorkPrompt } from '../../ai/assignee-prompt.js';
import type { AppConfig } from '../../config/env.js';
import type { SqlExecutor } from '../../db/pool.js';
import { clearBlockedEpisode, deferBlockedCheckin } from '../../db/repositories/blocked.js';
import { recordSnooze } from '../../db/repositories/nudges.js';
import { getTaskById, updateTaskLocalFields } from '../../db/repositories/tasks.js';
import { recordAppEvent } from '../../db/repositories/telemetry.js';
import { addWorkdays, getLocalParts, localDateTimeToUtc } from '../../engine/dates.js';
import { approveSubmittedProof } from '../../proof/review-actions.js';
import {
  ACTION_IDS,
  buildBlockedModal,
  buildProofModal,
  buildSendBackModal,
} from '../blocks.js';
import type { PulseSlackClient } from '../client.js';
import type { SlackListRepo } from '../list-repo.js';

interface TaskActionPayload {
  taskId: string;
  listId: string;
}

interface ReviewActionPayload {
  proofId: number;
  taskId: string;
  listId: string;
}

export function registerActionHandlers(
  app: App,
  deps: {
    config: AppConfig;
    db: SqlExecutor;
    slack: PulseSlackClient;
    listRepo: SlackListRepo;
  },
): void {
  const { config, db, slack, listRepo } = deps;

  app.action(ACTION_IDS.MARK_DONE, async ({ ack, body, action, client }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) {
        await slack.postMessage({
          kind: 'dm',
          userId: body.user.id,
          text: 'Sorry, that task could not be found in Pulse anymore.',
        });
        return;
      }

      await client.views.open({
        trigger_id: body.trigger_id,
        view: buildProofModal({
          task,
          dmChannelId: body.channel?.id,
          dmMessageTs: body.message?.ts,
        }),
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_mark_done',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.action(ACTION_IDS.SNOOZE_1D, async ({ ack, body, action }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      const now = new Date();
      const todayIso = getLocalParts(now, config.TZ).dateIso;
      const anchorDate = task.dueDate && task.dueDate > todayIso ? task.dueDate : todayIso;
      const newDueDate = addWorkdays(anchorDate, 1, config.TZ);
      const snoozedUntil = localDateTimeToUtc(newDueDate, 9, 0, config.TZ);

      await listRepo.updateTaskCells(task.slackListId, task.slackItemId, {
        dueDate: newDueDate,
      });
      await updateTaskLocalFields(db, task.slackItemId, { dueDate: newDueDate });
      await recordSnooze(db, {
        taskId: task.slackItemId,
        newDueDateSnapshot: newDueDate,
        snoozedUntil,
        channelId: body.channel?.id ?? null,
        slackTs: body.message?.ts ?? null,
      });

      await slack.postMessage({
        kind: 'thread',
        channelId: body.channel?.id,
        userId: body.channel?.id ? undefined : body.user.id,
        threadTs: body.message?.ts,
        text: `Snoozed *${task.title}* — new due date is *${newDueDate}*.`,
        contextLabel: `snooze:${task.slackItemId}`,
      });
      await slack.postMessage({
        kind: 'dm',
        userId: config.PULSE_MANAGER_ID,
        text: `:zzz: *Snoozed:* <@${body.user.id}> pushed *${task.title}* by 1 workday (new due: *${newDueDate}*).`,
        contextLabel: `snooze_manager:${task.slackItemId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_snooze',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // "Still blocked" — the owner confirms nothing has changed. Push the next check-in
  // out another window rather than asking again tomorrow.
  app.action(ACTION_IDS.STILL_BLOCKED, async ({ ack, body, action }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
      const nextDate = addWorkdays(todayIso, config.BLOCKED_CHECKIN_WORKDAYS, config.TZ);
      await deferBlockedCheckin(db, { taskId: task.slackItemId, nextCheckinDate: nextDate });

      await slack.postMessage({
        kind: 'thread',
        channelId: body.channel?.id,
        userId: body.channel?.id ? undefined : body.user.id,
        threadTs: body.message?.ts,
        text: `Understood — still blocked. I'll leave *${task.title}* alone until *${nextDate}*.`,
        contextLabel: `still_blocked:${task.slackItemId}`,
      });
      await slack.postMessage({
        kind: 'dm',
        userId: config.PULSE_MANAGER_ID,
        text: `:hourglass: *Still blocked:* <@${body.user.id}> confirmed *${task.title}* is still blocked (next check-in *${nextDate}*).`,
        contextLabel: `still_blocked_manager:${task.slackItemId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_still_blocked',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // "Get AI Work Prompt" — replies in thread with a task-specific prompt that instructs
  // the owner's AI (ChatGPT/Claude/Gemini) to produce a downloadable file + work transcript.
  app.action(ACTION_IDS.COPY_AI_PROMPT, async ({ ack, body, action }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      const promptText = buildAssigneeAiWorkPrompt(task);
      await slack.postMessage({
        kind: 'thread',
        channelId: body.channel?.id,
        userId: body.channel?.id ? undefined : body.user.id,
        threadTs: body.message?.ts,
        text:
          `:robot_face: *Copy this prompt into ChatGPT / Claude / Gemini* for *${task.title}*:\n` +
          `\`\`\`\n${promptText}\n\`\`\`\n` +
          `Once your AI generates the downloadable deliverable file and work transcript, attach them directly to this task in Slack for 0–100 AI scoring.`,
        contextLabel: `ai_prompt:${task.slackItemId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_copy_ai_prompt',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // "Unblocked now" — end the stretch and put the task back on the normal ladder.
  app.action(ACTION_IDS.UNBLOCKED, async ({ ack, body, action }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      await clearBlockedEpisode(db, { taskId: task.slackItemId, clearedBy: body.user.id });
      await listRepo.updateTaskCells(task.slackListId, task.slackItemId, {
        status: 'In progress',
      });
      await updateTaskLocalFields(db, task.slackItemId, { status: 'In progress' });

      const dueNote = task.dueDate
        ? ` Due date is still *${task.dueDate}* — snooze it from the next reminder if it needs to move.`
        : '';

      await slack.postMessage({
        kind: 'thread',
        channelId: body.channel?.id,
        userId: body.channel?.id ? undefined : body.user.id,
        threadTs: body.message?.ts,
        text: `Good news — *${task.title}* is back to *In progress*.${dueNote}`,
        contextLabel: `unblocked:${task.slackItemId}`,
      });
      await slack.postMessage({
        kind: 'dm',
        userId: config.PULSE_MANAGER_ID,
        text: `:arrow_forward: *Unblocked:* <@${body.user.id}> moved *${task.title}* back to *In progress*.`,
        contextLabel: `unblocked_manager:${task.slackItemId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_unblocked',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.action(ACTION_IDS.BLOCKED, async ({ ack, body, action, client }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      await client.views.open({
        trigger_id: body.trigger_id,
        view: buildBlockedModal({
          task,
          dmChannelId: body.channel?.id,
          dmMessageTs: body.message?.ts,
        }),
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_blocked',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.action(ACTION_IDS.NOT_MINE, async ({ ack, body, action }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as TaskActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      await listRepo.updateTaskCells(task.slackListId, task.slackItemId, {
        ownerSlackId: null,
      });
      await updateTaskLocalFields(db, task.slackItemId, { ownerSlackId: null });

      await slack.postMessage({
        kind: 'dm',
        userId: config.PULSE_MANAGER_ID,
        text: `:raising_hand: <@${body.user.id}> marked *${task.title}* (due ${task.dueDate ?? 'N/A'}) as *Not mine*. The owner field has been cleared in the List — please reassign.`,
        contextLabel: `not_mine_manager:${task.slackItemId}`,
      });

      await slack.postMessage({
        kind: 'thread',
        channelId: body.channel?.id,
        userId: body.channel?.id ? undefined : body.user.id,
        threadTs: body.message?.ts,
        text: `Cleared you as owner on *${task.title}* and flagged <@${config.PULSE_MANAGER_ID}>.`,
        contextLabel: `not_mine_owner:${task.slackItemId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_not_mine',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.action(ACTION_IDS.REVIEW_APPROVE, async ({ ack, body, action }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as ReviewActionPayload;
      const { taskTitle } = await approveSubmittedProof({
        db,
        slack,
        listRepo,
        proofId: payload.proofId,
        reviewerSlackId: body.user.id,
      });

      await slack.postMessage({
        kind: 'thread',
        channelId: body.channel?.id,
        userId: body.channel?.id ? undefined : body.user.id,
        threadTs: body.message?.ts,
        text: `:white_check_mark: Approved *${taskTitle}* and updated List status to *Done*.`,
        contextLabel: `review_approved:${payload.taskId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_review_approve',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.action(ACTION_IDS.REVIEW_SEND_BACK, async ({ ack, body, action, client }) => {
    await ack();
    if (body.type !== 'block_actions' || action.type !== 'button' || !action.value) return;

    try {
      const payload = JSON.parse(action.value) as ReviewActionPayload;
      const task = await getTaskById(db, payload.taskId);
      if (!task) return;

      await client.views.open({
        trigger_id: body.trigger_id,
        view: buildSendBackModal({
          proofId: payload.proofId,
          task,
        }),
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'action_review_send_back',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
