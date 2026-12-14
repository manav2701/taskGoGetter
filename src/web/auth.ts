import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AppConfig } from '../config/env.js';
import type { SessionUser } from '../types/domain.js';

export const SESSION_COOKIE_NAME = 'pulse_session';
export const OAUTH_STATE_COOKIE_NAME = 'pulse_oauth_state';

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MCP_ACCESS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface DashboardTokenPayload {
  sub: 'dashboard';
  iat: number;
  exp: number;
  uid?: string;
}

interface SessionPayload {
  sub: 'session';
  iat: number;
  exp: number;
  user: SessionUser;
}

export interface PendingMcpAuthorize {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scope?: string;
}

export interface OAuthStatePayload {
  sub: 'oauth_state';
  iat: number;
  exp: number;
  nonce: string;
  codeVerifier: string;
  nextPath: string;
  mcp?: PendingMcpAuthorize;
}

interface McpJwtPayload {
  sub: 'mcp_access' | 'mcp_refresh';
  iat: number;
  exp: number;
  email: string;
  name: string;
  slackUserId: string | null;
  clientId: string;
}

function hmacSign(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

function signObject(payload: object, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = hmacSign(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

function verifyObject<T>(
  token: string,
  secret: string,
  now = new Date(),
): { valid: true; payload: T } | { valid: false; reason: string } {
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'Malformed token' };
  const [payloadB64, sigB64] = parts as [string, string];
  const expectedSig = hmacSign(payloadB64, secret);

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'Invalid signature' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as T & {
      exp?: unknown;
      iat?: unknown;
    };
    if (typeof parsed.exp !== 'number' || typeof parsed.iat !== 'number') {
      return { valid: false, reason: 'Invalid claims' };
    }
    if (now.getTime() > parsed.exp) {
      return { valid: false, reason: 'Token expired' };
    }
    return { valid: true, payload: parsed };
  } catch {
    return { valid: false, reason: 'Corrupt token payload' };
  }
}

export function signDashboardToken(
  secret: string,
  options?: { issuedAt?: Date; ttlMs?: number; userId?: string },
): string {
  const iat = (options?.issuedAt ?? new Date()).getTime();
  const exp = iat + (options?.ttlMs ?? TOKEN_TTL_MS);
  const payload: DashboardTokenPayload = { sub: 'dashboard', iat, exp };
  if (options?.userId) payload.uid = options.userId;
  return signObject(payload, secret);
}

export function verifyDashboardToken(
  token: string,
  secret: string,
  now = new Date(),
): { valid: true; payload: DashboardTokenPayload } | { valid: false; reason: string } {
  const res = verifyObject<Partial<DashboardTokenPayload>>(token, secret, now);
  if (!res.valid) return res;
  if (
    res.payload.sub !== 'dashboard' ||
    (res.payload.uid !== undefined && typeof res.payload.uid !== 'string')
  ) {
    return { valid: false, reason: 'Invalid claims' };
  }
  return { valid: true, payload: res.payload as DashboardTokenPayload };
}

export function createSignedDashboardUrl(
  config: Pick<AppConfig, 'BASE_URL' | 'DASHBOARD_SECRET'>,
  options?: { issuedAt?: Date; ttlMs?: number; userId?: string },
): string | null {
  if (!config.BASE_URL) return null;
  const base = config.BASE_URL.replace(/\/+$/, '');
  if (options?.issuedAt || options?.ttlMs) {
    const token = signDashboardToken(config.DASHBOARD_SECRET, options);
    return `${base}/d/${token}`;
  }
  return `${base}/app`;
}

export function signSessionCookie(
  secret: string,
  user: SessionUser,
  now = new Date(),
): string {
  const iat = now.getTime();
  const payload: SessionPayload = {
    sub: 'session',
    iat,
    exp: iat + SESSION_TTL_MS,
    user,
  };
  return signObject(payload, secret);
}

export function verifySessionCookie(
  cookieVal: string | undefined,
  secret: string,
  now = new Date(),
): SessionUser | null {
  if (!cookieVal) return null;
  const res = verifyObject<Partial<SessionPayload>>(cookieVal, secret, now);
  if (!res.valid || res.payload.sub !== 'session' || !res.payload.user?.email) {
    return null;
  }
  return res.payload.user;
}

export function signOAuthStateCookie(
  secret: string,
  input: {
    nonce: string;
    codeVerifier: string;
    nextPath: string;
    mcp?: PendingMcpAuthorize;
  },
  now = new Date(),
): string {
  const iat = now.getTime();
  const payload: OAuthStatePayload = {
    sub: 'oauth_state',
    iat,
    exp: iat + STATE_TTL_MS,
    nonce: input.nonce,
    codeVerifier: input.codeVerifier,
    nextPath: input.nextPath,
    ...(input.mcp ? { mcp: input.mcp } : {}),
  };
  return signObject(payload, secret);
}

export function verifyOAuthStateCookie(
  cookieVal: string | undefined,
  secret: string,
  now = new Date(),
): OAuthStatePayload | null {
  if (!cookieVal) return null;
  const res = verifyObject<Partial<OAuthStatePayload>>(cookieVal, secret, now);
  if (
    !res.valid ||
    res.payload.sub !== 'oauth_state' ||
    !res.payload.nonce ||
    !res.payload.codeVerifier
  ) {
    return null;
  }
  return res.payload as OAuthStatePayload;
}

export function signMcpTokenPair(
  secret: string,
  input: { email: string; name: string; slackUserId: string | null; clientId: string },
  now = new Date(),
): { accessToken: string; refreshToken: string; expiresInSec: number } {
  const iat = now.getTime();
  const accessPayload: McpJwtPayload = {
    sub: 'mcp_access',
    iat,
    exp: iat + MCP_ACCESS_TTL_MS,
    email: input.email,
    name: input.name,
    slackUserId: input.slackUserId,
    clientId: input.clientId,
  };
  const refreshPayload: McpJwtPayload = {
    sub: 'mcp_refresh',
    iat,
    exp: iat + 90 * 24 * 60 * 60 * 1000,
    email: input.email,
    name: input.name,
    slackUserId: input.slackUserId,
    clientId: input.clientId,
  };
  return {
    accessToken: signObject(accessPayload, secret),
    refreshToken: signObject(refreshPayload, secret),
    expiresInSec: Math.floor(MCP_ACCESS_TTL_MS / 1000),
  };
}

export function verifyMcpJwtToken(
  token: string,
  secret: string,
  expectedSub: 'mcp_access' | 'mcp_refresh',
  now = new Date(),
): McpJwtPayload | null {
  const res = verifyObject<Partial<McpJwtPayload>>(token, secret, now);
  if (!res.valid || res.payload.sub !== expectedSub || !res.payload.email) {
    return null;
  }
  return res.payload as McpJwtPayload;
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const raw = req.headers?.cookie;
  const header = Array.isArray(raw) ? raw.join('; ') : (raw ?? '');
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function isSecureRequest(req: IncomingMessage, config: Pick<AppConfig, 'BASE_URL'>): boolean {
  const proto = String(req.headers?.['x-forwarded-proto'] ?? '').toLowerCase();
  if (proto.includes('https')) return true;
  if (config.BASE_URL?.startsWith('https://')) return true;
  return false;
}

export function serializeCookie(
  name: string,
  value: string,
  options: { maxAgeSec?: number; secure?: boolean; path?: string; httpOnly?: boolean } = {},
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? '/'}`,
    'SameSite=Lax',
  ];
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  if (options.maxAgeSec !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSec))}`);
  return parts.join('; ');
}

