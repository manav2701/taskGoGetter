import type { App } from '@slack/bolt';
import { runPulseAssistantTurn } from '../../ai/assistant-chat.js';
import type { AiRouter } from '../../ai/router.js';
import type { AppConfig } from '../../config/env.js';
import type { SqlExecutor } from '../../db/pool.js';
import { getPeopleByIds } from '../../db/repositories/people.js';
import { recordAppEvent } from '../../db/repositories/telemetry.js';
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
    threadTs?: string;
    rawText: string;
  }): Promise<void> => {
    const cleaned = input.rawText.replace(/<@[A-Z0-9]+>/g, '').trim();
    if (!cleaned) return;

    const people = await getPeopleByIds(db, [input.userId]);
    const person = people.get(input.userId);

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
      },
      message: cleaned,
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
    if (!event.user || !event.text) return;
    try {
      await handleNaturalMessage({
        userId: event.user,
        channelId: event.channel,
        threadTs: event.thread_ts ?? event.ts,
        rawText: event.text,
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
    };
    if (msg.channel_type !== 'im') return;
    if (msg.bot_id || msg.subtype || !msg.user || !msg.text || !msg.channel) return;

    try {
      await handleNaturalMessage({
        userId: msg.user,
        channelId: msg.channel,
        threadTs: msg.thread_ts,
        rawText: msg.text,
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
