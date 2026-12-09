import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import zlib from 'node:zlib';
import { draftTasksFromPrompt } from '../ai/draft-tasks.js';
import type { AiRouter } from '../ai/router.js';
import { looksLikeWav, MAX_AUDIO_BYTES, transcribeAudio } from '../ai/transcribe.js';
import { PDF_ENGINES, type PdfEngine } from '../ai/types.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import {
  discardTaskDraft,
  getTaskDraft,
  saveTaskDraft,
  updateTaskDraftTasks,
} from '../db/repositories/drafts.js';
import { getActiveRoster, setPersonOnLeaveUntil } from '../db/repositories/people.js';
import { saveAiSettings } from '../db/repositories/settings.js';
import { getLatestSweepRun, recordAppEvent } from '../db/repositories/telemetry.js';
import { recordAiUsage } from '../db/repositories/usage.js';
import { getLocalParts, isValidIsoDate } from '../engine/dates.js';
import {
  assignDraftTasks,
  MAX_PLAN_ROWS,
  validatePlanRows,
  type PlanRowInput,
} from '../plan/assign.js';
import { approveSubmittedProof, sendBackSubmittedProof } from '../proof/review-actions.js';
import type { SocketHealthState } from '../slack/app.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import type { DraftTaskProposal } from '../types/domain.js';
import { accessCodeMatches, signDashboardToken, verifyDashboardToken } from './auth.js';
import { DASHBOARD_TABS, renderAuditCsv, renderDashboardHtml, type DashboardTab } from './dashboard.js';
import { renderLinkProblemPage, renderLoginPage } from './login.js';
import { RateLimiter } from './rate-limit.js';

const VALID_TABS = new Set<DashboardTab>(DASHBOARD_TABS);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class PayloadTooLargeError extends Error {}

function sendSecurityHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // The microphone is the only powerful feature the dashboard asks for, and only for itself.
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
}

function sendHtml(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  html: string,
  nonce?: string,
): void {
  sendSecurityHeaders(res);
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      `script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}`,
      "style-src 'unsafe-inline'",
      "img-src data:",
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  );

  const accept = String(req.headers?.['accept-encoding'] ?? '');
  if (html.length > 1024 && /\bgzip\b/.test(accept)) {
    const body = zlib.gzipSync(html);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
    return;
  }
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  sendSecurityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function redirect(res: ServerResponse, location: string): void {
  sendSecurityHeaders(res);
  res.writeHead(303, { Location: location });
  res.end();
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError();

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) throw new PayloadTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readFormBody(req: IncomingMessage, maxBytes = 32 * 1024): Promise<URLSearchParams> {
  return new URLSearchParams((await readBody(req, maxBytes)).toString('utf8'));
}

/**
 * Render's proxy appends the real client address to X-Forwarded-For, so the last entry
 * is the one the proxy vouches for; the first can be written by the client itself.
 */
