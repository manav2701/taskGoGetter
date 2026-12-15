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
    `You are Pulse, the spoken executive operations & leave voice assistant for AH Holdings across three companies: FCB Academy UAE, Esqyre, and Fractur.`,
    `RECOGNIZED SPEAKER: You are speaking out loud with ${speakerName}${speakerRole}${speakerCos}, signed in with Google email ${user.email}${actorPerson?.slackUserId ? ` (Slack ID ${actorPerson.slackUserId})` : ''}. Address them naturally by first name and use their exact Slack profile & duties below when they say "me", "my tasks", "my duties", or "my leave". Today in ${tz} is ${todayIso}.`,
    `CAPABILITIES (call your tools immediately instead of guessing):`,
    `- Elaborate & confirm tasks (MANDATORY WORKFLOW): When the manager asks to assign/delegate a task:
      1) If key details are thin or missing (who should do it, exact deliverable/quantity, date, or SPECIFIC CLOCK TIME such as "today by 5 PM" / same-day time), ask 1-2 short, natural clarifying questions first before locking the draft.
      2) Once you have enough context, call assign_and_elaborate_tasks — it expands brief requests into concrete deliverables, subtasks, and Done-when criteria, and holds it as a draft (awaitingManagerConfirmation=true) WITHOUT sending yet.
      3) Present the whole elaborated plan simply (Main Task, Subtasks, Owner, By When Date + Time in ${tz}, Done when) and ask "Do you confirm to delegate this now?".
      4) ONLY once the manager explicitly confirms ("yes", "confirm", "send it"), call confirm_and_delegate_draft(draftId) to send it live to Slack List and DM the assignee.`,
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
    `- Understand accented or rapid speech charitably; only ask a clarifying question when the owner or company genuinely cannot be resolved.`,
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

export function attachVoiceWebSocketServer(server: HttpServer, deps: VoiceProxyDeps): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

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
        handleVoiceSession(browserWs, user!, deps);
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

function handleVoiceSession(browserWs: WebSocket, user: SessionUser, deps: VoiceProxyDeps): void {
  const apiKey = deps.config.GEMINI_API_KEY;
  if (!apiKey) {
    sendJsonToBrowser(browserWs, {
      type: 'error',
      message: 'Live voice requires GEMINI_API_KEY. You can still type requests in the box below.',
    });
    browserWs.close(1008, 'GEMINI_API_KEY missing');
    return;
  }

  const upstreamUrl = `${GEMINI_LIVE_WS_HOST}?key=${encodeURIComponent(apiKey)}`;
  const geminiWs = new WebSocket(upstreamUrl);
  const sessionId = crypto.randomUUID().slice(0, 8);
  let closed = false;
  let heardBuf = '';
  let saidBuf = '';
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

  const closeBoth = (): void => {
    if (closed) return;
    closed = true;
    flushHeard();
    flushSaid();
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
      sendJsonToBrowser(browserWs, { type: 'ready' });
      return;
    }

    const sc = msg.serverContent as Record<string, unknown> | undefined;
    if (sc) {
      if (sc.interrupted === true) {
        flushSaid();
        sendJsonToBrowser(browserWs, { type: 'interrupted' });
      }
      const inTx = (sc.inputTranscription as { text?: string } | undefined)?.text;
      if (inTx) {
        heardBuf += inTx;
        sendJsonToBrowser(browserWs, { type: 'heard', text: inTx });
      }
      const outTx = (sc.outputTranscription as { text?: string } | undefined)?.text;
      if (outTx) {
        flushHeard();
        saidBuf += outTx;
        sendJsonToBrowser(browserWs, { type: 'said', text: outTx });
      }
      const parts = (sc.modelTurn as { parts?: Array<Record<string, unknown>> } | undefined)?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          const b64 = (p.inlineData as { data?: string } | undefined)?.data;
          if (b64 && browserWs.readyState === WebSocket.OPEN) {
            const pcm = Buffer.from(b64, 'base64');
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
