import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import { runPulseAssistantTurn } from '../src/ai/assistant-chat.js';
import { AiRouter } from '../src/ai/router.js';
import { upsertPeople } from '../src/db/repositories/people.js';
import { insertProof } from '../src/db/repositories/proofs.js';
import { defaultAiSettings, getAiSettings, saveAiSettings } from '../src/db/repositories/settings.js';
import { upsertTasks } from '../src/db/repositories/tasks.js';
import {
  AiBudgetExceededError,
  assertAiWithinBudget,
  checkAiBudget,
  getAiSpendSummary,
  recordAiUsage,
} from '../src/db/repositories/usage.js';
import { appendVerdict } from '../src/db/repositories/verdicts.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import {
  computePcmPeakAmplitude,
  estimateVoiceSessionUsage,
  VoiceSessionGuard,
} from '../src/voice/live-proxy.js';
import { SESSION_COOKIE_NAME, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: {
    method: string;
    url: string;
    body?: string | Buffer;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const reqStream = new PassThrough() as unknown as IncomingMessage;
  reqStream.method = opts.method;
  reqStream.url = opts.url;
  reqStream.headers = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) {
    if (!reqStream.headers['content-type']) {
      reqStream.headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    reqStream.end(opts.body);
  } else {
    reqStream.end();
  }

  let status = 200;
  const headers: Record<string, string | string[]> = {};
  const chunks: Buffer[] = [];

  const res = {
    setHeader(name: string, val: string | string[]) {
      headers[name.toLowerCase()] = val;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      status = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = v;
        }
      }
      return this;
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: Buffer | string) {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return this;
    },
  } as unknown as ServerResponse;

  await handler(reqStream, res);
  return { status, headers, body: Buffer.concat(chunks).toString('utf8') };
}