function clientIp(req: IncomingMessage): string {
  const header = req.headers?.['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : (header ?? '');
  const last = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  return last || req.socket?.remoteAddress || 'unknown';
}

function blankProposal(): DraftTaskProposal {
  return {
    title: '',
    ownerHint: '',
    resolvedOwnerId: null,
    ownerMatchNote: null,
    dueDate: null,
    dateNote: null,
    doneWhen: '',
    confidence: 1,
  };
}

export function createHttpHandler(deps: {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  socketHealth?: SocketHealthState;
}) {
  const { config, db } = deps;
  // A wrong access code is the only thing worth guessing at, so it is the tightest limit.
  const loginLimiter = new RateLimiter(8, 15 * 60_000);
  const draftLimiter = new RateLimiter(30, 60 * 60_000);
  const transcribeLimiter = new RateLimiter(20, 10 * 60_000);
  const accessCodeEnabled = Boolean(config.DASHBOARD_ACCESS_CODE);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;

      if (method === 'GET' && pathname === '/healthz') {
        try {
          await db.query('SELECT 1');
          const latestSweep = await getLatestSweepRun(db);
          sendJson(res, 200, {
            status: 'ok',
            dryRun: config.DRY_RUN,
            socketConnected: deps.socketHealth?.connected ?? null,
            lastSweepAt: latestSweep?.startedAt?.toISOString() ?? null,
            lastSweepStatus: latestSweep?.status ?? null,
          });
        } catch (error) {
          sendJson(res, 503, {
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }

      /* ------------------------------------------------ sign in, no Slack needed */
      if (method === 'GET' && (pathname === '/' || pathname === '/login')) {
        sendHtml(req, res, 200, renderLoginPage({ accessCodeEnabled }));
        return;
      }

      if (method === 'POST' && pathname === '/login') {
        if (!config.DASHBOARD_ACCESS_CODE) {
          sendHtml(req, res, 404, renderLoginPage({ accessCodeEnabled: false }));
          return;
        }
        const ip = clientIp(req);
        if (!loginLimiter.take(ip)) {
          sendHtml(req, res, 429, renderLoginPage({ accessCodeEnabled: true, error: 'busy' }));
          return;
        }
        const form = await readFormBody(req, 4 * 1024);
        const code = form.get('code') ?? '';
        if (!accessCodeMatches(code, config.DASHBOARD_ACCESS_CODE)) {
          await recordAppEvent(db, {
            level: 'warn',
            category: 'dashboard_login',
            message: 'A dashboard sign-in was attempted with the wrong access code.',
          }).catch(() => undefined);
          sendHtml(req, res, 401, renderLoginPage({ accessCodeEnabled: true, error: 'wrong' }));
          return;
        }
        loginLimiter.reset(ip);
        const token = signDashboardToken(config.DASHBOARD_SECRET, {
          userId: config.PULSE_MANAGER_ID,
        });
        redirect(res, `/d/${token}?tab=home`);
        return;
      }

      /* ---------------------------------------------------------------- dashboard */
      const dashMatch = pathname.match(/^\/d\/([^/]+)(\/.*)?$/);
      if (dashMatch) {
        const token = decodeURIComponent(dashMatch[1]!);
        const subPath = dashMatch[2] ?? '';
        const auth = verifyDashboardToken(token, config.DASHBOARD_SECRET);

        if (!auth.valid) {
          sendHtml(req, res, 403, renderLinkProblemPage(auth.reason, accessCodeEnabled));
          return;
        }

        const basePath = `/d/${encodeURIComponent(token)}`;
        // Who is acting: the person the link was issued to, else the configured manager.
        const actorId = auth.payload.uid ?? config.PULSE_MANAGER_ID;

        if (method === 'GET' && (subPath === '' || subPath === '/')) {
          const rawTab = url.searchParams.get('tab') ?? 'home';
          const tab: DashboardTab = VALID_TABS.has(rawTab as DashboardTab)
            ? (rawTab as DashboardTab)
            : 'home';
          const nonce = crypto.randomBytes(16).toString('base64');
          const html = await renderDashboardHtml({
            config,
            db,
            token,
            tab,
            query: url.searchParams,
            ai: deps.ai,
            socketHealth: deps.socketHealth,
            nonce,
          });
          sendHtml(req, res, 200, html, nonce);
          return;
        }

        if (method === 'GET' && subPath === '/audit.csv') {
          const csv = await renderAuditCsv(db);
          sendSecurityHeaders(res);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="pulse-verdicts-audit.csv"',
          });
          res.end(csv);
          return;
        }

        if (method === 'POST' && subPath === '/review/approve') {
          const form = await readFormBody(req);
          const proofId = Number(form.get('proofId'));
          if (Number.isInteger(proofId) && proofId > 0) {
            await approveSubmittedProof({
              db,
              slack: deps.slack,
              listRepo: deps.listRepo,
              proofId,
              reviewerSlackId: actorId,
            });
          }
          redirect(res, `${basePath}?tab=review`);
          return;
        }

        if (method === 'POST' && subPath === '/review/send-back') {
          const form = await readFormBody(req);
          const proofId = Number(form.get('proofId'));
          const note = form.get('note') ?? '';
          if (Number.isInteger(proofId) && proofId > 0) {
            await sendBackSubmittedProof({
              db,
              slack: deps.slack,
              listRepo: deps.listRepo,
              proofId,
              reviewerSlackId: actorId,
              note,
            });
          }
          redirect(res, `${basePath}?tab=review`);
          return;
        }

        /* ------------------------------------------------ plan: draft, edit, approve */
        if (method === 'POST' && subPath === '/plan/draft') {
          const form = await readFormBody(req, 16 * 1024);
          const prompt = (form.get('prompt') ?? '').trim().slice(0, 4000);
          if (prompt.length < 3) {
            redirect(res, `${basePath}?tab=home&notice=empty#compose`);
            return;
          }
          if (!draftLimiter.take(token)) {
            redirect(res, `${basePath}?tab=home&notice=busy#compose`);
            return;
          }

          let tasks: DraftTaskProposal[] = [];
          let notice = '';
          if (!deps.ai?.configured) {
            tasks = [blankProposal()];
            notice = 'ai_off';
          } else {
            try {
              const roster = await getActiveRoster(db);
              const drafted = await draftTasksFromPrompt({
                ai: deps.ai,
                promptText: prompt,
                roster,
                timeZone: config.TZ,
              });
              tasks = drafted.proposals;
              await recordAiUsage(db, {
                kind: 'draft',
                model: (await deps.ai.settings()).textModel || 'auto',
                tokensIn: drafted.tokensIn,
                tokensOut: drafted.tokensOut,
                costUsd: drafted.estimatedCostUsd,
                createdBy: actorId,
              }).catch(() => undefined);
            } catch (error) {
              await recordAppEvent(db, {
                level: 'error',
                category: 'plan_draft',
                message: error instanceof Error ? error.message : String(error),
              }).catch(() => undefined);
              tasks = [blankProposal()];
              notice = 'ai_fail';
            }
          }

          const draftId = crypto.randomUUID();
          await saveTaskDraft(db, {
            id: draftId,
            createdBy: actorId,
            listId: config.PULSE_LIST_ID,
            prompt,
            tasks,
          });
          redirect(
            res,
            `${basePath}?tab=home&draft=${draftId}${notice ? `&notice=${notice}` : ''}#compose`,
          );
          return;
        }

        if (method === 'POST' && subPath === '/plan/approve') {
          const form = await readFormBody(req, 160 * 1024);
          const draftId = form.get('draftId') ?? '';
          const draft = UUID_RE.test(draftId) ? await getTaskDraft(db, draftId) : null;
          if (!draft || draft.consumedAt) {
            redirect(res, `${basePath}?tab=home&notice=gone`);
            return;
          }

          const rawCount = Number(form.get('count'));
          const count = Number.isInteger(rawCount)
            ? Math.min(Math.max(rawCount, 0), MAX_PLAN_ROWS)
            : 0;
          const rows: PlanRowInput[] = [];
          for (let i = 0; i < count; i += 1) {
            rows.push({
              title: form.get(`title_${i}`) ?? '',
              ownerSlackId: form.get(`owner_${i}`) ?? '',
              dueDate: form.get(`due_${i}`) ?? '',
              doneWhen: form.get(`done_${i}`) ?? '',
              skipped: form.get(`skip_${i}`) === '1',
            });
          }

          const roster = await getActiveRoster(db);
          const plan = validatePlanRows(rows, {
            todayIso: getLocalParts(new Date(), config.TZ).dateIso,
            activeOwnerIds: new Set(roster.map((p) => p.slackUserId)),
          });

          if (plan.proposals.length === 0) {
            redirect(res, `${basePath}?tab=home&draft=${draftId}&notice=nothing#compose`);
            return;
          }
          if (plan.hasErrors) {
            // Keep what the manager typed, so fixing one field does not lose the rest.
            await updateTaskDraftTasks(db, draftId, plan.proposals);
            redirect(res, `${basePath}?tab=home&draft=${draftId}&notice=fix#compose`);
            return;
          }

          const result = await assignDraftTasks({
            db,
            slack: deps.slack,
            listRepo: deps.listRepo,
            draftId,
            rows: plan.rows,
            actorId,
          });
          if (result.alreadyAssigned) {
            redirect(res, `${basePath}?tab=home&notice=gone`);
          } else if (result.failed.length > 0) {
            redirect(res, `${basePath}?tab=board&notice=partial&n=${result.failed.length}`);
          } else {
            redirect(res, `${basePath}?tab=board&notice=assigned&n=${result.created.length}`);
          }
          return;
        }

        if (method === 'POST' && subPath === '/plan/discard') {
          const form = await readFormBody(req, 160 * 1024);
          const draftId = form.get('draftId') ?? '';
          if (UUID_RE.test(draftId)) await discardTaskDraft(db, draftId);
          redirect(res, `${basePath}?tab=home&notice=discarded`);
          return;
        }

        if (method === 'POST' && subPath === '/plan/transcribe') {
          if (!transcribeLimiter.take(token)) {
            sendJson(res, 429, { error: 'Too many recordings in a short time. Wait a few minutes.' });
            return;
          }
          if (!deps.ai?.configured) {
            sendJson(res, 503, {
              error: 'No AI key is set up, so recordings cannot be typed out. You can type instead.',
            });
            return;
          }

          let bytes: Buffer;
          try {
            bytes = await readBody(req, MAX_AUDIO_BYTES);
          } catch (error) {
            if (error instanceof PayloadTooLargeError) {
              sendJson(res, 413, { error: 'That recording is too long. Keep it under three minutes.' });
              return;
            }
            throw error;
          }
          if (!looksLikeWav(bytes)) {
            sendJson(res, 400, { error: 'That did not look like a recording.' });
            return;
          }

          try {
            const result = await transcribeAudio({ ai: deps.ai, bytes });
            await recordAiUsage(db, {
              kind: 'transcribe',
              model: result.model,
              tokensIn: result.tokensIn,
              tokensOut: result.tokensOut,
              costUsd: result.estimatedCostUsd,
              createdBy: actorId,
            }).catch(() => undefined);
            sendJson(res, 200, { text: result.text });
          } catch (error) {
            await recordAppEvent(db, {
              level: 'error',
              category: 'plan_transcribe',
              message: error instanceof Error ? error.message : String(error),
            }).catch(() => undefined);
            sendJson(res, 502, {
              error:
                'The AI could not type that out just now. Try again, or type your request instead.',
            });
          }
          return;
        }

        if (method === 'POST' && subPath === '/ai/settings') {
          const form = await readFormBody(req);
          const provider = form.get('provider') === 'openrouter' ? 'openrouter' : 'gemini';
          const rawEngine = form.get('pdfEngine') ?? 'auto';
          const pdfEngine: PdfEngine = (PDF_ENGINES as string[]).includes(rawEngine)
            ? (rawEngine as PdfEngine)
            : 'auto';
          const parsedTokens = Number(form.get('maxOutputTokens'));
          const maxOutputTokens =
            Number.isInteger(parsedTokens) && parsedTokens >= 50 && parsedTokens <= 4000
              ? parsedTokens
              : config.GEMINI_MAX_OUTPUT_TOKENS;

          await saveAiSettings(
            db,
            {
              provider,
              // Empty string is meaningful: it means "auto-pick the cheapest capable model".
              textModel: (form.get('textModel') ?? '').trim(),
              visionModel: (form.get('visionModel') ?? '').trim(),
              audioModel: (form.get('audioModel') ?? '').trim(),
              maxOutputTokens,
              pdfEngine,
            },
            actorId,
          );
          deps.ai?.invalidateSettings();
          redirect(res, `${basePath}?tab=ai`);
          return;
        }

        if (method === 'POST' && subPath === '/people/leave') {
          const form = await readFormBody(req);
          const userId = form.get('userId')?.trim() ?? '';
          const clear = form.get('clear') === '1';
          const untilDate = form.get('untilDate')?.trim() ?? '';

          if (userId) {
            if (clear || !untilDate) {
              await setPersonOnLeaveUntil(db, userId, null);
            } else if (isValidIsoDate(untilDate)) {
              await setPersonOnLeaveUntil(db, userId, untilDate);
            }
          }
          redirect(res, `${basePath}?tab=people`);
          return;
        }
      }

      sendSecurityHeaders(res);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        sendSecurityHeaders(res);
        res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('That was too large.');
        return;
      }
      console.error('[http] request error:', error);
      sendSecurityHeaders(res);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal server error');
    }
  };
}

export function startHttpServer(deps: {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  socketHealth?: SocketHealthState;
}): Promise<http.Server> {
  const server = http.createServer(createHttpHandler(deps));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(deps.config.PORT, '0.0.0.0', () => {
      console.info(`[http] listening on 0.0.0.0:${deps.config.PORT}`);
      resolve(server);
    });
  });
}
