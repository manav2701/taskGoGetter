import type { App } from '@slack/bolt';
import { runPulseAssistantTurn } from '../../ai/assistant-chat.js';
import type { AiRouter } from '../../ai/router.js';
import type { AppConfig } from '../../config/env.js';
import type { SqlExecutor } from '../../db/pool.js';
import { findTaskIdByNudgeThread } from '../../db/repositories/nudges.js';
import { getPeopleByIds } from '../../db/repositories/people.js';
import { getTaskById, listTasksFiltered } from '../../db/repositories/tasks.js';
import { recordAppEvent } from '../../db/repositories/telemetry.js';
import { extractFileExtension, ALLOWED_PROOF_EXTENSIONS, type SlackUploadedFileMeta } from '../../proof/downloader.js';
import type { ProofPipeline } from '../../proof/pipeline.js';
import type { PulseSlackClient } from '../client.js';
import type { SlackListRepo } from '../list-repo.js';

export function registerMessageHandlers(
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

  const handleNaturalMessage = async (input: {
    userId: string;
    channelId: string;
    messageTs?: string;
    threadTs?: string;
    rawText: string;
    files?: SlackUploadedFileMeta[];
  }): Promise<void> => {
    const cleaned = input.rawText.replace(/<@[A-Z0-9]+>/g, '').trim();
    const attachedFiles = (input.files ?? []).filter((f) => Boolean(f.id));
    if (!cleaned && attachedFiles.length === 0) return;

    const supportedFiles = attachedFiles.filter((f) => {
      const ext = extractFileExtension(f.name ?? f.title ?? '', f.filetype);
      return ALLOWED_PROOF_EXTENSIONS.has(ext);
    });

    // If user uploaded proof file(s) directly inside a Pulse reminder thread, auto-verify immediately
    if (attachedFiles.length > 0 && input.threadTs) {
      const threadTaskId = await findTaskIdByNudgeThread(db, input.channelId, input.threadTs);
      if (threadTaskId) {
        const task = await getTaskById(db, threadTaskId);
        if (task) {
          if (supportedFiles.length === 0) {
            await slack.postMessage({
              kind: 'thread',
              channelId: input.channelId,
              threadTs: input.threadTs,
              text: `Supported proof files are pdf, png, jpg, docx, xlsx, md, or txt.`,
              contextLabel: `slack_file_unsupported:${task.slackItemId}`,
            });
            return;
          }
          await proofPipeline.processSubmission({
            taskId: task.slackItemId,
            listId: task.slackListId,
            submittedBy: input.userId,
            files: supportedFiles,
            note: cleaned || null,
            dmChannelId: input.channelId,
            dmMessageTs: input.threadTs ?? input.messageTs,
          });
          return;
        }
      }
    }

    // If user uploaded supported file(s) in a DM without thread context and has 1 open task (and no other prompt)
    if (supportedFiles.length > 0 && !cleaned) {
      const openTasks = await listTasksFiltered(db, { ownerSlackId: input.userId, limit: 10 });
      if (openTasks.length === 1) {
        const onlyTask = openTasks[0]!;
        await proofPipeline.processSubmission({
          taskId: onlyTask.slackItemId,
          listId: onlyTask.slackListId,
          submittedBy: input.userId,
          files: supportedFiles,
          note: null,
          dmChannelId: input.channelId,
          dmMessageTs: input.messageTs,
        });
        return;
      }
      if (openTasks.length > 1) {
        await slack.postMessage({
          kind: 'dm',
          userId: input.userId,
          text: `Got your file${supportedFiles.length === 1 ? '' : 's'}! Reply naming which task this proof is for:\n${openTasks
            .slice(0, 6)
            .map((t, i) => `${i + 1}. *${t.title}*`)
            .join('\n')}`,
          contextLabel: `slack_file_disambiguate:${input.userId}`,
        });
        return;
      }
    }

    const people = await getPeopleByIds(db, [input.userId]);
    const person = people.get(input.userId);
    const fileContextNote =
      supportedFiles.length > 0
        ? `\n\n[User attached ${supportedFiles.length} Slack file(s): ${supportedFiles
            .map((f) => `${f.name ?? f.title ?? f.id} (id=${f.id})`)
            .join(', ')}. Call submit_task_proof if submitting proof.]`
        : '';

    const out = await runPulseAssistantTurn({
      ctx: {
        config,
        db,
        slack,
        listRepo,
        ai,
        proofPipeline,
        actorEmail: person?.email ?? undefined,
        actorName: person?.displayName ?? input.userId,
        actorSlackId: input.userId,
        pendingSlackFiles: supportedFiles,
      },
      message: `${cleaned}${fileContextNote}`.trim(),
      channelLabel: 'slack',
    });

    await slack.postMessage({
      kind: input.threadTs ? 'thread' : 'dm',
      channelId: input.channelId,
      userId: input.userId,
      threadTs: input.threadTs,
      text: out.reply,
      contextLabel: `slack_ai_reply:${input.userId}`,
    });
  };

  app.event('app_mention', async ({ event }) => {
    const ev = event as typeof event & { files?: SlackUploadedFileMeta[] };
    if (!ev.user || (!ev.text && !ev.files?.length)) return;
    try {
      await handleNaturalMessage({
        userId: ev.user,
        channelId: ev.channel,
        messageTs: ev.ts,
        threadTs: ev.thread_ts ?? ev.ts,
        rawText: ev.text ?? '',
        files: ev.files,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'slack_mention',
        message: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined);
    }
  });

  app.message(async ({ message }) => {
    const msg = message as {
      channel?: string;
      channel_type?: string;
      user?: string;
      text?: string;
      subtype?: string;
      bot_id?: string;
      ts?: string;
      thread_ts?: string;
      files?: SlackUploadedFileMeta[];
    };
    if (msg.channel_type !== 'im') return;
    if (msg.bot_id || !msg.user || !msg.channel) return;
    const isAllowedSubtype = !msg.subtype || msg.subtype === 'file_share';
    if (!isAllowedSubtype) return;
    if (!msg.text && !(msg.files && msg.files.length > 0)) return;

    try {
      await handleNaturalMessage({
        userId: msg.user,
        channelId: msg.channel,
        messageTs: msg.ts,
        threadTs: msg.thread_ts,
        rawText: msg.text ?? '',
        files: msg.files,
      });
    } catch (error) {
      await recordAppEvent(db, {
        level: 'error',
        category: 'slack_dm',
        message: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined);
    }
  });
}
