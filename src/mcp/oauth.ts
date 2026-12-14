import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import {
  consumeOAuthCode,
  createOAuthClient,
  createOAuthCode,
  getOAuthClient,
  verifyMcpBearerToken,
} from '../db/repositories/oauth.js';
import type { SessionUser } from '../types/domain.js';
import {
  buildGoogleAuthorizeUrl,
  getPublicBaseUrl,
  isSecureRequest,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  serializeCookie,
  SESSION_COOKIE_NAME,
  sha256Base64Url,
  signMcpTokenPair,
  signOAuthStateCookie,
  verifyMcpJwtToken,
  verifySessionCookie,
} from '../web/auth.js';

function isValidRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

export async function authenticateMcpRequest(
  req: IncomingMessage,
  db: SqlExecutor,
  config: AppConfig,
): Promise<{ email: string; name: string; slackUserId: string | null } | null> {
  const rawAuth = String(req.headers?.authorization ?? '').trim();
  if (!rawAuth.toLowerCase().startsWith('bearer ')) return null;
  const token = rawAuth.slice(7).trim();
  if (!token) return null;

  // 1. Signed OAuth JWT access token
  const jwtUser = verifyMcpJwtToken(token, config.DASHBOARD_SECRET, 'mcp_access');
  if (jwtUser) {
    return {
      email: jwtUser.email,
      name: jwtUser.name,
      slackUserId: jwtUser.slackUserId,
    };
  }

  // 2. Personal API token stored hashed in mcp_tokens
  const dbToken = await verifyMcpBearerToken(db, token);
  if (dbToken) {
    return {
      email: dbToken.userEmail,
      name: dbToken.userEmail.split('@')[0] ?? 'Claude User',
      slackUserId: dbToken.slackUserId,
    };
  }

  return null;
}

