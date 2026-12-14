import crypto from 'node:crypto';
import type { SqlExecutor } from '../pool.js';

export interface OAuthClientRecord {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
}

export interface OAuthCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  userEmail: string;
  userName: string;
  slackUserId: string | null;
  scope: string | null;
  expiresAt: Date;
}

export interface McpTokenRecord {
  id: number;
  label: string;
  userEmail: string;
  slackUserId: string | null;
  tokenPrefix: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export async function createOAuthClient(
  db: SqlExecutor,
  input: { clientName?: string | null; redirectUris: string[] },
): Promise<OAuthClientRecord> {
  const clientId = `pulse_${crypto.randomBytes(16).toString('hex')}`;
  await db.query(
    `INSERT INTO oauth_clients (client_id, client_name, redirect_uris)
     VALUES ($1, $2, $3::jsonb)`,
    [clientId, input.clientName ?? null, JSON.stringify(input.redirectUris)],
  );
  return {
    clientId,
    clientName: input.clientName ?? null,
    redirectUris: input.redirectUris,
  };
}

export async function getOAuthClient(
  db: SqlExecutor,
  clientId: string,
): Promise<OAuthClientRecord | null> {
  const res = await db.query<{
    client_id: string;
    client_name: string | null;
    redirect_uris: unknown;
  }>(`SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = $1`, [
    clientId,
  ]);
  const row = res.rows[0];
  if (!row) return null;
  const uris = Array.isArray(row.redirect_uris)
    ? row.redirect_uris.filter((u): u is string => typeof u === 'string')
    : typeof row.redirect_uris === 'string'
      ? (JSON.parse(row.redirect_uris) as string[])
      : [];
  return { clientId: row.client_id, clientName: row.client_name, redirectUris: uris };
}

export async function createOAuthCode(
  db: SqlExecutor,
  input: OAuthCodeRecord,
): Promise<string> {
  const rawCode = crypto.randomBytes(24).toString('base64url');
  const codeHash = sha256Hex(rawCode);
  await db.query(
    `INSERT INTO oauth_codes (
      code_hash, client_id, redirect_uri, code_challenge,
      user_email, user_name, slack_user_id, scope, expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      codeHash,
      input.clientId,
      input.redirectUri,
      input.codeChallenge,
      input.userEmail,
      input.userName,
      input.slackUserId,
      input.scope,
      input.expiresAt,
    ],
  );
  return rawCode;
}

export async function consumeOAuthCode(
  db: SqlExecutor,
  rawCode: string,
): Promise<OAuthCodeRecord | null> {
  const codeHash = sha256Hex(rawCode);
  const res = await db.query<{
    client_id: string;
    redirect_uri: string;
    code_challenge: string;
    user_email: string;
    user_name: string;
    slack_user_id: string | null;
    scope: string | null;
    expires_at: Date | string;
  }>(
    `UPDATE oauth_codes
     SET consumed_at = NOW()
     WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
     RETURNING client_id, redirect_uri, code_challenge, user_email, user_name, slack_user_id, scope, expires_at`,
    [codeHash],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    clientId: r.client_id,
    redirectUri: r.redirect_uri,
    codeChallenge: r.code_challenge,
    userEmail: r.user_email,
    userName: r.user_name,
    slackUserId: r.slack_user_id,
    scope: r.scope,
    expiresAt: new Date(r.expires_at),
  };
}

export async function createMcpToken(
  db: SqlExecutor,
  input: { label: string; userEmail: string; slackUserId?: string | null },
): Promise<{ token: string; record: McpTokenRecord }> {
  const rawToken = `pulse_mcp_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenHash = sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 16);

  const res = await db.query<{
    id: number | string;
    label: string;
    user_email: string;
    slack_user_id: string | null;
    token_prefix: string;
    last_used_at: Date | string | null;
    revoked_at: Date | string | null;
    created_at: Date | string;
  }>(
    `INSERT INTO mcp_tokens (label, user_email, slack_user_id, token_hash, token_prefix)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, label, user_email, slack_user_id, token_prefix, last_used_at, revoked_at, created_at`,
    [input.label.trim() || 'Claude', input.userEmail, input.slackUserId ?? null, tokenHash, tokenPrefix],
  );
  const r = res.rows[0]!;
  return {
    token: rawToken,
    record: {
      id: Number(r.id),
      label: r.label,
      userEmail: r.user_email,
      slackUserId: r.slack_user_id,
      tokenPrefix: r.token_prefix,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(r.created_at),
    },
  };
}

export async function listMcpTokens(db: SqlExecutor, userEmail?: string): Promise<McpTokenRecord[]> {
  const res = userEmail
    ? await db.query<{
        id: number | string;
        label: string;
        user_email: string;
        slack_user_id: string | null;
        token_prefix: string;
        last_used_at: Date | string | null;
        revoked_at: Date | string | null;
        created_at: Date | string;
      }>(
        `SELECT id, label, user_email, slack_user_id, token_prefix, last_used_at, revoked_at, created_at
         FROM mcp_tokens
         WHERE LOWER(user_email) = LOWER($1) AND revoked_at IS NULL
         ORDER BY created_at DESC`,
        [userEmail],
      )
    : await db.query<{
        id: number | string;
        label: string;
        user_email: string;
        slack_user_id: string | null;
        token_prefix: string;
        last_used_at: Date | string | null;
        revoked_at: Date | string | null;
        created_at: Date | string;
      }>(
        `SELECT id, label, user_email, slack_user_id, token_prefix, last_used_at, revoked_at, created_at
         FROM mcp_tokens
         WHERE revoked_at IS NULL
         ORDER BY created_at DESC`,
      );
  return res.rows.map((r) => ({
    id: Number(r.id),
    label: r.label,
    userEmail: r.user_email,
    slackUserId: r.slack_user_id,
    tokenPrefix: r.token_prefix,
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
    revokedAt: r.revoked_at ? new Date(r.revoked_at) : null,
    createdAt: new Date(r.created_at),
  }));
}

export async function revokeMcpToken(db: SqlExecutor, id: number): Promise<void> {
  await db.query(`UPDATE mcp_tokens SET revoked_at = NOW() WHERE id = $1`, [id]);
}

export async function verifyMcpBearerToken(
  db: SqlExecutor,
  rawToken: string,
): Promise<{ userEmail: string; slackUserId: string | null } | null> {
  const tokenHash = sha256Hex(rawToken);
  const res = await db.query<{
    id: number | string;
    user_email: string;
    slack_user_id: string | null;
  }>(
    `UPDATE mcp_tokens SET last_used_at = NOW()
     WHERE token_hash = $1 AND revoked_at IS NULL
     RETURNING id, user_email, slack_user_id`,
    [tokenHash],
  );
  const r = res.rows[0];
  if (!r) return null;
  return { userEmail: r.user_email, slackUserId: r.slack_user_id };
}
