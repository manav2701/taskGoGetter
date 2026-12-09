import crypto from 'node:crypto';
import type { AppConfig } from '../config/env.js';

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per Pulse Plan Section 11

interface DashboardTokenPayload {
  sub: 'dashboard';
  iat: number;
  exp: number;
  /** Slack user the link was issued to, so who assigned what can be recorded. */
  uid?: string;
}

export function signDashboardToken(
  secret: string,
  options?: { issuedAt?: Date; ttlMs?: number; userId?: string },
): string {
  const iat = (options?.issuedAt ?? new Date()).getTime();
  const exp = iat + (options?.ttlMs ?? TOKEN_TTL_MS);
  const payload: DashboardTokenPayload = { sub: 'dashboard', iat, exp };
  if (options?.userId) payload.uid = options.userId;
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function verifyDashboardToken(
  token: string,
  secret: string,
  now = new Date(),
): { valid: true; payload: DashboardTokenPayload } | { valid: false; reason: string } {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Malformed token' };
  }

  const [payloadB64, sigB64] = parts as [string, string];
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'Invalid signature' };
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as Partial<DashboardTokenPayload>;
    if (
      parsed.sub !== 'dashboard' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number'
    ) {
      return { valid: false, reason: 'Invalid claims' };
    }
    if (parsed.uid !== undefined && typeof parsed.uid !== 'string') {
      return { valid: false, reason: 'Invalid claims' };
    }
    if (now.getTime() > parsed.exp) {
      return { valid: false, reason: 'Token expired' };
    }
    return {
      valid: true,
      payload: parsed as DashboardTokenPayload,
    };
  } catch {
    return { valid: false, reason: 'Corrupt token payload' };
  }
}

export function createSignedDashboardUrl(
  config: Pick<AppConfig, 'BASE_URL' | 'DASHBOARD_SECRET'>,
  options?: { issuedAt?: Date; ttlMs?: number; userId?: string },
): string | null {
  if (!config.BASE_URL) return null;
  const base = config.BASE_URL.replace(/\/+$/, '');
  const token = signDashboardToken(config.DASHBOARD_SECRET, options);
  return `${base}/d/${token}`;
}

/**
 * Compares an entered access code with the configured one without leaking, through
 * timing, how much of it was right. Both sides are hashed first so the comparison is
 * always between equal-length values.
 */
export function accessCodeMatches(entered: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(entered, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}
