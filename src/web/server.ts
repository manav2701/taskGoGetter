import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import zlib from 'node:zlib';
import { runPulseAssistantTurn } from '../ai/assistant-chat.js';
import { draftTasksFromPrompt } from '../ai/draft-tasks.js';
import type { AiRouter } from '../ai/router.js';
import { looksLikeWav, MAX_AUDIO_BYTES, transcribeAudio } from '../ai/transcribe.js';
import { PDF_ENGINES, type PdfEngine } from '../ai/types.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import {
  bulkImportContacts,
  deleteContact,
  listContacts,
  normalizeCompanyName,
  upsertContact,
} from '../db/repositories/contacts.js';
import {
  discardTaskDraft,
  getTaskDraft,
  saveTaskDraft,
  updateTaskDraftTasks,
} from '../db/repositories/drafts.js';
import {
  createMcpToken,
  createOAuthCode,
  revokeMcpToken,
} from '../db/repositories/oauth.js';
import {
  findPersonByEmail,
  getActiveRoster,
  resolveIsDashboardManager,
  resolvePersonForSession,
  setPersonOnLeaveUntil,
  setPersonProfile,
} from '../db/repositories/people.js';
import {
  createRecurringRule,
  deleteRecurringRule,
  setRecurringRuleActive,
} from '../db/repositories/recurring.js';
import {
  cancelActiveLeavesForPerson,
  createLeaveEntry,
  deleteLeaveEntry,
  listLeaveEntries,
  updateLeaveStatus,
} from '../db/repositories/leave.js';
import { listProofsForTask } from '../db/repositories/proofs.js';
import { defaultAiSettings, getAiSettings, saveAiSettings } from '../db/repositories/settings.js';
import {
  addTaskComment,
  deleteTaskCompletely,
  getTaskById,
  updateTaskLocalFields,
} from '../db/repositories/tasks.js';
import { deleteTeam, saveTeam, setDashboardManagersBulk } from '../db/repositories/teams.js';
import { getLatestSweepRun, recordAppEvent } from '../db/repositories/telemetry.js';
import { AiBudgetExceededError, recordAiUsage } from '../db/repositories/usage.js';
import {
  getLocalParts,
  isValidIsoDate,
  monthDateBounds,
  normalizeDueTime,
  parseYearMonth,
} from '../engine/dates.js';
import type { TaskSweeper } from '../engine/sweeper.js';
import { handleMcpOAuthRoutes } from '../mcp/oauth.js';
import { handleMcpHttp } from '../mcp/server.js';
import {
  assignDraftTasks,
  buildSubtasksFromStrings,
  createAndNotifyTasks,
  MAX_PLAN_ROWS,
  notifyReassignedTaskOwner,
  validatePlanRows,
  type PlanRowInput,
} from '../plan/assign.js';
import { extractFileExtension, fetchSlackFileForPreview } from '../proof/downloader.js';
import type { ProofPipeline, WebUploadedProofFile } from '../proof/pipeline.js';
import { approveSubmittedProof, sendBackSubmittedProof } from '../proof/review-actions.js';
import type { SocketHealthState } from '../slack/app.js';
import { buildNudgeDmBlocks } from '../slack/blocks.js';
import type { PulseSlackClient } from '../slack/client.js';
import { syncWorkspaceRoster } from '../slack/roster.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import {
  COMPANIES,
  LEAVE_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type DashboardRole,
  type DraftTaskProposal,
  type LeaveStatus,
  type RecurringCadence,
  type SessionUser,
  type TaskPriority,
  type TaskStatus,
} from '../types/domain.js';
import { attachVoiceWebSocketServer } from '../voice/live-proxy.js';
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleCode,
  getPublicBaseUrl,
  isEmailAllowed,
  isSecureRequest,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  serializeCookie,
  SESSION_COOKIE_NAME,
  sha256Base64Url,
  signOAuthStateCookie,
  signSessionCookie,
  verifyDashboardToken,
  verifyOAuthStateCookie,
  verifySessionCookie,
} from './auth.js';
import {
  DASHBOARD_TABS,
  renderAuditChangesCsv,
  renderAuditCsv,
  renderDashboardHtml,
  type DashboardTab,
} from './dashboard.js';
import {
  renderLinkProblemPage,
  renderLoginPage,
  renderManagerAccessDeniedPage,
} from './login.js';
import { buildMonthlyLeavePdfBuffer } from './leave-pdf.js';
import { renderTaskDetailHtml } from './pages-work.js';
import { RateLimiter } from './rate-limit.js';
import { FAVICON_SVG, WORKLET_JS } from './theme.js';

const VALID_TABS = new Set<DashboardTab>(DASHBOARD_TABS);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class PayloadTooLargeError extends Error {}

function sendSecurityHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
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
      `script-src 'self' ${nonce ? `'nonce-${nonce}'` : "'none'"}`,
      "style-src 'unsafe-inline' https://api.fontshare.com",
      "font-src https://cdn.fontshare.com https://api.fontshare.com",
      "img-src 'self' data: https:",
      "frame-src 'self'",
      "media-src 'self'",
      "object-src 'self'",
      "connect-src 'self' ws: wss:",
      "worker-src 'self'",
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

function safeBackPath(raw: string | null | undefined, fallback: string): string {
  const s = (raw ?? '').trim();
  if (s.startsWith('/app') || s.startsWith('/d/')) {
    if (!s.startsWith('//')) return s;
  }
  return fallback;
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

async function readFormBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<URLSearchParams> {
  return new URLSearchParams((await readBody(req, maxBytes)).toString('utf8'));
}

async function parseMultipartForm(
  req: IncomingMessage,
  maxBytes = 25 * 1024 * 1024,
): Promise<FormData> {
  const raw = await readBody(req, maxBytes);
  const contentType = String(req.headers?.['content-type'] ?? 'application/octet-stream');
  const webReq = new Request('http://localhost/upload', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: new Uint8Array(raw),
  });
  return webReq.formData();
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
    company: null,
    priority: 'normal',
    description: '',
    subtasks: [],
    wasElaborated: false,
    confidence: 1,
  };
}

export interface HttpHandlerDeps {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  sweeper?: TaskSweeper;
  proofPipeline?: ProofPipeline;
  socketHealth?: SocketHealthState;
  fetchImpl?: typeof fetch;
  allowPreviewAutoLogin?: boolean;
}

