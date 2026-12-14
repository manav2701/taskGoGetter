import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import type { ProofPipeline } from '../proof/pipeline.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import { executePulseTool, PULSE_TOOLS } from '../tools/pulse-tools.js';
import { getPublicBaseUrl } from '../web/auth.js';
import { authenticateMcpRequest } from './oauth.js';

const MCP_PROTOCOL = '2025-06-18';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function rpcOk(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcErr(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

export async function handleMcpHttp(input: {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  db: SqlExecutor;
  config: AppConfig;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai?: AiRouter;
  proofPipeline?: ProofPipeline;
  readBody: (maxBytes: number) => Promise<Buffer>;
}): Promise<void> {
  const { req, res, method, db, config } = input;
  const baseUrl = getPublicBaseUrl(req, config);

  const actor = await authenticateMcpRequest(req, db, config);
  if (!actor) {
    res.setHeader(
      'WWW-Authenticate',
      `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
    );
    sendJson(res, 401, {
      error: 'unauthorized',
      error_description: 'Sign in with Google via OAuth or pass a Pulse MCP Bearer token.',
    });
    return;
  }

  if (method === 'GET') {
    // Streamable HTTP SSE probe: return 405 cleanly if no SSE stream is needed, or JSON info.
    res.writeHead(405, { Allow: 'POST, DELETE' });
    res.end();
    return;
  }

  if (method === 'DELETE') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (method !== 'POST') {
    res.writeHead(405, { Allow: 'POST, DELETE' });
    res.end();
    return;
  }

  let body: JsonRpcRequest;
  try {
    const raw = (await input.readBody(512 * 1024)).toString('utf8');
    body = JSON.parse(raw) as JsonRpcRequest;
  } catch (error) {
    sendJson(
      res,
      400,
      rpcErr(null, -32700, `Parse error: ${error instanceof Error ? error.message : String(error)}`),
    );
    return;
  }

  if (body.jsonrpc !== undefined && body.jsonrpc !== '2.0') {
    sendJson(res, 400, rpcErr(body.id, -32600, 'jsonrpc must be "2.0"'));
    return;
  }

  const rpcMethod = body.method ?? '';
  if (body.id === undefined && rpcMethod.startsWith('notifications/')) {
    res.writeHead(202);
    res.end();
    return;
  }

  switch (rpcMethod) {
    case 'initialize':
      sendJson(
        res,
        200,
        rpcOk(body.id, {
          protocolVersion: MCP_PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'project-pulse', version: '2.0.0' },
          instructions:
            'Project Pulse task command center for FCB Academy UAE, Esquire, and Fracture. ' +
            'Use assign_and_elaborate_tasks to delegate and expand brief requests into concrete deliverables, ' +
            'get_calendar_schedule or list_tasks to inspect delegated work, send_task_reminder to nudge owners in Slack, ' +
            'and submit_task_proof or review_proof to verify completion.',
        }),
      );
      return;

    case 'ping':
      sendJson(res, 200, rpcOk(body.id, {}));
      return;

    case 'tools/list':
      sendJson(res, 200, rpcOk(body.id, { tools: PULSE_TOOLS }));
      return;

    case 'resources/list':
      sendJson(res, 200, rpcOk(body.id, { resources: [] }));
      return;

    case 'prompts/list':
      sendJson(res, 200, rpcOk(body.id, { prompts: [] }));
      return;

    case 'tools/call': {
      const params = body.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};

      try {
        const result = await executePulseTool(
          {
            config,
            db,
            slack: input.slack,
            listRepo: input.listRepo,
            ai: input.ai,
            proofPipeline: input.proofPipeline,
            actorEmail: actor.email,
            actorName: actor.name,
            actorSlackId: actor.slackUserId,
          },
          toolName,
          toolArgs,
        );
        sendJson(
          res,
          200,
          rpcOk(body.id, {
            content: [
              { type: 'text', text: result.prose },
              { type: 'text', text: JSON.stringify(result.data, null, 2) },
            ],
          }),
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        sendJson(
          res,
          200,
          rpcOk(body.id, {
            content: [{ type: 'text', text: msg }],
            isError: true,
          }),
        );
      }
      return;
    }

    default:
      sendJson(res, 200, rpcErr(body.id, -32601, `Unknown method: ${rpcMethod}`));
  }
}
