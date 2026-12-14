import type { WebClient } from '@slack/web-api';
import type { KnownBlock } from '@slack/types';
import type { SqlExecutor } from '../db/pool.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';

export interface OutboundMessageJob {
  kind: 'dm' | 'channel' | 'thread';
  userId?: string;
  channelId?: string;
  threadTs?: string;
  text: string;
  blocks?: KnownBlock[];
  contextLabel?: string;
}

export interface OutboundSendResult {
  ok: boolean;
  dryRun: boolean;
  channelId: string;
  ts: string | null;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRetryAfterSeconds(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const errObj = error as {
    code?: string;
    data?: { error?: string; retry_after?: number };
    headers?: Record<string, string | string[] | undefined>;
    retryAfter?: number;
  };
  if (typeof errObj.retryAfter === 'number' && errObj.retryAfter > 0) {
    return errObj.retryAfter;
  }
  if (typeof errObj.data?.retry_after === 'number' && errObj.data.retry_after > 0) {
    return errObj.data.retry_after;
  }
  const headerVal = errObj.headers?.['retry-after'];
  if (typeof headerVal === 'string') {
    const parsed = Number(headerVal);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function isRateLimitedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: string; message?: string; data?: { error?: string } };
  return (
    errObj.data?.error === 'rate_limited' ||
    errObj.code === 'slack_webapi_rate_limited_error' ||
    Boolean(errObj.message?.includes('rate_limited'))
  );
}

export class PulseSlackClient {
  private readonly dmChannelCache = new Map<string, string>();

  constructor(
    public readonly web: WebClient,
    private readonly options: {
      dryRun: boolean;
      staggerMs: number;
      db?: SqlExecutor;
      testOnlyUserId?: string;
    },
  ) {}

  async withRateLimitRetry<T>(operationName: string, fn: () => Promise<T>): Promise<T> {
    const maxAttempts = 5;
    let attempt = 0;

    while (true) {
      attempt += 1;
      try {
        return await fn();
      } catch (error) {
        if (attempt >= maxAttempts || !isRateLimitedError(error)) {
          await this.logEvent('error', 'slack_api', `Slack API error in ${operationName}`, {
            operationName,
            attempt,
            error: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
        const retryAfterSec = extractRetryAfterSeconds(error);
        const backoffMs =
          retryAfterSec !== null
            ? retryAfterSec * 1000 + 250
            : Math.min(30_000, 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400));

        await this.logEvent('warn', 'slack_rate_limit', `Rate limited on ${operationName}; backing off ${backoffMs}ms`, {
          operationName,
          attempt,
          backoffMs,
        });
        await sleep(backoffMs);
      }
    }
  }

  async resolveDmChannel(userId: string): Promise<string> {
    const cached = this.dmChannelCache.get(userId);
    if (cached) return cached;

    const res = await this.withRateLimitRetry('conversations.open', () =>
      this.web.conversations.open({ users: userId }),
    );
    const channelId = res.channel?.id;
    if (!channelId) {
      throw new Error(`Unable to open DM conversation for user ${userId}`);
    }
    this.dmChannelCache.set(userId, channelId);
    return channelId;
  }

  async postMessage(job: OutboundMessageJob): Promise<OutboundSendResult> {
    const targetLabel = job.channelId ?? job.userId ?? 'unknown';

    if (this.options.dryRun) {
      const syntheticChannel = job.channelId ?? `DRY_DM_${job.userId ?? 'unknown'}`;
      const syntheticTs = `dry_${Date.now()}`;
      console.info(
        `[DRY_RUN] Would post ${job.kind} to ${targetLabel}${job.contextLabel ? ` (${job.contextLabel})` : ''}: ${job.text}`,
      );
      await this.logEvent('info', 'slack_outbound_dry_run', `DRY_RUN skipped chat.postMessage to ${targetLabel}`, {
        kind: job.kind,
        target: targetLabel,
        text: job.text,
        contextLabel: job.contextLabel,
      });
      return {
        ok: true,
        dryRun: true,
        channelId: syntheticChannel,
        ts: syntheticTs,
      };
    }

    // Self-test rail: allow real Slack sends only to TEST_ONLY_USER_ID so the rest of
    // the workspace stays untouched while verifying live end-to-end delivery.
    const testUser = this.options.testOnlyUserId?.trim();
    if (testUser) {
      const blockedByTestRail =
        job.kind === 'channel' ||
        (job.kind === 'dm' && job.userId !== testUser);
      if (blockedByTestRail) {
        console.info(
          `[TEST_ONLY] Intercepted ${job.kind} to ${targetLabel}${job.contextLabel ? ` (${job.contextLabel})` : ''}: ${job.text}`,
        );
        await this.logEvent(
          'info',
          'slack_outbound_test_rail',
          `TEST_ONLY_USER_ID (${testUser}) skipped outbound ${job.kind} to ${targetLabel}`,
          { kind: job.kind, target: targetLabel, contextLabel: job.contextLabel },
        );
        return {
          ok: true,
          dryRun: true,
          channelId: job.channelId ?? `TEST_DM_${targetLabel}`,
          ts: `test_${Date.now()}`,
        };
      }
    }

    const channelId =
      job.channelId ?? (job.userId ? await this.resolveDmChannel(job.userId) : undefined);
    if (!channelId) {
      throw new Error('OutboundMessageJob must specify either channelId or userId');
    }

    const res = await this.withRateLimitRetry('chat.postMessage', () =>
      this.web.chat.postMessage({
        channel: channelId,
        text: job.text,
        blocks: job.blocks,
        thread_ts: job.threadTs,
        unfurl_links: false,
        unfurl_media: false,
      }),
    );

    const ts = res.ts ?? null;
    await this.logEvent('info', 'slack_outbound', `chat.postMessage to ${channelId} ok=${Boolean(res.ok)}`, {
      kind: job.kind,
      channelId,
      ts,
      ok: res.ok,
      contextLabel: job.contextLabel,
    });

    return {
      ok: Boolean(res.ok),
      dryRun: false,
      channelId,
      ts,
    };
  }

  async postEphemeral(channelId: string, userId: string, text: string, blocks?: KnownBlock[]): Promise<void> {
    if (this.options.dryRun) {
      console.info(`[DRY_RUN] Would post ephemeral to ${userId} in ${channelId}: ${text}`);
      return;
    }
    await this.withRateLimitRetry('chat.postEphemeral', () =>
      this.web.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text,
        blocks,
      }),
    );
  }

  async sendStaggered(jobs: OutboundMessageJob[]): Promise<OutboundSendResult[]> {
    const results: OutboundSendResult[] = [];
    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i]!;
      const result = await this.postMessage(job);
      results.push(result);
      if (!this.options.dryRun && this.options.staggerMs > 0 && i < jobs.length - 1) {
        await sleep(this.options.staggerMs);
      }
    }
    return results;
  }

  private async logEvent(
    level: 'info' | 'warn' | 'error',
    category: string,
    message: string,
    meta: Record<string, unknown>,
  ): Promise<void> {
    if (!this.options.db) return;
    try {
      await recordAppEvent(this.options.db, { level, category, message, meta });
    } catch {
      // Never fail Slack operations if telemetry insert fails
    }
  }
}