export function getPublicBaseUrl(req: IncomingMessage, config: Pick<AppConfig, 'BASE_URL'>): string {
  if (config.BASE_URL) return config.BASE_URL.replace(/\/+$/, '');
  const host = String(req.headers?.host || 'localhost:3000');
  const proto = isSecureRequest(req, config) ? 'https' : 'http';
  return `${proto}://${host}`;
}

export function isEmailAllowed(
  email: string,
  emailVerified: boolean,
  config: Pick<AppConfig, 'allowedEmailDomains' | 'allowedEmails'>,
): boolean {
  if (!emailVerified) return false;
  const clean = email.trim().toLowerCase();
  const atIdx = clean.lastIndexOf('@');
  if (atIdx <= 0) return false;
  const domain = clean.slice(atIdx + 1);
  if (config.allowedEmails.includes(clean)) return true;
  if (config.allowedEmailDomains.includes(domain)) return true;
  return false;
}

export function sha256Base64Url(input: string): string {
  return crypto.createHash('sha256').update(input, 'ascii').digest('base64url');
}

export function buildGoogleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export interface GoogleProfile {
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
}

export async function exchangeGoogleCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleProfile> {
  const fetchFn = input.fetchImpl ?? fetch;
  const tokenRes = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: input.code,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
      grant_type: 'authorization_code',
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Google token exchange failed (${tokenRes.status}): ${errText.slice(0, 200)}`);
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    throw new Error('Google token exchange returned no access_token');
  }

  const userRes = await fetchFn('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  if (!userRes.ok) {
    throw new Error(`Google userinfo fetch failed (${userRes.status})`);
  }

  const profile = (await userRes.json()) as {
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };
  if (!profile.email) {
    throw new Error('Google profile did not include an email address');
  }
  return {
    email: profile.email.trim().toLowerCase(),
    emailVerified: Boolean(profile.email_verified),
    name: (profile.name ?? profile.email.split('@')[0] ?? 'User').trim(),
    picture: profile.picture ?? null,
  };
}

export function accessCodeMatches(entered: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(entered, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}
