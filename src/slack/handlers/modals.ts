import type { App } from '@slack/bolt';
import type { AppConfig } from '../../config/env.js';
import type { SqlExecutor } from '../../db/pool.js';
import { openBlockedEpisode } from '../../db/repositories/blocked.js';
import { getTaskDraft, markTaskDraftConsumed } from '../../db/repositories/drafts.js';
import { getTaskById, updateTaskLocalFields, upsertTasks } from '../../db/repositories/tasks.js';
import { recordAppEvent } from '../../db/repositories/telemetry.js';
import { addWorkdays, getLocalParts, isValidIsoDate } from '../../engine/dates.js';
import {
  ALLOWED_PROOF_EXTENSIONS,
  extractFileExtension,
  type SlackUploadedFileMeta,
} from '../../proof/downloader.js';
import type { ProofPipeline } from '../../proof/pipeline.js';
import { sendBackSubmittedProof } from '../../proof/review-actions.js';
import { CALLBACK_IDS } from '../blocks.js';
import type { PulseSlackClient } from '../client.js';
import type { SlackListRepo } from '../list-repo.js';

interface TaskModalMetadata {
  taskId: string;
  listId: string;
  dmChannelId: string | null;
  dmMessageTs: string | null;
}

export function registerModalHandlers(
  app: App,
  deps: {
    config: AppConfig;
    db: SqlExecutor;
    slack: PulseSlackClient;
    listRepo: SlackListRepo;
    proofPipeline: ProofPipeline;
  },
): void {
  const { config, db, slack, listRepo, proofPipeline } = deps;

  app.view(CALLBACK_IDS.PROOF_MODAL, async ({ ack, body, view }) => {
    const meta = JSON.parse(view.private_metadata) as TaskModalMetadata;
    const values = view.state.values;

    const urlVal = values.proof_link_block?.proof_link_input?.value?.trim() || '';
    const noteVal = values.proof_note_block?.proof_note_input?.value?.trim() || '';
    // Documents and images are separate fields in the modal so Slack can filter the
    // picker per route, but downstream they are just proof files.
    const filesFrom = (blockId: string, actionId: string): SlackUploadedFileMeta[] =>
      (values[blockId]?.[actionId] as { files?: SlackUploadedFileMeta[] } | undefined)?.files ?? [];

    const rawFiles = [
      ...filesFrom('proof_file_block', 'proof_file_input'),
      ...filesFrom('proof_image_block', 'proof_image_input'),
    ];

    if (!urlVal && rawFiles.length === 0 && !noteVal) {
      await ack({
        response_action: 'errors',
        errors: {
          proof_link_block: 'Please paste a link, attach a file or image, or add a note.',
        },
      });
      return;
    }

    for (const f of rawFiles) {
      const ext = extractFileExtension(f.name ?? f.title ?? '', f.filetype);
      if (!ALLOWED_PROOF_EXTENSIONS.has(ext)) {
        await ack({
          response_action: 'errors',
          errors: {
            proof_file_block: `File "${f.name ?? f.id}" has unsupported type "${ext || 'unknown'}". Allowed: png, jpg, jpeg, pdf, docx, xlsx, md, txt.`,
          },
        });
        return;
      }
    }

    await ack();

    // Process asynchronously after acking within Slack's 3-second window
    void proofPipeline
      .processSubmission({
        taskId: meta.taskId,
        listId: meta.listId,
        submittedBy: body.user.id,
        url: urlVal || null,
        files: rawFiles,
        note: noteVal || null,
        dmChannelId: meta.dmChannelId,
        dmMessageTs: meta.dmMessageTs,
      })
      .catch(async (error) => {
        const msg = error instanceof Error ? error.message : String(error);
        await recordAppEvent(db, {
          level: 'error',
          category: 'proof_submission',
          message: `Proof submission failed for task ${meta.taskId}: ${msg}`,
        });
      });
  });

  app.view(CALLBACK_IDS.BLOCKED_MODAL, async ({ ack, body, view }) => {
    const meta = JSON.parse(view.private_metadata) as TaskModalMetadata;
    const reason =
      view.state.values.blocker_reason_block?.blocker_reason_input?.value?.trim() || '';

    if (!reason) {
      await ack({
        response_action: 'errors',
        errors: {
          blocker_reason_block: 'Please describe what is blocking this task.',
        },
      });
      return;
    }

    await ack();

    try {
      const task = await getTaskById(db, meta.taskId);
      if (!task) return;

      await listRepo.updateTaskCells(meta.listId, meta.taskId, { status: 'Blocked' });
      await updateTaskLocalFields(db, meta.taskId, { status: 'Blocked' });

      // Blocked goes quiet, not silent forever: record the stretch and when to check
      // back, so a blocker that clears itself gets noticed.
      const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
      await openBlockedEpisode(db, {
        taskId: meta.taskId,
        reason,
        blockedBy: body.user.id,
        nextCheckinDate: addWorkdays(todayIso, config.BLOCKED_CHECKIN_WORKDAYS, config.TZ),
      });

      const blockerText = `:octagonal_sign: *Blocked:* *${task.title}*\n*Owner:* <@${body.user.id}>\n*Reason:* ${reason}`;
      if (config.PULSE_CHANNEL_ID) {
        await slack.postMessage({
          kind: 'channel',
          channelId: config.PULSE_CHANNEL_ID,
          text: blockerText,
          contextLabel: `blocked_channel:${task.slackItemId}`,
        });
      } else {
        await slack.postMessage({
          kind: 'dm',
          userId: config.PULSE_MANAGER_ID,
          text: blockerText,
          contextLabel: `blocked_manager:${task.slackItemId}`,
        });
      }

      if (meta.dmChannelId) {
        await slack.postMessage({
          kind: 'thread',
          channelId: meta.dmChannelId,
          threadTs: meta.dmMessageTs ?? undefined,
          text: `Marked *${task.title}* as *Blocked* and notified the team. No reminders for ${config.BLOCKED_CHECKIN_WORKDAYS} working days — then I'll check whether it's cleared.`,
          contextLabel: `blocked_owner:${task.slackItemId}`,
        });
      }
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'blocked_modal',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.view(CALLBACK_IDS.ASSIGN_MODAL, async ({ ack, body, view }) => {
    const { draftId } = JSON.parse(view.private_metadata) as { draftId: string };
    const draft = await getTaskDraft(db, draftId);
    if (!draft) {
      await ack();
      return;
    }

    const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
    const errors: Record<string, string> = {};
    const parsedRows: Array<{
      title: string;
      ownerSlackId: string;
      dueDate: string;
      doneWhen: string;
    }> = [];

    for (let idx = 0; idx < draft.tasks.length; idx += 1) {
      const title =
        view.state.values[`assign_${idx}_title_block`]?.title?.value?.trim() ?? '';
      const ownerSlackId =
        view.state.values[`assign_${idx}_owner_block`]?.owner?.selected_user ?? '';
      const dueDate =
        view.state.values[`assign_${idx}_due_block`]?.due?.selected_date ?? '';
      const doneWhen =
        view.state.values[`assign_${idx}_done_block`]?.done_when?.value?.trim() ?? '';

      if (!title) errors[`assign_${idx}_title_block`] = 'Title is required.';
      if (!ownerSlackId) errors[`assign_${idx}_owner_block`] = 'Select a workspace member.';
      if (!dueDate || !isValidIsoDate(dueDate) || dueDate < todayIso) {
        errors[`assign_${idx}_due_block`] = `Choose a due date on or after ${todayIso}.`;
      }
      if (!doneWhen) errors[`assign_${idx}_done_block`] = 'Done when criteria is required.';

      if (title && ownerSlackId && dueDate && doneWhen) {
        parsedRows.push({ title, ownerSlackId, dueDate, doneWhen });
      }
    }

    if (Object.keys(errors).length > 0) {
      await ack({ response_action: 'errors', errors });
      return;
    }

    await ack();

    const claimed = await markTaskDraftConsumed(db, draftId);
    if (!claimed) return;

    try {
      const createdTitles: string[] = [];
      for (const row of parsedRows) {
        const itemId = await listRepo.createTaskRow(draft.listId, {
          title: row.title,
          ownerSlackId: row.ownerSlackId,
          dueDate: row.dueDate,
          doneWhen: row.doneWhen,
          status: 'Not started',
        });

        await upsertTasks(db, [
          {
            slackListId: draft.listId,
            slackItemId: itemId,
            title: row.title,
            ownerSlackId: row.ownerSlackId,
            dueDate: row.dueDate,
            status: 'Not started',
            doneWhen: row.doneWhen,
            proofLink: null,
            proofFileIds: [],
            createdBy: body.user.id,
          },
        ]);

        createdTitles.push(`• *${row.title}* → <@${row.ownerSlackId}> (due ${row.dueDate})`);
      }

      await slack.postMessage({
        kind: 'dm',
        userId: body.user.id,
        text: `Created ${createdTitles.length} task${createdTitles.length === 1 ? '' : 's'} in the List:\n${createdTitles.join('\n')}`,
        contextLabel: `assign_created:${draftId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'assign_modal',
        message: error instanceof Error ? error.message : String(error),
      });
      await slack.postMessage({
        kind: 'dm',
        userId: body.user.id,
        text: `Failed creating one or more tasks in the Slack List: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

  app.view(CALLBACK_IDS.SEND_BACK_MODAL, async ({ ack, body, view }) => {
    const meta = JSON.parse(view.private_metadata) as {
      proofId: number;
      taskId: string;
      listId: string;
    };
    const note =
      view.state.values.send_back_note_block?.send_back_note_input?.value?.trim() || '';

    if (!note) {
      await ack({
        response_action: 'errors',
        errors: {
          send_back_note_block: 'Please enter a short note explaining what is needed.',
        },
      });
      return;
    }

    await ack();

    try {
      const { taskTitle } = await sendBackSubmittedProof({
        db,
        slack,
        listRepo,
        proofId: meta.proofId,
        reviewerSlackId: body.user.id,
        note,
      });

      await slack.postMessage({
        kind: 'dm',
        userId: body.user.id,
        text: `Sent *${taskTitle}* back to *In progress* with your note.`,
        contextLabel: `send_back_confirm:${meta.taskId}`,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'send_back_modal',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