export function createHttpHandler(deps: HttpHandlerDeps) {
  const { config, db } = deps;
  const authLimiter = new RateLimiter(15, 15 * 60_000);
  const draftLimiter = new RateLimiter(30, 60 * 60_000);
  const transcribeLimiter = new RateLimiter(20, 10 * 60_000);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;
      const baseUrl = getPublicBaseUrl(req, config);
      const secure = isSecureRequest(req, config);

      /* ------------------------------------------------ lightweight ping & healthz */
      if ((method === 'GET' || method === 'HEAD') && pathname === '/ping') {
        sendSecurityHeaders(res);
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(method === 'HEAD' ? undefined : 'ok');
        return;
      }

      if ((method === 'GET' || method === 'HEAD') && pathname === '/healthz') {
        try {
          const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Database health check timeout')), 2500),
          );
          await Promise.race([db.query('SELECT 1'), timeoutPromise]);
          const latestSweep = await getLatestSweepRun(db);
          sendSecurityHeaders(res);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          if (method === 'HEAD') {
            res.end();
          } else {
            res.end(
              JSON.stringify({
                status: 'ok',
                dryRun: config.DRY_RUN,
                testOnlyUser: config.TEST_ONLY_USER_ID ?? null,
                socketConnected: deps.socketHealth?.connected ?? null,
                lastSweepAt: latestSweep?.startedAt?.toISOString() ?? null,
                lastSweepStatus: latestSweep?.status ?? null,
              }),
            );
          }
        } catch (error) {
          sendSecurityHeaders(res);
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            method === 'HEAD'
              ? undefined
              : JSON.stringify({
                  status: 'error',
                  error: error instanceof Error ? error.message : String(error),
                }),
          );
        }
        return;
      }

      /* ------------------------------------------------ static assets */
      if (
        (method === 'GET' || method === 'HEAD') &&
        (pathname === '/favicon.svg' || pathname === '/favicon.ico')
      ) {
        sendSecurityHeaders(res);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
        res.end(method === 'HEAD' ? undefined : FAVICON_SVG);
        return;
      }

      if (method === 'GET' && pathname === '/assets/worklet.js') {
        sendSecurityHeaders(res);
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(WORKLET_JS);
        return;
      }

      /* ------------------------------------------------ MCP OAuth & Remote MCP */
      const handledOAuth = await handleMcpOAuthRoutes({
        req,
        res,
        method,
        pathname,
        url,
        db,
        config,
        readBody: (max) => readBody(req, max),
      });
      if (handledOAuth) return;

      if (pathname === '/mcp') {
        await handleMcpHttp({
          req,
          res,
          method,
          db,
          config,
          slack: deps.slack,
          listRepo: deps.listRepo,
          ai: deps.ai,
          proofPipeline: deps.proofPipeline,
          readBody: (max) => readBody(req, max),
        });
        return;
      }

      /* ------------------------------------------------ Google OAuth sign-in only */
      const googleConfigured = Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET);
      const cookies = parseCookies(req);
      let sessionUser: SessionUser | null = verifySessionCookie(
        cookies[SESSION_COOKIE_NAME],
        config.DASHBOARD_SECRET,
      );

      if (method === 'GET' && (pathname === '/' || pathname === '/login')) {
        if (sessionUser) {
          redirect(res, '/app?tab=home');
          return;
        }
        if (deps.allowPreviewAutoLogin) {
          const previewUser: SessionUser = {
            email: 'manav@fractur.co',
            name: 'Preview Manager',
            slackUserId: config.PULSE_MANAGER_ID,
            companies: [...COMPANIES],
            isManager: true,
          };
          res.setHeader(
            'Set-Cookie',
            serializeCookie(
              SESSION_COOKIE_NAME,
              signSessionCookie(config.DASHBOARD_SECRET, previewUser),
              { maxAgeSec: 30 * 24 * 60 * 60, secure },
            ),
          );
          redirect(res, '/app?tab=home');
          return;
        }

        const errParam = url.searchParams.get('error');
        const errCode =
          errParam === 'domain' || errParam === 'oauth' || errParam === 'unconfigured' || errParam === 'busy'
            ? errParam
            : undefined;
        sendHtml(
          req,
          res,
          200,
          renderLoginPage({
            googleConfigured,
            allowedDomains: config.allowedEmailDomains,
            error: errCode,
            attemptedEmail: url.searchParams.get('email') ?? undefined,
          }),
        );
        return;
      }

      if (method === 'GET' && pathname === '/auth/google') {
        if (!googleConfigured) {
          redirect(res, '/?error=unconfigured');
          return;
        }
        const nonce = crypto.randomBytes(16).toString('base64url');
        const codeVerifier = crypto.randomBytes(32).toString('base64url');
        const stateCookie = signOAuthStateCookie(config.DASHBOARD_SECRET, {
          nonce,
          codeVerifier,
          nextPath: '/app?tab=home',
        });
        const googleUrl = buildGoogleAuthorizeUrl({
          clientId: config.GOOGLE_CLIENT_ID!,
          redirectUri: `${baseUrl}/auth/google/callback`,
          state: nonce,
          codeChallenge: sha256Base64Url(codeVerifier),
        });
        res.setHeader(
          'Set-Cookie',
          serializeCookie(OAUTH_STATE_COOKIE_NAME, stateCookie, { maxAgeSec: 600, secure }),
        );
        redirect(res, googleUrl);
        return;
      }

      if (method === 'GET' && pathname === '/auth/google/callback') {
        const ip = String(req.headers['x-forwarded-for'] ?? req.socket?.remoteAddress ?? 'unknown');
        if (!authLimiter.take(ip)) {
          redirect(res, '/?error=busy');
          return;
        }
        const code = url.searchParams.get('code') ?? '';
        const state = url.searchParams.get('state') ?? '';
        const stateCookie = verifyOAuthStateCookie(
          cookies[OAUTH_STATE_COOKIE_NAME],
          config.DASHBOARD_SECRET,
        );

        if (!googleConfigured || !code || !state || !stateCookie || stateCookie.nonce !== state) {
          redirect(res, '/?error=oauth');
          return;
        }

        try {
          const profile = await exchangeGoogleCode({
            clientId: config.GOOGLE_CLIENT_ID!,
            clientSecret: config.GOOGLE_CLIENT_SECRET!,
            code,
            codeVerifier: stateCookie.codeVerifier,
            redirectUri: `${baseUrl}/auth/google/callback`,
            fetchImpl: deps.fetchImpl,
          });

          if (!isEmailAllowed(profile.email, profile.emailVerified, config)) {
            await recordAppEvent(db, {
              level: 'warn',
              category: 'google_auth_denied',
              message: `Denied login for ${profile.email}`,
            }).catch(() => undefined);
            redirect(res, `/?error=domain&email=${encodeURIComponent(profile.email)}`);
            return;
          }

          const matchedPerson = await findPersonByEmail(db, profile.email, profile.name);
          const slackId = matchedPerson?.slackUserId ?? null;
          const isManager = resolveIsDashboardManager({
            email: profile.email,
            person: matchedPerson,
            config,
          });
          const user: SessionUser = {
            email: profile.email,
            name: matchedPerson?.displayName || profile.name || profile.email,
            picture: profile.picture,
            slackUserId: slackId,
            companies: matchedPerson?.companies?.length ? matchedPerson.companies : [...COMPANIES],
            isManager,
          };

          const sessionCookie = serializeCookie(
            SESSION_COOKIE_NAME,
            signSessionCookie(config.DASHBOARD_SECRET, user),
            { maxAgeSec: 30 * 24 * 60 * 60, secure },
          );
          const clearStateCookie = serializeCookie(OAUTH_STATE_COOKIE_NAME, '', {
            maxAgeSec: 0,
            secure,
          });
          res.setHeader('Set-Cookie', [sessionCookie, clearStateCookie]);

          // If this Google sign-in started from Claude MCP /oauth/authorize, finish it now
          if (stateCookie.mcp) {
            const mcpCode = await createOAuthCode(db, {
              clientId: stateCookie.mcp.clientId,
              redirectUri: stateCookie.mcp.redirectUri,
              codeChallenge: stateCookie.mcp.codeChallenge,
              userEmail: user.email,
              userName: user.name,
              slackUserId: user.slackUserId ?? null,
              scope: stateCookie.mcp.scope ?? 'pulse',
              expiresAt: new Date(Date.now() + 5 * 60 * 1000),
            });
            const target = new URL(stateCookie.mcp.redirectUri);
            target.searchParams.set('code', mcpCode);
            if (stateCookie.mcp.state) target.searchParams.set('state', stateCookie.mcp.state);
            res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
            res.end();
            return;
          }

          redirect(res, stateCookie.nextPath || '/app?tab=home');
          return;
        } catch (error) {
          await recordAppEvent(db, {
            level: 'error',
            category: 'google_auth_error',
            message: error instanceof Error ? error.message : String(error),
          }).catch(() => undefined);
          redirect(res, '/?error=oauth');
          return;
        }
      }

      if (method === 'POST' && pathname === '/logout') {
        res.setHeader(
          'Set-Cookie',
          serializeCookie(SESSION_COOKIE_NAME, '', { maxAgeSec: 0, secure }),
        );
        redirect(res, '/');
        return;
      }

      if (method === 'GET' && (pathname === '/leave' || pathname === '/leave/')) {
        redirect(res, sessionUser ? '/app?tab=leave' : '/');
        return;
      }

      /* ------------------------------------------------ authenticated dashboard (/app or /d/:token) */
      let basePath = '';
      let subPath = '';
      let authKey = '';

      if (pathname === '/app' || pathname.startsWith('/app/')) {
        if (!sessionUser) {
          if (method === 'GET' && pathname === '/app') {
            redirect(res, '/');
            return;
          }
          sendHtml(req, res, 401, renderLinkProblemPage('Your session has expired'));
          return;
        }
        basePath = '/app';
        subPath = pathname.slice(4);
        authKey = sessionUser.email;
      } else {
        const dashMatch = pathname.match(/^\/d\/([^/]+)(\/.*)?$/);
        if (dashMatch) {
          const token = decodeURIComponent(dashMatch[1]!);
          const auth = verifyDashboardToken(token, config.DASHBOARD_SECRET);
          if (!auth.valid) {
            sendHtml(req, res, 403, renderLinkProblemPage(auth.reason));
            return;
          }
          basePath = `/d/${encodeURIComponent(token)}`;
          subPath = dashMatch[2] ?? '';
          authKey = token;
          sessionUser = sessionUser ?? {
            email: 'manager@pulse.local',
            name: 'Pulse Manager',
            slackUserId: auth.payload.uid ?? config.PULSE_MANAGER_ID,
            companies: [...COMPANIES],
            isManager: true,
          };
        }
      }

      if (basePath && sessionUser) {
        // Resolve the live Slack person record on every request so role promotions/revocations
        // and email-to-Slack profile links take effect immediately without waiting 30 days.
        const livePerson = await resolvePersonForSession(db, {
          slackUserId: sessionUser.slackUserId,
          email: sessionUser.email,
          name: sessionUser.name,
        });

        const resolvedManager =
          basePath.startsWith('/d/')
            ? sessionUser.isManager
            : resolveIsDashboardManager({
                email: sessionUser.email,
                person: livePerson,
                config,
              });

        const activeUser: SessionUser = {
          ...sessionUser,
          name: livePerson?.displayName ?? sessionUser.name,
          slackUserId: livePerson?.slackUserId ?? sessionUser.slackUserId,
          companies: livePerson?.companies?.length ? livePerson.companies : sessionUser.companies,
          isManager: resolvedManager,
        };
        sessionUser = activeUser;

        if (config.DASHBOARD_MANAGER_ONLY && !activeUser.isManager && basePath === '/app') {
          sendHtml(
            req,
            res,
            403,
            renderManagerAccessDeniedPage({
              name: activeUser.name,
              email: activeUser.email,
              matchedPersonName: livePerson?.displayName ?? null,
            }),
          );
          return;
        }

        const actorId = activeUser.slackUserId ?? config.PULSE_MANAGER_ID;
        const todayIso = getLocalParts(new Date(), config.TZ).dateIso;

        if (method === 'GET' && (subPath === '' || subPath === '/')) {
          const rawTab = url.searchParams.get('tab') ?? 'home';
          const tab: DashboardTab = VALID_TABS.has(rawTab as DashboardTab)
            ? (rawTab as DashboardTab)
            : 'home';
          const nonce = crypto.randomBytes(16).toString('base64');
          const html = await renderDashboardHtml({
            config,
            db,
            basePath,
            user: sessionUser,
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

        if (method === 'GET' && subPath === '/audit-changes.csv') {
          const csv = await renderAuditChangesCsv(db);
          sendSecurityHeaders(res);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="pulse-changes-audit.csv"',
          });
          res.end(csv);
          return;
        }

        if (method === 'GET' && subPath === '/leave/export.pdf') {
          const { year, month } = parseYearMonth(url.searchParams.get('month'), todayIso);
          const companyFilter = normalizeCompanyName(url.searchParams.get('company')) ?? undefined;
          const { ymStr, firstOfMonth, lastOfMonth } = monthDateBounds(year, month);
          const [entries, roster] = await Promise.all([
            listLeaveEntries(db, {
              startDate: firstOfMonth,
              endDate: lastOfMonth,
              company: companyFilter,
            }),
            getActiveRoster(db),
          ]);
          const activeTeamCount = companyFilter
            ? roster.filter((p) =>
                (p.companies ?? []).some((c) => c.toLowerCase() === companyFilter.toLowerCase()),
              ).length
            : roster.length;
          const pdf = buildMonthlyLeavePdfBuffer({
            year,
            month,
            companyFilter,
            generatedAtIso: todayIso,
            timeZone: config.TZ,
            entries,
            activeTeamCount,
          });
          sendSecurityHeaders(res);
          res.writeHead(200, {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="leave-report-${ymStr}.pdf"`,
            'Content-Length': String(pdf.byteLength),
          });
          res.end(pdf);
          return;
        }

        if (method === 'GET' && subPath === '/task-detail') {
          const taskId = url.searchParams.get('id')?.trim() ?? '';
          const back = safeBackPath(url.searchParams.get('back'), `${basePath}?tab=board`);
          const frag = await renderTaskDetailHtml({ db, basePath, taskId, backUrl: back, todayIso });
          sendHtml(req, res, 200, frag);
          return;
        }

        if (method === 'GET' && subPath === '/proof-file') {
          const taskId = url.searchParams.get('taskId')?.trim() ?? '';
          const fileId = url.searchParams.get('fileId')?.trim() ?? '';
          const download = url.searchParams.get('download') === '1';
          if (!taskId || !fileId) {
            sendJson(res, 400, { error: 'taskId and fileId are required' });
            return;
          }
          const [task, proofs] = await Promise.all([
            getTaskById(db, taskId),
            listProofsForTask(db, taskId),
          ]);
          const belongsToTask =
            Boolean(task?.proofFileIds?.includes(fileId)) ||
            proofs.some((p) => p.slackFileId === fileId);
          if (!task || !belongsToTask) {
            sendJson(res, 404, { error: 'Proof file not found for this task' });
            return;
          }
          try {
            const fileData = await fetchSlackFileForPreview({
              fileId,
              botToken: config.SLACK_BOT_TOKEN,
              web: deps.slack.web,
            });
            const safeFilename = fileData.filename.replace(/["\\\r\n]/g, '_');
            res.setHeader('Cache-Control', 'private, max-age=300');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('X-Frame-Options', 'SAMEORIGIN');
            res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
            res.setHeader(
              'Content-Disposition',
              `${download ? 'attachment' : 'inline'}; filename="${safeFilename}"`,
            );
            res.writeHead(200, {
              'Content-Type': fileData.mimeType || 'application/octet-stream',
              'Content-Length': String(fileData.bytes.byteLength),
            });
            res.end(fileData.bytes);
          } catch (err) {
            sendJson(res, 502, {
              error: err instanceof Error ? err.message : 'Unable to fetch Slack proof file',
            });
          }
          return;
        }

        /* ------------------------------------------------ plan drafting & approval */
        if (method === 'POST' && subPath === '/plan/draft') {
          const form = await readFormBody(req, 16 * 1024);
          const prompt = (form.get('prompt') ?? '').trim().slice(0, 4000);
          const defaultCompany = normalizeCompanyName(form.get('defaultCompany'));
          const rawPriority = form.get('defaultPriority') ?? 'normal';
          const defaultPriority: TaskPriority = (TASK_PRIORITIES as readonly string[]).includes(rawPriority)
            ? (rawPriority as TaskPriority)
            : 'normal';

          if (prompt.length < 3) {
            redirect(res, `${basePath}?tab=home&notice=empty#compose`);
            return;
          }
          if (!draftLimiter.take(authKey)) {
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
              const [roster, contacts] = await Promise.all([
                getActiveRoster(db),
                listContacts(db),
              ]);
              const drafted = await draftTasksFromPrompt({
                ai: deps.ai,
                promptText: prompt,
                roster,
                contacts,
                defaultCompany,
                defaultPriority,
                actor: {
                  slackUserId: actorId,
                  displayName: sessionUser.name,
                  email: sessionUser.email,
                },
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
              notice = error instanceof AiBudgetExceededError ? 'ai_budget' : 'ai_fail';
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
            const subtasksRaw = (form.get(`subtasks_${i}`) ?? '')
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean);
            const rawPri = form.get(`priority_${i}`) ?? 'normal';
            rows.push({
              title: form.get(`title_${i}`) ?? '',
              ownerSlackId: form.get(`owner_${i}`) ?? '',
              dueDate: form.get(`due_${i}`) ?? '',
              dueTime: normalizeDueTime(form.get(`dueTime_${i}`)) ?? '18:00',
              doneWhen: form.get(`done_${i}`) ?? '',
              company: normalizeCompanyName(form.get(`company_${i}`)),
              priority: (TASK_PRIORITIES as readonly string[]).includes(rawPri)
                ? (rawPri as TaskPriority)
                : 'normal',
              description: form.get(`desc_${i}`) ?? '',
              subtasks: subtasksRaw,
              skipped: form.get(`skip_${i}`) === '1',
            });
          }

          const roster = await getActiveRoster(db);
          const plan = validatePlanRows(rows, {
            todayIso,
            activeOwnerIds: new Set(roster.map((p) => p.slackUserId)),
          });

          if (plan.proposals.length === 0) {
            redirect(res, `${basePath}?tab=home&draft=${draftId}&notice=nothing#compose`);
            return;
          }
          if (plan.hasErrors) {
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
            managerId: config.PULSE_MANAGER_ID,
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
          if (!transcribeLimiter.take(authKey)) {
            sendJson(res, 429, { error: 'Too many recordings in a short time. Wait a few minutes.' });
            return;
          }
          if (!deps.ai?.configured) {
            sendJson(res, 503, { error: 'No AI key is configured for transcription.' });
            return;
          }
          let bytes: Buffer;
          try {
            bytes = await readBody(req, MAX_AUDIO_BYTES);
          } catch (error) {
            if (error instanceof PayloadTooLargeError) {
              sendJson(res, 413, { error: 'Keep recordings under three minutes.' });
              return;
            }
            throw error;
          }
          if (!looksLikeWav(bytes)) {
            sendJson(res, 400, { error: 'Invalid audio payload.' });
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
            sendJson(res, 502, { error: 'Transcription failed. Try again or type instead.' });
          }
          return;
        }

        /* ------------------------------------------------ tasks: quick-create, update, subtasks, remind, proof */
        if (method === 'POST' && subPath === '/tasks/quick-create') {
          const form = await readFormBody(req);
          const rawTitle = (form.get('title') ?? '').trim();
          const ownerSlackId = (form.get('ownerSlackId') ?? '').trim();
          const dueDate = (form.get('dueDate') ?? '').trim();
          const dueTime = normalizeDueTime(form.get('dueTime')) ?? '18:00';
          const company = normalizeCompanyName(form.get('company'));
          const rawPri = form.get('priority') ?? 'normal';
          const priority: TaskPriority = (TASK_PRIORITIES as readonly string[]).includes(rawPri)
            ? (rawPri as TaskPriority)
            : 'normal';
          const doneWhenInput = (form.get('doneWhen') ?? '').trim();
          const elaborate = form.get('elaborate') === '1';

          if (!rawTitle || !ownerSlackId || !isValidIsoDate(dueDate)) {
            redirect(res, `${basePath}?tab=calendar&notice=fix`);
            return;
          }

          let title = rawTitle.slice(0, 200);
          let doneWhen = doneWhenInput || `Verified deliverable for "${title}"`;
          let description: string | null = null;
          let subtasks = buildSubtasksFromStrings([]);

          if (elaborate && deps.ai?.configured) {
            try {
              const [roster, contacts] = await Promise.all([
                getActiveRoster(db),
                listContacts(db),
              ]);
              const drafted = await draftTasksFromPrompt({
                ai: deps.ai,
                promptText: `${rawTitle}${company ? ` for ${company}` : ''}${doneWhenInput ? `. Done when: ${doneWhenInput}` : ''}`,
                roster,
                contacts,
                defaultCompany: company,
                defaultPriority: priority,
                timeZone: config.TZ,
              });
              const first = drafted.proposals[0];
              if (first) {
                title = first.title;
                doneWhen = doneWhenInput || first.doneWhen;
                description = first.description || null;
                subtasks = buildSubtasksFromStrings(first.subtasks);
              }
            } catch {
              /* fall back to direct fields */
            }
          }

          const resCreate = await createAndNotifyTasks({
            db,
            slack: deps.slack,
            listRepo: deps.listRepo,
            listId: config.PULSE_LIST_ID,
            rows: [
              {
                title,
                ownerSlackId,
                dueDate,
                dueTime,
                doneWhen,
                company,
                priority,
                description,
                subtasks,
              },
            ],
            actorId,
            managerId: config.PULSE_MANAGER_ID,
            contextTag: `calendar_create:${Date.now()}`,
          });
          redirect(res, `${basePath}?tab=calendar&notice=assigned&n=${resCreate.created.length}`);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/update') {
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const back = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          const task = taskId ? await getTaskById(db, taskId) : null;
          if (!task) {
            redirect(res, back);
            return;
          }

          const title = (form.get('title') ?? '').trim() || task.title;
          const company = normalizeCompanyName(form.get('company'));
          const ownerSlackId = (form.get('ownerSlackId') ?? '').trim() || null;
          const dueRaw = (form.get('dueDate') ?? '').trim();
          const dueDate = dueRaw && isValidIsoDate(dueRaw) ? dueRaw : null;
          const dueTimeRaw = form.get('dueTime');
          const dueTime =
            dueTimeRaw !== null
              ? normalizeDueTime(dueTimeRaw) ?? (dueDate ? '18:00' : null)
              : task.dueTime ?? null;
          const statusRaw = form.get('status') ?? task.status;
          const status: TaskStatus = (TASK_STATUSES as readonly string[]).includes(statusRaw)
            ? (statusRaw as TaskStatus)
            : task.status;
          const priRaw = form.get('priority') ?? task.priority ?? 'normal';
          const priority: TaskPriority = (TASK_PRIORITIES as readonly string[]).includes(priRaw)
            ? (priRaw as TaskPriority)
            : 'normal';
          const description = (form.get('description') ?? '').trim() || null;
          const doneWhen = (form.get('doneWhen') ?? '').trim() || null;
          const teamIdRaw = Number(form.get('teamId') ?? '');
          const teamId = Number.isInteger(teamIdRaw) && teamIdRaw > 0 ? teamIdRaw : null;

          await deps.listRepo.updateTaskCells(task.slackListId, task.slackItemId, {
            title,
            ...(doneWhen ? { doneWhen } : {}),
            status,
            ...(dueDate ? { dueDate } : {}),
            ownerSlackId,
            company,
            priority,
          });
          await updateTaskLocalFields(db, task.slackItemId, {
            title,
            company,
            teamId,
            ownerSlackId,
            dueDate,
            dueTime,
            status,
            priority,
            description,
            doneWhen,
          });

          const changes: string[] = [];
          if (title !== task.title) changes.push(`title="${title}"`);
          if (status !== task.status) changes.push(`status=${task.status}->${status}`);
          if (dueDate !== task.dueDate) changes.push(`due=${dueDate ?? 'none'}`);
          if (ownerSlackId !== task.ownerSlackId) changes.push(`owner=${ownerSlackId ?? 'none'}`);
          if (company !== (task.company ?? null)) changes.push(`company=${company ?? 'General'}`);
          if (teamId !== (task.teamId ?? null)) changes.push(`teamId=${teamId ?? 'none'}`);
          if (priority !== (task.priority ?? 'normal')) changes.push(`priority=${priority}`);
          if (doneWhen !== (task.doneWhen ?? null)) changes.push('doneWhen');
          if (description !== (task.description ?? null)) changes.push('description');

          await recordAppEvent(db, {
            level: 'info',
            category: 'task_updated',
            message: `${sessionUser.name} edited task "${title}" (${task.slackItemId})${changes.length ? `: ${changes.join(', ')}` : ''}.`,
            meta: {
              taskId: task.slackItemId,
              title,
              changes,
              actorId,
              actorName: sessionUser.name,
            },
          });

          if (ownerSlackId && ownerSlackId !== task.ownerSlackId) {
            await notifyReassignedTaskOwner({
              db,
              slack: deps.slack,
              actorId,
              task: {
                slackListId: task.slackListId,
                slackItemId: task.slackItemId,
                title,
                ownerSlackId,
                dueDate,
                dueTime,
                doneWhen,
                company,
                priority,
                description,
                subtasks: task.subtasks ?? null,
              },
            });
          }

          const sep = back.includes('?') ? '&' : '?';
          redirect(res, `${back}${sep}notice=updated`);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/delete') {
          if (config.DASHBOARD_MANAGER_ONLY && !sessionUser.isManager) {
            res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Manager access required to delete tasks.');
            return;
          }
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const confirmed = form.get('confirmed') === '1';
          const rawBack = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          if (!confirmed && taskId) {
            const confirmUrl = new URL(rawBack, 'http://localhost');
            confirmUrl.searchParams.set('tab', 'board');
            confirmUrl.searchParams.delete('task');
            confirmUrl.searchParams.set('confirmDelete', taskId);
            redirect(res, `${confirmUrl.pathname}${confirmUrl.search}`);
            return;
          }
          const backUrl = new URL(rawBack, 'http://localhost');
          backUrl.searchParams.delete('task');
          backUrl.searchParams.delete('confirmDelete');
          backUrl.searchParams.set('notice', 'task_deleted');
          const redirectTarget = `${backUrl.pathname}${backUrl.search}`;

          const task = taskId ? await getTaskById(db, taskId) : null;
          if (task) {
            await deps.listRepo.deleteTaskRow?.(task.slackListId, task.slackItemId);
            await deleteTaskCompletely(db, task.slackItemId);
            await recordAppEvent(db, {
              level: 'info',
              category: 'task_deleted',
              message: `${sessionUser.name} (${actorId}) permanently deleted task "${task.title}" (${task.slackItemId}).`,
              meta: {
                taskId: task.slackItemId,
                title: task.title,
                actorId,
                actorName: sessionUser.name,
              },
            });
          }
          redirect(res, redirectTarget);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/subtask-add') {
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const title = (form.get('title') ?? '').trim().slice(0, 200);
          const back = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          const task = taskId ? await getTaskById(db, taskId) : null;
          if (task && title) {
            const next = [
              ...(task.subtasks ?? []),
              { id: crypto.randomUUID().slice(0, 8), title, done: false },
            ];
            await updateTaskLocalFields(db, task.slackItemId, { subtasks: next });
            await recordAppEvent(db, {
              level: 'info',
              category: 'task_updated',
              message: `${sessionUser.name} added subtask "${title}" on "${task.title}" (${task.slackItemId}).`,
              meta: { taskId: task.slackItemId, title: task.title, subtask: title, actorId, actorName: sessionUser.name },
            });
          }
          redirect(res, back);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/subtask-toggle') {
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const subtaskId = form.get('subtaskId')?.trim() ?? '';
          const back = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          const task = taskId ? await getTaskById(db, taskId) : null;
          if (task && subtaskId) {
            const target = (task.subtasks ?? []).find((s) => s.id === subtaskId);
            const next = (task.subtasks ?? []).map((s) =>
              s.id === subtaskId ? { ...s, done: !s.done } : s,
            );
            await updateTaskLocalFields(db, task.slackItemId, { subtasks: next });
            if (target) {
              await recordAppEvent(db, {
                level: 'info',
                category: 'task_updated',
                message: `${sessionUser.name} marked subtask "${target.title}" ${!target.done ? 'done' : 'open'} on "${task.title}" (${task.slackItemId}).`,
                meta: { taskId: task.slackItemId, title: task.title, subtaskId, actorId, actorName: sessionUser.name },
              });
            }
          }
          redirect(res, back);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/comment') {
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const body = (form.get('body') ?? '').trim().slice(0, 2000);
          const back = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          if (taskId && body) {
            await addTaskComment(db, {
              taskId,
              authorId: actorId,
              authorName: sessionUser.name,
              body,
            });
          }
          redirect(res, back);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/remind') {
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const back = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          const task = taskId ? await getTaskById(db, taskId) : null;
          if (task?.ownerSlackId) {
            await deps.slack.postMessage({
              kind: 'dm',
              userId: task.ownerSlackId,
              text: `Reminder: ${task.company ? `[${task.company}] ` : ''}${task.title}`,
              blocks: buildNudgeDmBlocks(task, 2),
              contextLabel: `web_nudge:${task.slackItemId}`,
            });
            await addTaskComment(db, {
              taskId: task.slackItemId,
              authorId: actorId,
              authorName: sessionUser.name,
              body: `Sent reminder DM from dashboard.`,
            });
          }
          const sep = back.includes('?') ? '&' : '?';
          redirect(res, `${back}${sep}notice=reminded`);
          return;
        }

        if (method === 'POST' && subPath === '/tasks/sync-list') {
          const back = safeBackPath(url.searchParams.get('back'), `${basePath}?tab=board`);
          if (deps.sweeper) {
            const syncRes = await deps.sweeper.syncListAndCheckSlackProofs();
            const sep = back.includes('?') ? '&' : '?';
            redirect(res, `${back}${sep}notice=list_synced&n=${syncRes.proofsChecked}`);
          } else {
            const sep = back.includes('?') ? '&' : '?';
            redirect(res, `${back}${sep}notice=list_synced&n=0`);
          }
          return;
        }

        if (method === 'POST' && subPath === '/tasks/check-slack-proof') {
          const form = await readFormBody(req);
          const taskId = form.get('taskId')?.trim() ?? '';
          const back = safeBackPath(form.get('back'), `${basePath}?tab=board`);
          const task = taskId ? await getTaskById(db, taskId) : null;
          if (
            task &&
            deps.proofPipeline &&
            ((task.proofFileIds?.length ?? 0) > 0 || Boolean(task.proofLink))
          ) {
            await deps.proofPipeline.processSubmission({
              taskId: task.slackItemId,
              listId: task.slackListId,
              submittedBy: task.ownerSlackId ?? config.PULSE_MANAGER_ID,
              files: (task.proofFileIds ?? []).map((id) => ({ id })),
              url: task.proofLink,
              note: 'Re-checked from Slack List attachment',
              skipAckDm: true,
              preserveDoneStatus: task.status === 'Done',
            });
            const sep = back.includes('?') ? '&' : '?';
            redirect(res, `${back}${sep}notice=proof_ok`);
            return;
          }
          redirect(res, back);
          return;
        }

        if (method === 'POST' && (subPath === '/tasks/proof' || subPath === '/tasks/proof-json')) {
          const isJsonResp = subPath === '/tasks/proof-json';
          const form = await parseMultipartForm(req);
          const taskId = String(form.get('taskId') ?? '').trim();
          const back = safeBackPath(String(form.get('back') ?? ''), `${basePath}?tab=board`);
          const proofUrl = String(form.get('proofUrl') ?? '').trim() || null;
          const note = String(form.get('note') ?? '').trim() || null;

          const uploadedEntries = form.getAll('files');
          const webFiles: WebUploadedProofFile[] = [];
          for (const entry of uploadedEntries.slice(0, 3)) {
            if (typeof entry !== 'string' && entry.size > 0) {
              const ext = extractFileExtension(entry.name);
              if (!ext) continue;
              const ab = await entry.arrayBuffer();
              webFiles.push({
                filename: entry.name || `proof.${ext}`,
                mimeType: entry.type || 'application/octet-stream',
                bytes: Buffer.from(ab),
              });
            }
          }

          const task = taskId ? await getTaskById(db, taskId) : null;
          if (!task || !deps.proofPipeline || (!proofUrl && webFiles.length === 0 && !note)) {
            if (isJsonResp) {
              sendJson(res, 400, { ok: false, error: 'Select a task and provide a link, file, or note.' });
            } else {
              redirect(res, back);
            }
            return;
          }

          try {
            const resProof = await deps.proofPipeline.processSubmission({
              taskId: task.slackItemId,
              listId: task.slackListId,
              submittedBy: sessionUser.slackUserId ?? sessionUser.name,
              url: proofUrl,
              webFiles,
              note,
              skipAckDm: true,
            });
            if (isJsonResp) {
              sendJson(res, 200, { ok: true, ...resProof });
            } else {
              const sep = back.includes('?') ? '&' : '?';
              redirect(res, `${back}${sep}notice=proof_ok`);
            }
          } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            if (isJsonResp) {
              sendJson(res, 400, { ok: false, error: errMsg });
            } else {
              redirect(res, back);
            }
          }
          return;
        }

        if (method === 'POST' && subPath === '/assistant/chat') {
          const raw = (await readBody(req, 32 * 1024)).toString('utf8');
          const payload = JSON.parse(raw || '{}') as { message?: string };
          const msg = (payload.message ?? '').trim();
          if (!msg) {
            sendJson(res, 400, { error: 'Message is required.' });
            return;
          }
          try {
            const out = await runPulseAssistantTurn({
              ctx: {
                config,
                db,
                slack: deps.slack,
                listRepo: deps.listRepo,
                ai: deps.ai,
                proofPipeline: deps.proofPipeline,
                actorEmail: sessionUser.email,
                actorName: sessionUser.name,
                actorSlackId: actorId,
              },
              message: msg,
              channelLabel: 'web',
            });
            sendJson(res, 200, out);
          } catch (error) {
            if (error instanceof AiBudgetExceededError) {
              sendJson(res, 429, { error: error.message });
              return;
            }
            throw error;
          }
          return;
        }

        /* ------------------------------------------------ recurring rules */
        if (method === 'POST' && subPath === '/recurring/create') {
          const form = await readFormBody(req);
          const title = (form.get('title') ?? '').trim();
          const doneWhen = (form.get('doneWhen') ?? '').trim();
          const company = normalizeCompanyName(form.get('company'));
          const ownerSlackId = (form.get('ownerSlackId') ?? '').trim() || null;
          const rawPri = form.get('priority') ?? 'normal';
          const priority: TaskPriority = (TASK_PRIORITIES as readonly string[]).includes(rawPri)
            ? (rawPri as TaskPriority)
            : 'normal';
          const cadenceRaw = form.get('cadence') ?? 'weekly';
          const cadence: RecurringCadence =
            cadenceRaw === 'daily_workdays' || cadenceRaw === 'monthly' ? cadenceRaw : 'weekly';
          const dayNum = Number(form.get('dayNum'));

          if (title && doneWhen) {
            await createRecurringRule(db, {
              slackListId: config.PULSE_LIST_ID,
              title,
              ownerSlackId,
              doneWhen,
              company,
              priority,
              cadence,
              dayOfWeek: cadence === 'weekly' && !Number.isNaN(dayNum) ? Math.min(Math.max(dayNum, 0), 6) : null,
              dayOfMonth: cadence === 'monthly' && !Number.isNaN(dayNum) ? Math.min(Math.max(dayNum, 1), 31) : null,
              createdBy: actorId,
            });
          }
          redirect(res, `${basePath}?tab=recurring`);
          return;
        }

        if (method === 'POST' && subPath === '/recurring/toggle') {
          const form = await readFormBody(req);
          const id = Number(form.get('id'));
          const active = form.get('active') === '1';
          if (Number.isInteger(id) && id > 0) await setRecurringRuleActive(db, id, active);
          redirect(res, `${basePath}?tab=recurring`);
          return;
        }

        if (method === 'POST' && subPath === '/recurring/delete') {
          const form = await readFormBody(req);
          const id = Number(form.get('id'));
          if (Number.isInteger(id) && id > 0) await deleteRecurringRule(db, id);
          redirect(res, `${basePath}?tab=recurring`);
          return;
        }

        /* ------------------------------------------------ review queue */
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

        /* ------------------------------------------------ leave tracker & reminder pauses */
        if (method === 'POST' && subPath === '/leave/save') {
          const form = await readFormBody(req);
          const back = safeBackPath(form.get('back'), `${basePath}?tab=leave`);
          const slackUserId = form.get('slackUserId')?.trim() ?? '';
          const startDate = form.get('startDate')?.trim() ?? '';
          const endDate = form.get('endDate')?.trim() ?? '';
          const leaveType = form.get('leaveType')?.trim() ?? 'Annual';
          const status = form.get('status')?.trim() ?? 'Approved';
          const note = form.get('note')?.trim() ?? '';

          if (slackUserId && isValidIsoDate(startDate) && isValidIsoDate(endDate)) {
            await createLeaveEntry(
              db,
              {
                slackUserId,
                startDate,
                endDate,
                leaveType,
                status,
                note,
                createdBy: actorId,
              },
              todayIso,
            );
            const sep = back.includes('?') ? '&' : '?';
            redirect(res, `${back}${sep}notice=leave_saved`);
            return;
          }
          redirect(res, back);
          return;
        }

        if (method === 'POST' && subPath === '/leave/status') {
          const form = await readFormBody(req);
          const id = Number(form.get('id'));
          const statusRaw = form.get('status')?.trim() ?? '';
          const back = safeBackPath(form.get('back'), `${basePath}?tab=leave`);
          if (Number.isInteger(id) && id > 0 && (LEAVE_STATUSES as readonly string[]).includes(statusRaw)) {
            await updateLeaveStatus(db, id, statusRaw as LeaveStatus, todayIso);
            const sep = back.includes('?') ? '&' : '?';
            redirect(res, `${back}${sep}notice=leave_updated`);
            return;
          }
          redirect(res, back);
          return;
        }

        if (method === 'POST' && subPath === '/leave/delete') {
          const form = await readFormBody(req);
          const id = Number(form.get('id'));
          const back = safeBackPath(form.get('back'), `${basePath}?tab=leave`);
          if (Number.isInteger(id) && id > 0) {
            await deleteLeaveEntry(db, id, todayIso);
            const sep = back.includes('?') ? '&' : '?';
            redirect(res, `${back}${sep}notice=leave_deleted`);
            return;
          }
          redirect(res, back);
          return;
        }

        /* ------------------------------------------------ people & business contacts */
        if (method === 'POST' && subPath === '/people/leave') {
          const form = await readFormBody(req);
          const userId = form.get('userId')?.trim() ?? '';
          const clear = form.get('clear') === '1';
          const untilDate = form.get('untilDate')?.trim() ?? '';

          if (userId) {
            if (clear || !untilDate) {
              await cancelActiveLeavesForPerson(db, userId, todayIso);
              await setPersonOnLeaveUntil(db, userId, null);
            } else if (isValidIsoDate(untilDate)) {
              await createLeaveEntry(
                db,
                {
                  slackUserId: userId,
                  startDate: todayIso <= untilDate ? todayIso : untilDate,
                  endDate: untilDate,
                  leaveType: 'Annual',
                  status: 'Approved',
                  note: 'Reminder pause from People directory',
                  createdBy: actorId,
                },
                todayIso,
              );
            }
          }
          redirect(res, `${basePath}?tab=people`);
          return;
        }

        if (method === 'POST' && subPath === '/people/sync') {
          const syncRes = await syncWorkspaceRoster({
            db,
            slack: deps.slack,
            defaultTz: config.TZ,
            now: new Date(),
          });
          if (syncRes.error) {
            redirect(res, `${basePath}?tab=people&notice=roster_sync_err`);
          } else {
            redirect(res, `${basePath}?tab=people&notice=roster_synced&n=${syncRes.syncedCount}`);
          }
          return;
        }

        if (method === 'POST' && subPath === '/people/profile') {
          const form = await readFormBody(req);
          const userId = form.get('userId')?.trim() ?? '';
          if (userId) {
            const rawRole = form.get('dashboardRole')?.trim();
            const dashboardRole: DashboardRole | undefined =
              rawRole === 'manager' || rawRole === 'member' ? rawRole : undefined;
            if (form.get('preserveMeta') === '1') {
              await setPersonProfile(db, userId, {
                ...(dashboardRole ? { dashboardRole } : {}),
              });
            } else {
              const companies = form
                .getAll('companies')
                .map((c) => normalizeCompanyName(c))
                .filter((c): c is string => Boolean(c));
              const roleTitle = form.get('roleTitle')?.trim() || null;
              const phone = form.get('phone')?.trim() || null;
              const altEmails = (form.get('altEmails') ?? '')
                .split(',')
                .map((e) => e.trim().toLowerCase())
                .filter(Boolean);
              await setPersonProfile(db, userId, {
                companies,
                roleTitle,
                phone,
                altEmails,
                ...(dashboardRole ? { dashboardRole } : {}),
              });
            }
          }
          const isPreserve = form.get('preserveMeta') === '1';
          const notice = isPreserve ? 'managers_updated' : 'contacts_saved';
          const targetTab = isPreserve ? 'teams' : 'people';
          redirect(res, `${basePath}?tab=${targetTab}&notice=${notice}&n=1`);
          return;
        }

        if (method === 'POST' && subPath === '/people/managers') {
          const form = await readFormBody(req);
          const managerUserIds = form.getAll('managerIds').map((v) => v.trim()).filter(Boolean);
          const revokeUnchecked = form.get('revokeUnchecked') === '1';
          const result = await setDashboardManagersBulk(db, { managerUserIds, revokeUnchecked });
          await recordAppEvent(db, {
            level: 'info',
            category: 'rbac',
            message: `${actorId} updated dashboard managers (+${result.promotedCount}, -${result.revokedCount}).`,
          });
          redirect(res, `${basePath}?tab=teams&notice=managers_updated#managers-panel`);
          return;
        }

        if (method === 'POST' && subPath === '/teams/save') {
          const form = await readFormBody(req);
          const teamIdRaw = Number(form.get('teamId') ?? '');
          const name = (form.get('name') ?? '').trim();
          if (name) {
            const team = await saveTeam(db, {
              id: Number.isInteger(teamIdRaw) && teamIdRaw > 0 ? teamIdRaw : undefined,
              name,
              description: form.get('description'),
              company: normalizeCompanyName(form.get('company')),
              managerIds: form.getAll('managerIds'),
              memberIds: form.getAll('memberIds'),
              grantDashboardManager: form.get('grantDashboardManager') === '1',
            });
            await recordAppEvent(db, {
              level: 'info',
              category: 'teams',
              message: `${actorId} saved team "${team.name}" (${team.managers.length} managers, ${team.members.length} members).`,
            });
          }
          redirect(res, `${basePath}?tab=teams&notice=team_saved#teams-directory`);
          return;
        }

        if (method === 'POST' && subPath === '/teams/delete') {
          const form = await readFormBody(req);
          const teamId = Number(form.get('teamId') ?? '');
          if (Number.isInteger(teamId) && teamId > 0) {
            await deleteTeam(db, teamId);
            await recordAppEvent(db, {
              level: 'info',
              category: 'teams',
              message: `${actorId} deleted team #${teamId}.`,
            });
          }
          redirect(res, `${basePath}?tab=teams&notice=team_deleted#teams-directory`);
          return;
        }

        if (method === 'POST' && subPath === '/contacts/save') {
          const form = await readFormBody(req);
          const name = (form.get('name') ?? '').trim();
          if (name) {
            await upsertContact(db, {
              name,
              email: form.get('email'),
              phone: form.get('phone'),
              roleTitle: form.get('roleTitle'),
              slackUserId: form.get('slackUserId'),
              companies: form.getAll('companies'),
            });
          }
          redirect(res, `${basePath}?tab=people&notice=contacts_saved&n=1`);
          return;
        }

        if (method === 'POST' && subPath === '/contacts/import') {
          const form = await readFormBody(req, 256 * 1024);
          const bulkText = form.get('bulkText') ?? '';
          const defaultCompany = form.get('defaultCompany');
          const count = await bulkImportContacts(db, bulkText, defaultCompany);
          redirect(res, `${basePath}?tab=people&notice=contacts_saved&n=${count}`);
          return;
        }

        if (method === 'POST' && subPath === '/contacts/delete') {
          const form = await readFormBody(req);
          const id = Number(form.get('id'));
          if (Number.isInteger(id) && id > 0) await deleteContact(db, id);
          redirect(res, `${basePath}?tab=people`);
          return;
        }

        /* ------------------------------------------------ MCP personal tokens */
        if (method === 'POST' && subPath === '/mcp/tokens/create') {
          const form = await readFormBody(req);
          const label = (form.get('label') ?? 'Claude').trim();
          const created = await createMcpToken(db, {
            label,
            userEmail: sessionUser.email,
            slackUserId: sessionUser.slackUserId ?? null,
          });
          redirect(
            res,
            `${basePath}?tab=connect&notice=token_created&newToken=${encodeURIComponent(created.token)}`,
          );
          return;
        }

        if (method === 'POST' && subPath === '/mcp/tokens/revoke') {
          const form = await readFormBody(req);
          const id = Number(form.get('id'));
          if (Number.isInteger(id) && id > 0) await revokeMcpToken(db, id);
          redirect(res, `${basePath}?tab=connect`);
          return;
        }

        /* ------------------------------------------------ AI settings */
        if (method === 'POST' && subPath === '/ai/settings') {
          const form = await readFormBody(req);
          const current = await getAiSettings(db, defaultAiSettings(config));
          const togglePause = form.get('togglePause');
          if (togglePause === '1' || togglePause === '0') {
            const nextPaused = togglePause === '1';
            await saveAiSettings(
              db,
              {
                ...current,
                aiPaused: nextPaused,
              },
              actorId,
            );
            await recordAppEvent(db, {
              level: 'info',
              category: 'ai_guardrails_updated',
              message: `${sessionUser.name} ${nextPaused ? 'paused' : 'resumed'} all AI agents.`,
              meta: { aiPaused: nextPaused, actorEmail: sessionUser.email },
            }).catch(() => undefined);
            deps.ai?.invalidateSettings();
            redirect(res, `${basePath}?tab=ai`);
            return;
          }

          const provider = form.get('provider') === 'openrouter' ? 'openrouter' : 'gemini';
          const rawEngine = form.get('pdfEngine') ?? 'auto';
          const pdfEngine: PdfEngine = (PDF_ENGINES as string[]).includes(rawEngine)
            ? (rawEngine as PdfEngine)
            : 'auto';
          const parsedTokens = Number(form.get('maxOutputTokens'));
          const maxOutputTokens =
            Number.isInteger(parsedTokens) && parsedTokens >= 50 && parsedTokens <= 8192
              ? parsedTokens
              : config.GEMINI_MAX_OUTPUT_TOKENS;

          const parsedDaily = Number(form.get('dailyBudgetUsd'));
          const dailyBudgetUsd =
            Number.isFinite(parsedDaily) && parsedDaily >= 0 && parsedDaily <= 10_000
              ? Math.round(parsedDaily * 100) / 100
              : (current.dailyBudgetUsd ?? config.AI_DAILY_BUDGET_USD);

          const parsedMonthly = Number(form.get('monthlyBudgetUsd'));
          const monthlyBudgetUsd =
            Number.isFinite(parsedMonthly) && parsedMonthly >= 0 && parsedMonthly <= 100_000
              ? Math.round(parsedMonthly * 100) / 100
              : (current.monthlyBudgetUsd ?? config.AI_MONTHLY_BUDGET_USD);

          const parsedIdle = Number(form.get('voiceIdleSeconds'));
          const voiceIdleSeconds =
            Number.isInteger(parsedIdle) && parsedIdle >= 15 && parsedIdle <= 3600
              ? parsedIdle
              : (current.voiceIdleSeconds ?? config.VOICE_IDLE_TIMEOUT_SECONDS);

          const parsedMaxMin = Number(form.get('voiceMaxMinutes'));
          const voiceMaxMinutes =
            Number.isInteger(parsedMaxMin) && parsedMaxMin >= 1 && parsedMaxMin <= 120
              ? parsedMaxMin
              : (current.voiceMaxMinutes ?? config.VOICE_MAX_SESSION_MINUTES);

          const aiPaused = form.get('aiPaused') === '1';

          await saveAiSettings(
            db,
            {
              provider,
              textModel: (form.get('textModel') ?? '').trim(),
              visionModel: (form.get('visionModel') ?? '').trim(),
              audioModel: (form.get('audioModel') ?? '').trim(),
              maxOutputTokens,
              pdfEngine,
              dailyBudgetUsd,
              monthlyBudgetUsd,
              voiceIdleSeconds,
              voiceMaxMinutes,
              aiPaused,
            },
            actorId,
          );
          await recordAppEvent(db, {
            level: 'info',
            category: 'ai_guardrails_updated',
            message: `${sessionUser.name} updated AI guardrails (daily=$${dailyBudgetUsd}, monthly=$${monthlyBudgetUsd}, idle=${voiceIdleSeconds}s, max=${voiceMaxMinutes}m, paused=${aiPaused}).`,
            meta: {
              dailyBudgetUsd,
              monthlyBudgetUsd,
              voiceIdleSeconds,
              voiceMaxMinutes,
              aiPaused,
              actorEmail: sessionUser.email,
            },
          }).catch(() => undefined);
          deps.ai?.invalidateSettings();
          redirect(res, `${basePath}?tab=ai`);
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

export function startHttpServer(deps: HttpHandlerDeps): Promise<http.Server> {
  const server = http.createServer(createHttpHandler(deps));
  attachVoiceWebSocketServer(server, {
    config: deps.config,
    db: deps.db,
    slack: deps.slack,
    listRepo: deps.listRepo,
    ai: deps.ai,
    proofPipeline: deps.proofPipeline,
    allowUnauthenticatedPreview: deps.allowPreviewAutoLogin,
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(deps.config.PORT, '0.0.0.0', () => {
      console.info(`[http] listening on 0.0.0.0:${deps.config.PORT}`);
      resolve(server);
    });
  });
}