export async function handleMcpOAuthRoutes(input: {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  url: URL;
  db: SqlExecutor;
  config: AppConfig;
  readBody: (maxBytes: number) => Promise<Buffer>;
}): Promise<boolean> {
  const { req, res, method, pathname, url, db, config, readBody } = input;
  const baseUrl = getPublicBaseUrl(req, config);

  if (
    method === 'GET' &&
    (pathname === '/.well-known/oauth-protected-resource' ||
      pathname === '/.well-known/oauth-protected-resource/mcp')
  ) {
    sendJson(res, 200, {
      resource: `${baseUrl}/mcp`,
      authorization_servers: [baseUrl],
      bearer_methods_supported: ['header'],
      scopes_supported: ['pulse'],
      resource_name: 'Project Pulse MCP',
    });
    return true;
  }

  if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
    sendJson(res, 200, {
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['pulse'],
    });
    return true;
  }

  if (method === 'POST' && pathname === '/oauth/register') {
    let body: { client_name?: unknown; redirect_uris?: unknown };
    try {
      const raw = (await readBody(32 * 1024)).toString('utf8');
      body = JSON.parse(raw) as { client_name?: unknown; redirect_uris?: unknown };
    } catch {
      sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'Invalid JSON' });
      return true;
    }

    const uris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u): u is string => typeof u === 'string' && isValidRedirectUri(u))
      : [];
    if (uris.length === 0) {
      sendJson(res, 400, {
        error: 'invalid_redirect_uri',
        error_description: 'At least one valid https or localhost redirect_uri is required.',
      });
      return true;
    }

    const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 120) : 'Claude MCP Client';
    const created = await createOAuthClient(db, { clientName, redirectUris: uris });
    sendJson(res, 201, {
      client_id: created.clientId,
      client_name: created.clientName,
      redirect_uris: created.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    return true;
  }

  if (method === 'GET' && pathname === '/oauth/authorize') {
    const clientId = url.searchParams.get('client_id')?.trim() ?? '';
    const redirectUri = url.searchParams.get('redirect_uri')?.trim() ?? '';
    const responseType = url.searchParams.get('response_type')?.trim() ?? '';
    const codeChallenge = url.searchParams.get('code_challenge')?.trim() ?? '';
    const challengeMethod = url.searchParams.get('code_challenge_method')?.trim() ?? 'S256';
    const state = url.searchParams.get('state')?.trim() ?? '';
    const scope = url.searchParams.get('scope')?.trim() ?? 'pulse';

    if (responseType !== 'code' || !clientId || !redirectUri || !codeChallenge || challengeMethod !== 'S256') {
      sendJson(res, 400, {
        error: 'invalid_request',
        error_description: 'Requires response_type=code, client_id, redirect_uri, and PKCE S256 code_challenge.',
      });
      return true;
    }

    const client = await getOAuthClient(db, clientId);
    if (!client || !client.redirectUris.includes(redirectUri)) {
      sendJson(res, 400, {
        error: 'invalid_client',
        error_description: 'Unknown client_id or unregistered redirect_uri.',
      });
      return true;
    }

    const cookies = parseCookies(req);
    const existingSession: SessionUser | null = verifySessionCookie(
      cookies[SESSION_COOKIE_NAME],
      config.DASHBOARD_SECRET,
    );

    if (existingSession) {
      const authCode = await createOAuthCode(db, {
        clientId,
        redirectUri,
        codeChallenge,
        userEmail: existingSession.email,
        userName: existingSession.name,
        slackUserId: existingSession.slackUserId ?? null,
        scope,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      });
      const target = new URL(redirectUri);
      target.searchParams.set('code', authCode);
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
      sendJson(res, 503, {
        error: 'temporarily_unavailable',
        error_description: 'Google OAuth is not configured on this server yet.',
      });
      return true;
    }

    const nonce = crypto.randomBytes(16).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const stateCookie = signOAuthStateCookie(config.DASHBOARD_SECRET, {
      nonce,
      codeVerifier,
      nextPath: '/app?tab=connect',
      mcp: {
        clientId,
        redirectUri,
        codeChallenge,
        state,
        scope,
      },
    });
    const googleUrl = buildGoogleAuthorizeUrl({
      clientId: config.GOOGLE_CLIENT_ID,
      redirectUri: `${baseUrl}/auth/google/callback`,
      state: nonce,
      codeChallenge: sha256Base64Url(codeVerifier),
    });

    res.setHeader(
      'Set-Cookie',
      serializeCookie(OAUTH_STATE_COOKIE_NAME, stateCookie, {
        maxAgeSec: 600,
        secure: isSecureRequest(req, config),
      }),
    );
    res.writeHead(302, { Location: googleUrl, 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }

  if (method === 'POST' && pathname === '/oauth/token') {
    const raw = (await readBody(32 * 1024)).toString('utf8');
    const contentType = String(req.headers?.['content-type'] ?? '');
    const params = contentType.includes('application/json')
      ? new URLSearchParams(
          Object.entries(JSON.parse(raw || '{}') as Record<string, string>),
        )
      : new URLSearchParams(raw);

    const grantType = params.get('grant_type') ?? '';

    if (grantType === 'refresh_token') {
      const rt = params.get('refresh_token') ?? '';
      const verified = verifyMcpJwtToken(rt, config.DASHBOARD_SECRET, 'mcp_refresh');
      if (!verified) {
        sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' });
        return true;
      }
      const pair = signMcpTokenPair(config.DASHBOARD_SECRET, {
        email: verified.email,
        name: verified.name,
        slackUserId: verified.slackUserId,
        clientId: verified.clientId,
      });
      sendJson(res, 200, {
        access_token: pair.accessToken,
        token_type: 'Bearer',
        expires_in: pair.expiresInSec,
        refresh_token: pair.refreshToken,
        scope: 'pulse',
      });
      return true;
    }

    if (grantType !== 'authorization_code') {
      sendJson(res, 400, { error: 'unsupported_grant_type' });
      return true;
    }

    const code = params.get('code') ?? '';
    const clientId = params.get('client_id') ?? '';
    const redirectUri = params.get('redirect_uri') ?? '';
    const codeVerifier = params.get('code_verifier') ?? '';

    const consumed = code ? await consumeOAuthCode(db, code) : null;
    if (!consumed) {
      sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired authorization code' });
      return true;
    }
    if (consumed.clientId !== clientId || consumed.redirectUri !== redirectUri) {
      sendJson(res, 400, { error: 'invalid_grant', error_description: 'client_id or redirect_uri mismatch' });
      return true;
    }
    if (!codeVerifier || sha256Base64Url(codeVerifier) !== consumed.codeChallenge) {
      sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE code_verifier mismatch' });
      return true;
    }

    const pair = signMcpTokenPair(config.DASHBOARD_SECRET, {
      email: consumed.userEmail,
      name: consumed.userName,
      slackUserId: consumed.slackUserId,
      clientId: consumed.clientId,
    });
    sendJson(res, 200, {
      access_token: pair.accessToken,
      token_type: 'Bearer',
      expires_in: pair.expiresInSec,
      refresh_token: pair.refreshToken,
      scope: consumed.scope ?? 'pulse',
    });
    return true;
  }

  return false;
}
