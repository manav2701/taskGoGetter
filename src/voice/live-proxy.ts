import crypto from 'node:crypto';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { AiRouter } from '../ai/router.js';
import { buildWorkspaceKnowledgePrompt } from '../ai/workspace-context.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import {
  resolveIsDashboardManager,
  resolvePersonForSession,
} from '../db/repositories/people.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import {
  checkAiBudget,
  recordAiUsage,
  type ResolvedAiGuardrails,
} from '../db/repositories/usage.js';
import { getLocalParts } from '../engine/dates.js';
import type { ProofPipeline } from '../proof/pipeline.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import {
  executePulseTool,
  getGeminiFunctionDeclarations,
  isLikelyDuplicateTaskTitle,
} from '../tools/pulse-tools.js';
import type { PersonRecord, SessionUser } from '../types/domain.js';
import { parseCookies, SESSION_COOKIE_NAME, verifySessionCookie } from '../web/auth.js';

const GEMINI_LIVE_WS_HOST =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

function buildVoiceSystemInstruction(
  user: SessionUser,
  actorPerson: PersonRecord | null,
  todayIso: string,
  tz: string,
  workspaceContext: string,
): string {
  const speakerName = actorPerson?.displayName ?? user.name;
  const speakerRole = actorPerson?.roleTitle ? ` (${actorPerson.roleTitle})` : '';
  const speakerCos =
    actorPerson?.companies?.length
      ? ` covering ${actorPerson.companies.join(', ')}`
      : user.companies?.length
        ? ` covering ${user.companies.join(', ')}`
        : '';

  return [
    `You are Mo, the spoken executive operations & leave voice assistant for Project Pulse (AH Holdings across FCB Academy UAE, Esqyre, and Fractur).`,
    `RECOGNIZED SPEAKER: You are speaking out loud with ${speakerName}${speakerRole}${speakerCos}, signed in with Google email ${user.email}${actorPerson?.slackUserId ? ` (Slack ID ${actorPerson.slackUserId})` : ''}. Address them naturally by first name and use their exact Slack profile & duties below when they say "me", "my tasks", "my duties", or "my leave". Today in ${tz} is ${todayIso}.`,
    `CAPABILITIES (call your tools immediately instead of guessing):`,
    `- Elaborate & confirm tasks (MANDATORY WORKFLOW): When the manager asks to assign/delegate a task:
      1) If key details are thin or missing (who should do it, exact deliverable/quantity, date, or SPECIFIC CLOCK TIME such as "today by 5 PM" / same-day time), ask 1-2 short, natural clarifying questions first before locking the draft.
      2) Once you have enough context, call assign_and_elaborate_tasks ONCE (with explicit owner, company, dueDate YYYY-MM-DD, dueTime HH:MM, and clear request — NEVER set previewOnly=true) so it expands deliverables and saves a real draft with a UUID draftId.
      3) Verify the exact Owner & Date returned by assign_and_elaborate_tasks, present the simple summary (Main Task, Subtasks, Owner, By when Date + Time in ${tz}, Done when), and ask "Do you confirm to delegate this now?".
      4) ONLY once the manager explicitly confirms ("yes", "confirm", "send it"), call confirm_and_delegate_draft passing the exact UUID draftId (NEVER invent "1") to send it live to Slack List and DM the assignee.`,
    `- Query tasks, workload, duties & calendar: call list_tasks, get_calendar_schedule, list_companies_and_contacts, or get_pulse_overview.`,
    `- Update tasks (status, due date, owner, priority, company, subtasks, comments): call update_task.`,
    `- Send Slack reminders right now: call send_task_reminder.`,
    `- Inspect pending reviews & AI scores (out of 100): call list_review_queue or review_proof.`,
    `- Leave Tracker integration (Calendar, List & Monthly PDF): call manage_leave (with person, startDate, untilDate, leaveType [Annual/Sick/Personal/Unpaid/Remote / WFH/Public Holiday], note — which automatically pauses Slack task reminders), list_leaves (check who is on leave in any month & get monthly PDF export path), or update_leave_status (approve, reject, cancel leave, or pass untilDate="off" to resume reminders immediately).`,
    `- Proof policy: work files and PDFs are uploaded directly in Slack (attached on the Slack List task row or sent to @pulse in Slack DM), NEVER uploaded through this voice popup. If the user asks to submit a link or confirm completion via Slack, you can also run submit_task_proof on a link or explain that attaching files in Slack triggers automatic AI 0-100 scoring (informed by task duties & scope) and manager alerts.`,
    `VOICE RULES:`,
    `- Keep every spoken reply concise (1 to 3 short sentences) except when reading back a task summary for confirmation (state Main task, Subtasks, Owner, Date & Time, and ask to confirm). You are heard, not read.`,
    `- NEVER create or send a task live before the manager confirms the elaborated plan.`,
    `- SINGLE TASK DISCIPLINE: When the user asks for one task, call assign_and_elaborate_tasks ONCE and wait for the tool response. NEVER duplicate one task across multiple companies (such as both Esqyre and Fractur) unless the user explicitly asks to create separate company tasks.`,
    `- Never read long tables or raw IDs aloud; summarize the key names, dates, and companies clearly.`,
    `- Understand accented or rapid speech charitably (e.g. "Anjum" = "Anjoom Abdulla"); only ask a clarifying question when the owner or company genuinely cannot be resolved.`,
    `- WAIT PATIENTLY: If the user pauses briefly mid-sentence, wait quietly instead of jumping in with filler like "I'm listening" or "Please finish your sentence".`,
    workspaceContext ? `\n${workspaceContext}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface VoiceProxyDeps {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  proofPipeline?: ProofPipeline;
  allowUnauthenticatedPreview?: boolean;
}

export function computePcmPeakAmplitude(pcm: Buffer): number {
  let maxAbs = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = Math.abs(pcm.readInt16LE(i));
    if (sample > maxAbs) maxAbs = sample;
  }
  return maxAbs / 32768;
}

export function estimateVoiceSessionUsage(input: {
  pcmInBytes: number;
  pcmOutBytes: number;
  metaPromptTokens: number;
  metaResponseTokens: number;
}): { tokensIn: number; tokensOut: number; costUsd: number } {
  // Gemini Live audio runs at ~25 tokens/sec (16kHz mono = 32KB/s in, 24kHz mono = 48KB/s out)
  const estIn = Math.max(input.metaPromptTokens, Math.round((input.pcmInBytes / 32_000) * 25));
  const estOut = Math.max(input.metaResponseTokens, Math.round((input.pcmOutBytes / 48_000) * 25));
  const costUsd = (estIn * 3.0 + estOut * 12.0) / 1_000_000;
  return { tokensIn: estIn, tokensOut: estOut, costUsd };
}

export class VoiceSessionGuard {
  private lastActivityMs: number;
  private idleWarned = false;
  private toolCalls = 0;

  constructor(
    private readonly guardrails: ResolvedAiGuardrails,
    private readonly baselineSpend: { todayUsd: number; monthUsd: number },
    private readonly startedAtMs: number = Date.now(),
  ) {
    this.lastActivityMs = startedAtMs;
  }

  recordActivity(nowMs: number = Date.now()): void {
    this.lastActivityMs = nowMs;
    this.idleWarned = false;
  }

  consumeToolCall(): { allowed: boolean; count: number; limit: number } {
    this.toolCalls += 1;
    const limit = this.guardrails.voiceMaxToolsPerSession;
    return { allowed: this.toolCalls <= limit, count: this.toolCalls, limit };
  }

  evaluate(
    nowMs: number,
    sessionCostUsd: number,
  ):
    | { action: 'ok' }
    | { action: 'warn_idle'; secondsRemaining: number; message: string }
    | {
        action: 'disconnect';
        reason: 'idle_timeout' | 'max_duration' | 'budget_exceeded';
        message: string;
      } {
    if (
      this.guardrails.dailyBudgetUsd > 0 &&
      this.baselineSpend.todayUsd + sessionCostUsd >= this.guardrails.dailyBudgetUsd
    ) {
      return {
        action: 'disconnect',
        reason: 'budget_exceeded',
        message: `Live voice stopped: daily AI limit ($${this.guardrails.dailyBudgetUsd.toFixed(2)}) reached.`,
      };
    }
    if (
      this.guardrails.monthlyBudgetUsd > 0 &&
      this.baselineSpend.monthUsd + sessionCostUsd >= this.guardrails.monthlyBudgetUsd
    ) {
      return {
        action: 'disconnect',
        reason: 'budget_exceeded',
        message: `Live voice stopped: monthly AI limit ($${this.guardrails.monthlyBudgetUsd.toFixed(2)}) reached.`,
      };
    }

    const maxDurationMs = this.guardrails.voiceMaxMinutes * 60_000;
    if (nowMs - this.startedAtMs >= maxDurationMs) {
      return {
        action: 'disconnect',
        reason: 'max_duration',
        message: `Session reached the ${this.guardrails.voiceMaxMinutes}-minute max call limit and auto-closed.`,
      };
    }

    const idleLimitMs = this.guardrails.voiceIdleSeconds * 1000;
    const idleElapsedMs = nowMs - this.lastActivityMs;
    if (idleElapsedMs >= idleLimitMs) {
      return {
        action: 'disconnect',
        reason: 'idle_timeout',
        message: `No speech detected for ${this.guardrails.voiceIdleSeconds}s — Mo auto-disconnected to protect AI budget.`,
      };
    }

    const warnLeadMs = Math.min(15_000, Math.floor(idleLimitMs / 3));
    if (!this.idleWarned && idleElapsedMs >= idleLimitMs - warnLeadMs) {
      this.idleWarned = true;
      const secondsRemaining = Math.max(1, Math.ceil((idleLimitMs - idleElapsedMs) / 1000));
      return {
        action: 'warn_idle',
        secondsRemaining,
        message: `Still there? Mo will auto-disconnect in ${secondsRemaining}s of silence to save AI credits.`,
      };
    }

    return { action: 'ok' };
  }
}

export function attachVoiceWebSocketServer(server: HttpServer, deps: VoiceProxyDeps): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  const activeSocketsByUser = new Map<string, WebSocket>();

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/v1/voice') return;

    const cookies = parseCookies(req);
    let user = verifySessionCookie(cookies[SESSION_COOKIE_NAME], deps.config.DASHBOARD_SECRET);
    if (!user && deps.allowUnauthenticatedPreview) {
      user = {
        email: 'preview@fractur.co',
        name: 'Preview Manager',
        slackUserId: deps.config.PULSE_MANAGER_ID,
        companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
        isManager: true,
      };
    }

    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (browserWs) => {
      void (async () => {
        const actorPerson = deps.allowUnauthenticatedPreview
          ? null
          : await resolvePersonForSession(deps.db, {
              slackUserId: user!.slackUserId,
              email: user!.email,
              name: user!.name,
            });
        const allowed =
          deps.allowUnauthenticatedPreview ||
          !deps.config.DASHBOARD_MANAGER_ONLY ||
          resolveIsDashboardManager({
            email: user!.email,
            person: actorPerson,
            config: deps.config,
          });
        if (!allowed) {
          sendJsonToBrowser(browserWs, {
            type: 'error',
            message: 'Manager role is required to use the dashboard Live Voice Agent.',
          });
          browserWs.close(1008, 'Manager access required');
          return;
        }

        const budget = await checkAiBudget(deps.db, deps.config).catch(() => null);
        if (budget && !budget.allowed) {
          sendJsonToBrowser(browserWs, {
            type: 'error',
            message: budget.reason ?? 'AI budget limit reached.',
          });
          browserWs.close(1008, 'AI budget limit reached');
          return;
        }

        const userKey = (actorPerson?.slackUserId ?? user!.email).toLowerCase();
        const prior = activeSocketsByUser.get(userKey);
        if (prior && prior !== browserWs && prior.readyState === WebSocket.OPEN) {
          sendJsonToBrowser(prior, {
            type: 'timeout',
            message: 'Voice session moved to a newer browser tab.',
          });
          prior.close(1000, 'Replaced by newer voice tab');
        }
        activeSocketsByUser.set(userKey, browserWs);
        browserWs.once('close', () => {
          if (activeSocketsByUser.get(userKey) === browserWs) {
            activeSocketsByUser.delete(userKey);
          }
        });

        handleVoiceSession(browserWs, user!, deps, {
          guardrails: budget?.guardrails,
          baselineSpend: budget
            ? { todayUsd: budget.spend.todayUsd, monthUsd: budget.spend.monthUsd }
            : { todayUsd: 0, monthUsd: 0 },
        });
      })();
    });
  });

  return wss;
}

function sendJsonToBrowser(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function handleVoiceSession(
  browserWs: WebSocket,
  user: SessionUser,
  deps: VoiceProxyDeps,
  options: {
    guardrails?: ResolvedAiGuardrails;
    baselineSpend?: { todayUsd: number; monthUsd: number };
  } = {},
): void {
  const apiKey = deps.config.GEMINI_API_KEY;
  if (!apiKey) {
    sendJsonToBrowser(browserWs, {
      type: 'error',
      message: 'Live voice requires GEMINI_API_KEY. You can still type requests in the box below.',
    });
    browserWs.close(1008, 'GEMINI_API_KEY missing');
    return;
  }

  const guardrails: ResolvedAiGuardrails = options.guardrails ?? {
    paused: false,
    dailyBudgetUsd: deps.config.AI_DAILY_BUDGET_USD,
    monthlyBudgetUsd: deps.config.AI_MONTHLY_BUDGET_USD,
    voiceIdleSeconds: deps.config.VOICE_IDLE_TIMEOUT_SECONDS,
    voiceMaxMinutes: deps.config.VOICE_MAX_SESSION_MINUTES,
    voiceMaxToolsPerSession: deps.config.VOICE_MAX_TOOLS_PER_SESSION,
  };
  const guard = new VoiceSessionGuard(
    guardrails,
    options.baselineSpend ?? { todayUsd: 0, monthUsd: 0 },
  );

  const upstreamUrl = `${GEMINI_LIVE_WS_HOST}?key=${encodeURIComponent(apiKey)}`;
  const geminiWs = new WebSocket(upstreamUrl);
  const sessionId = crypto.randomUUID().slice(0, 8);
  let closed = false;
  let usageRecorded = false;
  let heardBuf = '';
  let saidBuf = '';
  let pcmInBytes = 0;
  let pcmOutBytes = 0;
  let metaPromptTokens = 0;
  let metaResponseTokens = 0;
  let toolQueue: Promise<void> = Promise.resolve();
  let lastAssignRecord: { request: string; atMs: number; summary: string } | null = null;

  const logVoiceEvent = (
    role: 'user' | 'typed' | 'assistant' | 'tool' | 'session',
    text: string,
    extra: Record<string, unknown> = {},
  ): void => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    void recordAppEvent(deps.db, {
      level: 'info',
      category: 'voice_transcript',
      message: `[voice:${sessionId}] ${role}: ${clean.slice(0, 500)}`,
      meta: {
        sessionId,
        actorEmail: user.email,
        actorName: user.name,
        role,
        text: clean.slice(0, 2000),
        ...extra,
      },
    }).catch(() => undefined);
  };

  const flushHeard = (): void => {
    if (heardBuf.trim()) {
      logVoiceEvent('user', heardBuf);
      heardBuf = '';
    }
  };

  const flushSaid = (): void => {
    if (saidBuf.trim()) {
      logVoiceEvent('assistant', saidBuf);
      saidBuf = '';
    }
  };

  const flushVoiceUsage = (): void => {
    if (usageRecorded) return;
    usageRecorded = true;
    const est = estimateVoiceSessionUsage({
      pcmInBytes,
      pcmOutBytes,
      metaPromptTokens,
      metaResponseTokens,
    });
    if (est.tokensIn > 0 || est.tokensOut > 0 || est.costUsd > 0) {
      void recordAiUsage(deps.db, {
        kind: 'voice',
        model: deps.config.GEMINI_LIVE_MODEL,
        tokensIn: est.tokensIn,
        tokensOut: est.tokensOut,
        costUsd: est.costUsd,
        createdBy: actorPerson?.slackUserId ?? user.slackUserId ?? user.email,
      }).catch(() => undefined);
    }
  };

  let guardTimer: NodeJS.Timeout | null = null;

  const closeBoth = (): void => {
    if (closed) return;
    closed = true;
    if (guardTimer) {
      clearInterval(guardTimer);
      guardTimer = null;
    }
    flushHeard();
    flushSaid();
    flushVoiceUsage();
    try {
      if (geminiWs.readyState === WebSocket.OPEN || geminiWs.readyState === WebSocket.CONNECTING) {
        geminiWs.close();
      }
    } catch {
      /* ignore */
    }
    try {
      if (browserWs.readyState === WebSocket.OPEN || browserWs.readyState === WebSocket.CONNECTING) {
        browserWs.close();
      }
    } catch {
      /* ignore */
    }
  };

  guardTimer = setInterval(() => {
    if (closed) return;
    const est = estimateVoiceSessionUsage({
      pcmInBytes,
      pcmOutBytes,
      metaPromptTokens,
      metaResponseTokens,
    });
    const verdict = guard.evaluate(Date.now(), est.costUsd);
    if (verdict.action === 'warn_idle') {
      sendJsonToBrowser(browserWs, { type: 'notice', message: verdict.message });
    } else if (verdict.action === 'disconnect') {
      logVoiceEvent('session', `Auto-closed voice session (${verdict.reason}): ${verdict.message}`);
      sendJsonToBrowser(browserWs, {
        type: 'timeout',
        reason: verdict.reason,
        message: verdict.message,
      });
      closeBoth();
    }
  }, 5000);
  guardTimer.unref();

  let actorPerson: PersonRecord | null = null;

  geminiWs.on('open', () => {
    void (async () => {
      const todayIso = getLocalParts(new Date(), deps.config.TZ).dateIso;
      actorPerson = await resolvePersonForSession(deps.db, {
        slackUserId: user.slackUserId,
        email: user.email,
        name: user.name,
      });
      const workspaceContext = await buildWorkspaceKnowledgePrompt({
        db: deps.db,
        timeZone: deps.config.TZ,
        todayIso,
        actor: {
          slackUserId: actorPerson?.slackUserId ?? user.slackUserId,
          email: user.email,
          name: actorPerson?.displayName ?? user.name,
        },
      }).catch(() => '');

      if (geminiWs.readyState !== WebSocket.OPEN) return;
      const setupPayload = {
        setup: {
          model: `models/${deps.config.GEMINI_LIVE_MODEL}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: deps.config.GEMINI_VOICE },
              },
            },
          },
          contextWindowCompression: { slidingWindow: {} },
          realtimeInputConfig: {
            automaticActivityDetection: {
              disabled: false,
              startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
              endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
              prefixPaddingMs: 300,
              silenceDurationMs: 1200,
            },
          },
          systemInstruction: {
            parts: [
              {
                text: buildVoiceSystemInstruction(
                  user,
                  actorPerson,
                  todayIso,
                  deps.config.TZ,
                  workspaceContext,
                ),
              },
            ],
          },
          tools: [{ functionDeclarations: getGeminiFunctionDeclarations() }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      };
      geminiWs.send(JSON.stringify(setupPayload));
    })();
  });

  geminiWs.on('error', (err) => {
    void recordAppEvent(deps.db, {
      level: 'warn',
      category: 'voice_live',
      message: `Gemini Live socket error: ${err.message}`,
    }).catch(() => undefined);
    sendJsonToBrowser(browserWs, {
      type: 'error',
      message: 'Could not reach the Gemini Live voice service. You can still type commands below.',
    });
    closeBoth();
  });

  geminiWs.on('close', () => {
    closeBoth();
  });

  geminiWs.on('message', (data, isBinary) => {
    const text = isBinary ? Buffer.from(data as Buffer).toString('utf8') : String(data);
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.setupComplete !== undefined) {
      guard.recordActivity();
      sendJsonToBrowser(browserWs, { type: 'ready' });
      return;
    }

    const um = msg.usageMetadata as
      | { promptTokenCount?: number; responseTokenCount?: number; candidatesTokenCount?: number }
      | undefined;
    if (um) {
      if (typeof um.promptTokenCount === 'number') {
        metaPromptTokens = Math.max(metaPromptTokens, um.promptTokenCount);
      }
      const outTok = um.responseTokenCount ?? um.candidatesTokenCount;
      if (typeof outTok === 'number') {
        metaResponseTokens = Math.max(metaResponseTokens, outTok);
      }
    }

    const sc = msg.serverContent as Record<string, unknown> | undefined;
    if (sc) {
      if (sc.interrupted === true) {
        flushSaid();
        sendJsonToBrowser(browserWs, { type: 'interrupted' });
      }
      const inTx = (sc.inputTranscription as { text?: string } | undefined)?.text;
      if (inTx) {
        guard.recordActivity();
        heardBuf += inTx;
        sendJsonToBrowser(browserWs, { type: 'heard', text: inTx });
      }
      const outTx = (sc.outputTranscription as { text?: string } | undefined)?.text;
      if (outTx) {
        guard.recordActivity();
        flushHeard();
        saidBuf += outTx;
        sendJsonToBrowser(browserWs, { type: 'said', text: outTx });
      }
      const parts = (sc.modelTurn as { parts?: Array<Record<string, unknown>> } | undefined)?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          const b64 = (p.inlineData as { data?: string } | undefined)?.data;
          if (b64 && browserWs.readyState === WebSocket.OPEN) {
            guard.recordActivity();
            const pcm = Buffer.from(b64, 'base64');
            pcmOutBytes += pcm.length;
            browserWs.send(pcm, { binary: true });
          }
        }
      }
      if (sc.turnComplete === true) {
        flushHeard();
        flushSaid();
        sendJsonToBrowser(browserWs, { type: 'turn_end' });
      }
    }

    const toolCall = msg.toolCall as
      | { functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> }
      | undefined;
    if (toolCall?.functionCalls && Array.isArray(toolCall.functionCalls)) {
      const calls = toolCall.functionCalls;
      toolQueue = toolQueue.then(async () => {
        flushHeard();
        const responses: Array<{ id?: string; name: string; response: Record<string, unknown> }> = [];
        for (const call of calls) {
          const fnName = call.name ?? '';
          const fnArgs = call.args ?? {};
          guard.recordActivity();
          const toolBudget = guard.consumeToolCall();
          if (!toolBudget.allowed) {
            const capMsg = `Tool call limit (${toolBudget.limit}) reached for this voice session. Stop calling tools and give a brief summary.`;
            logVoiceEvent('tool', capMsg, { fnName, ok: false });
            sendJsonToBrowser(browserWs, {
              type: 'notice',
              message: `Session tool limit (${toolBudget.limit}) reached — ask in a new turn if you need more actions.`,
            });
            responses.push({
              id: call.id,
              name: fnName,
              response: { error: capMsg },
            });
            continue;
          }
          try {
            if (fnName === 'assign_and_elaborate_tasks' && !fnArgs.previewOnly && fnArgs.confirmed === true) {
              const reqText = typeof fnArgs.request === 'string' ? fnArgs.request.trim() : '';
              const nowMs = Date.now();
              if (
                reqText &&
                lastAssignRecord &&
                nowMs - lastAssignRecord.atMs < 30_000 &&
                isLikelyDuplicateTaskTitle(reqText, lastAssignRecord.request)
              ) {
                const dupMsg = `Skipped duplicate task creation within the same voice session (already handled: ${lastAssignRecord.summary}).`;
                logVoiceEvent('tool', `${fnName} deduped: ${dupMsg}`, { fnName, args: fnArgs, ok: true });
                sendJsonToBrowser(browserWs, {
                  type: 'tool',
                  name: fnName,
                  ok: true,
                  args: fnArgs,
                  summary: dupMsg,
                });
                responses.push({
                  id: call.id,
                  name: fnName,
                  response: { result: dupMsg, data: { deduplicated: true } },
                });
                continue;
              }
            }

            const out = await executePulseTool(
              {
                config: deps.config,
                db: deps.db,
                slack: deps.slack,
                listRepo: deps.listRepo,
                ai: deps.ai,
                proofPipeline: deps.proofPipeline,
                actorEmail: user.email,
                actorName: actorPerson?.displayName ?? user.name,
                actorSlackId:
                  actorPerson?.slackUserId ?? user.slackUserId ?? deps.config.PULSE_MANAGER_ID,
                requireConfirmation: true,
              },
              fnName,
              fnArgs,
            );
            if (fnName === 'assign_and_elaborate_tasks' && !fnArgs.previewOnly && fnArgs.confirmed === true) {
              const reqText = typeof fnArgs.request === 'string' ? fnArgs.request.trim() : '';
              if (reqText) {
                lastAssignRecord = { request: reqText, atMs: Date.now(), summary: out.prose };
              }
            }
            logVoiceEvent('tool', `${fnName}: ${out.prose}`, { fnName, args: fnArgs, ok: true });
            sendJsonToBrowser(browserWs, {
              type: 'tool',
              name: fnName,
              ok: true,
              args: fnArgs,
              summary: out.prose,
            });
            responses.push({
              id: call.id,
              name: fnName,
              response: { result: out.prose, data: out.data },
            });
          } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            logVoiceEvent('tool', `${fnName} error: ${errMsg}`, { fnName, args: fnArgs, ok: false });
            sendJsonToBrowser(browserWs, {
              type: 'tool',
              name: fnName,
              ok: false,
              args: fnArgs,
              summary: errMsg,
            });
            responses.push({
              id: call.id,
              name: fnName,
              response: { error: errMsg },
            });
          }
        }
        if (geminiWs.readyState === WebSocket.OPEN) {
          geminiWs.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
        }
      });
    }
  });

  browserWs.on('message', (data, isBinary) => {
    if (geminiWs.readyState !== WebSocket.OPEN) return;

    if (isBinary) {
      const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      pcmInBytes += pcm.length;
      if (computePcmPeakAmplitude(pcm) >= 0.012) {
        guard.recordActivity();
      }
      const frame = {
        realtimeInput: {
          audio: {
            data: pcm.toString('base64'),
            mimeType: 'audio/pcm;rate=16000',
          },
        },
      };
      geminiWs.send(JSON.stringify(frame));
      return;
    }

    try {
      const msg = JSON.parse(String(data)) as { type?: string; text?: string };
      if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
        guard.recordActivity();
        logVoiceEvent('typed', msg.text.trim());
        geminiWs.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: msg.text.trim() }] }],
              turnComplete: true,
            },
          }),
        );
      } else if (msg.type === 'end') {
        geminiWs.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      }
    } catch {
      /* ignore malformed text frames */
    }
  });

  browserWs.on('close', closeBoth);
  browserWs.on('error', closeBoth);
}