describe('AI spend limits and voice agent harnesses', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('enforces daily and monthly spend limits before AiRouter calls upstream LLM APIs', async () => {
    const created = await createTestDb();
    pg = created.pg;
    const db = created.db;
    const config = createTestConfig({
      AI_DAILY_BUDGET_USD: 1.0,
      AI_MONTHLY_BUDGET_USD: 5.0,
    });

    await recordAiUsage(db, {
      kind: 'voice',
      model: config.GEMINI_LIVE_MODEL,
      tokensIn: 1000,
      tokensOut: 500,
      costUsd: 0.65,
      createdBy: 'U_MGR',
    });
    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'ITEM_1',
        title: 'Test budget verdict task',
        ownerSlackId: 'U_MGR',
        status: 'Submitted',
        doneWhen: 'Test proof',
        proofLink: 'https://example.com/proof',
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);
    const proof = await insertProof(db, {
      taskId: 'ITEM_1',
      kind: 'link',
      url: 'https://example.com/proof',
      submittedBy: 'U_MGR',
    });
    await appendVerdict(db, {
      proofId: proof.id,
      taskId: 'ITEM_1',
      tier: 'assisted',
      outcome: 'approved',
      meetsCriteria: 'yes',
      confidence: 0.9,
      aiScore: 92,
      model: config.GEMINI_MODEL_CHEAP,
      summary: 'Good proof',
      reasoning: 'Matches criteria.',
      tokensIn: 400,
      tokensOut: 100,
      estimatedCostUsd: 0.4,
    });

    const summary = await getAiSpendSummary(db, config.TZ);
    expect(summary.todayUsd).toBeCloseTo(1.05, 4);
    expect(summary.monthUsd).toBeCloseTo(1.05, 4);
    expect(summary.byKindMonth.voiceUsd).toBeCloseTo(0.65, 4);
    expect(summary.byKindMonth.verifyUsd).toBeCloseTo(0.4, 4);

    let fetchCalls = 0;
    const router = new AiRouter({
      config,
      db,
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });

    await expect(
      router.run('text', {
        schemaName: 'test_schema',
        schema: z.object({ ok: z.boolean() }),
        prompt: 'hello',
      }),
    ).rejects.toBeInstanceOf(AiBudgetExceededError);
    expect(fetchCalls).toBe(0);

    // Raise daily limit above todayUsd, lower monthly cap below monthUsd -> monthly_limit triggers.
    await saveAiSettings(
      db,
      {
        ...defaultAiSettings(config),
        dailyBudgetUsd: 5.0,
        monthlyBudgetUsd: 1.0,
      },
      'U_MGR',
    );
    router.invalidateSettings();
    const monthlyCheck = await checkAiBudget(db, config);
    expect(monthlyCheck.allowed).toBe(false);
    expect(monthlyCheck.code).toBe('monthly_limit');
    await expect(assertAiWithinBudget(db, config)).rejects.toMatchObject({ code: 'monthly_limit' });
  });

  it('records chat token spend in ai_usage and pauses cleanly when emergency stop is enabled', async () => {
    const created = await createTestDb();
    pg = created.pg;
    const db = created.db;
    const config = createTestConfig({
      DASHBOARD_MANAGER_ONLY: false,
      AI_DAILY_BUDGET_USD: 10.0,
    });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MGR',
        displayName: 'Manav Mehta',
        realName: 'Manav Mehta',
        email: 'manav@fractur.co',
        isManager: true,
        isActive: true,
      },
    ]);

    const fakeAi = createFakeAiRouter({
      respond: () => ({
        data: { mode: 'reply', tool_name: '', tool_args_json: '{}', reply: 'All tasks on track.' },
        tokensIn: 320,
        tokensOut: 45,
        estimatedCostUsd: 0.0025,
      }),
    });

    const listRepo = { listTasks: async () => [] } as unknown as SlackListRepo;
    const slack = new PulseSlackClient(undefined, { dryRun: true });

    const reply = await runPulseAssistantTurn({
      ctx: {
        config,
        db,
        slack,
        listRepo,
        ai: fakeAi.ai,
        actorEmail: 'manav@fractur.co',
        actorName: 'Manav Mehta',
        actorSlackId: 'U_MGR',
      },
      message: 'Status?',
      channelLabel: 'web',
    });

    expect(reply.reply).toBe('All tasks on track.');
    const spendAfterChat = await getAiSpendSummary(db, config.TZ);
    expect(spendAfterChat.byKindMonth.chatUsd).toBeCloseTo(0.0025, 6);

    const handler = createHttpHandler({
      config,
      db,
      slack,
      listRepo,
      ai: new AiRouter({ config, db }),
    });
    const cookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'manav@fractur.co',
      name: 'Manav Mehta',
      slackUserId: 'U_MGR',
    });

    // Save updated limits via POST /app/ai/settings and verify Emergency Pause works.
    const updateRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/ai/settings',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      body: 'provider=gemini&textModel=&visionModel=&audioModel=&pdfEngine=auto&maxOutputTokens=512&dailyBudgetUsd=1.50&monthlyBudgetUsd=15&voiceIdleSeconds=60&voiceMaxMinutes=5',
    });
    expect(updateRes.status).toBe(303);

    const saved = await getAiSettings(db, defaultAiSettings(config));
    expect(saved.dailyBudgetUsd).toBe(1.5);
    expect(saved.monthlyBudgetUsd).toBe(15);
    expect(saved.voiceIdleSeconds).toBe(60);
    expect(saved.voiceMaxMinutes).toBe(5);
    expect(saved.aiPaused).toBe(false);

    // Quick Emergency Pause button preserves the saved guardrail limits while setting aiPaused = true.
    const pauseRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/ai/settings',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      body: 'togglePause=1',
    });
    expect(pauseRes.status).toBe(303);

    const afterPause = await getAiSettings(db, defaultAiSettings(config));
    expect(afterPause.aiPaused).toBe(true);
    expect(afterPause.dailyBudgetUsd).toBe(1.5);

    const chatPausedRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/assistant/chat',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ message: 'hello Mo' }),
    });
    expect(chatPausedRes.status).toBe(200);
    expect(chatPausedRes.body).toContain('paused');

    const aiPage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=ai',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    expect(aiPage.status).toBe(200);
    expect(aiPage.body).toContain('AI Budget &amp; Voice Harnesses');
    expect(aiPage.body).toContain('AI PAUSED');
    expect(aiPage.body).toContain('Resume All AI');
  });

  it('enforces VoiceSessionGuard idle silence, max duration, tool cap, and PCM helpers', () => {
    const t0 = 1_000_000;
    const guard = new VoiceSessionGuard(
      {
        paused: false,
        dailyBudgetUsd: 2.0,
        monthlyBudgetUsd: 25.0,
        voiceIdleSeconds: 90,
        voiceMaxMinutes: 10,
        voiceMaxToolsPerSession: 3,
      },
      { todayUsd: 0.5, monthUsd: 2.0 },
      t0,
    );

    expect(guard.evaluate(t0 + 30_000, 0.01)).toEqual({ action: 'ok' });

    // Warn 15s before 90s idle cutoff
    const warn = guard.evaluate(t0 + 76_000, 0.01);
    expect(warn.action).toBe('warn_idle');

    // Speech resets idle window
    guard.recordActivity(t0 + 77_000);
    expect(guard.evaluate(t0 + 100_000, 0.01)).toEqual({ action: 'ok' });

    // 90s after last activity -> disconnect for idle_timeout
    const idleCut = guard.evaluate(t0 + 77_000 + 90_000, 0.01);
    expect(idleCut).toMatchObject({ action: 'disconnect', reason: 'idle_timeout' });

    // Tool call limit (max 3)
    expect(guard.consumeToolCall().allowed).toBe(true);
    expect(guard.consumeToolCall().allowed).toBe(true);
    expect(guard.consumeToolCall().allowed).toBe(true);
    expect(guard.consumeToolCall().allowed).toBe(false);

    // Max duration cap (10 minutes)
    const activeGuard = new VoiceSessionGuard(
      {
        paused: false,
        dailyBudgetUsd: 2.0,
        monthlyBudgetUsd: 25.0,
        voiceIdleSeconds: 90,
        voiceMaxMinutes: 10,
        voiceMaxToolsPerSession: 20,
      },
      { todayUsd: 0, monthUsd: 0 },
      t0,
    );
    activeGuard.recordActivity(t0 + 595_000);
    expect(activeGuard.evaluate(t0 + 600_000, 0.02)).toMatchObject({
      action: 'disconnect',
      reason: 'max_duration',
    });

    // Mid-session live budget cap
    expect(activeGuard.evaluate(t0 + 10_000, 2.0)).toMatchObject({
      action: 'disconnect',
      reason: 'budget_exceeded',
    });

    // PCM amplitude & usage estimation helpers
    const silence = Buffer.alloc(640);
    expect(computePcmPeakAmplitude(silence)).toBe(0);
    const loud = Buffer.alloc(4);
    loud.writeInt16LE(16384, 0);
    expect(computePcmPeakAmplitude(loud)).toBeCloseTo(0.5, 4);

    const usage = estimateVoiceSessionUsage({
      pcmInBytes: 32_000 * 60, // 60s input audio
      pcmOutBytes: 48_000 * 30, // 30s output audio
      metaPromptTokens: 0,
      metaResponseTokens: 0,
    });
    expect(usage.tokensIn).toBe(1500);
    expect(usage.tokensOut).toBe(750);
    expect(usage.costUsd).toBeGreaterThan(0.01);
  });
});
