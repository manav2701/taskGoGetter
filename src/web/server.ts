import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AiRouter } from '../ai/router.js';
import { PDF_ENGINES, type PdfEngine } from '../ai/types.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { setPersonOnLeaveUntil } from '../db/repositories/people.js';
import { saveAiSettings } from '../db/repositories/settings.js';
import { getLatestSweepRun } from '../db/repositories/telemetry.js';
import { isValidIsoDate } from '../engine/dates.js';
import { approveSubmittedProof, sendBackSubmittedProof } from '../proof/review-actions.js';
import type { SocketHealthState } from '../slack/app.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import { verifyDashboardToken } from './auth.js';
import { renderAuditCsv, renderDashboardHtml, type DashboardTab } from './dashboard.js';

const VALID_TABS = new Set<DashboardTab>([
  'board',
  'review',
  'history',
  'audit',
  'people',
  'health',
  'ai',
]);

function sendSecurityHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  sendSecurityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function redirect(res: ServerResponse, location: string): void {
  sendSecurityHeaders(res);
  res.writeHead(303, { Location: location });
  res.end();
}

async function readFormBody(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > 32 * 1024) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return new URLSearchParams(text);
}

export function createHttpHandler(deps: {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  socketHealth?: SocketHealthState;
}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;

      if (method === 'GET' && pathname === '/healthz') {
        try {
          await deps.db.query('SELECT 1');
          const latestSweep = await getLatestSweepRun(deps.db);
          sendSecurityHeaders(res);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              status: 'ok',
              dryRun: deps.config.DRY_RUN,
              socketConnected: deps.socketHealth?.connected ?? null,
              lastSweepAt: latestSweep?.startedAt?.toISOString() ?? null,
              lastSweepStatus: latestSweep?.status ?? null,
            }),
          );
        } catch (error) {
          sendSecurityHeaders(res);
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              status: 'error',
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
        return;
      }

      const dashMatch = pathname.match(/^\/d\/([^/]+)(\/.*)?$/);
      if (dashMatch) {
        const token = decodeURIComponent(dashMatch[1]!);
        const subPath = dashMatch[2] ?? '';
        const auth = verifyDashboardToken(token, deps.config.DASHBOARD_SECRET);

        if (!auth.valid) {
          sendHtml(
            res,
            403,
            `<!doctype html><html><body style="font-family:sans-serif;padding:40px"><h2>Link invalid or expired</h2><p>${auth.reason}. Request a fresh link in Slack with <code>/pulse dashboard</code>.</p></body></html>`,
          );
          return;
        }

        const basePath = `/d/${encodeURIComponent(token)}`;

        if (method === 'GET' && (subPath === '' || subPath === '/')) {
          const rawTab = url.searchParams.get('tab') ?? 'board';
          const tab: DashboardTab = VALID_TABS.has(rawTab as DashboardTab)
            ? (rawTab as DashboardTab)
            : 'board';
          const html = await renderDashboardHtml({
            config: deps.config,
            db: deps.db,
            token,
            tab,
            query: url.searchParams,
            ai: deps.ai,
            socketHealth: deps.socketHealth,
          });
          sendHtml(res, 200, html);
          return;
        }

        if (method === 'GET' && subPath === '/audit.csv') {
          const csv = await renderAuditCsv(deps.db);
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
              db: deps.db,
              slack: deps.slack,
              listRepo: deps.listRepo,
              proofId,
              reviewerSlackId: deps.config.PULSE_MANAGER_ID,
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
              db: deps.db,
              slack: deps.slack,
              listRepo: deps.listRepo,
              proofId,
              reviewerSlackId: deps.config.PULSE_MANAGER_ID,
              note,
            });
          }
          redirect(res, `${basePath}?tab=review`);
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
              : deps.config.GEMINI_MAX_OUTPUT_TOKENS;

          await saveAiSettings(
            deps.db,
            {
              provider,
              // Empty string is meaningful: it means "auto-pick the cheapest capable model".
              textModel: (form.get('textModel') ?? '').trim(),
              visionModel: (form.get('visionModel') ?? '').trim(),
              maxOutputTokens,
              pdfEngine,
            },
            deps.config.PULSE_MANAGER_ID,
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
              await setPersonOnLeaveUntil(deps.db, userId, null);
            } else if (isValidIsoDate(untilDate)) {
              await setPersonOnLeaveUntil(deps.db, userId, untilDate);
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
