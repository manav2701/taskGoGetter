import type { SqlExecutor } from '../db/pool.js';
import { normalizeCompanyName } from '../db/repositories/contacts.js';
import { upsertPeople, type UpsertPersonInput } from '../db/repositories/people.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import type { SlackCustomFieldValue } from '../types/domain.js';
import type { PulseSlackClient } from './client.js';

export const SLACK_ROSTER_SYNC_KEY = 'slack_roster_sync';

export interface SlackRosterSyncStatus {
  syncedAt: string | null;
  syncedCount: number;
  profilesEnrichedCount: number;
  missingScopes: string[];
  error: string | null;
}

function isMissingScopeError(err: unknown): { missing: boolean; needed?: string } {
  if (!err || typeof err !== 'object') return { missing: false };
  const anyErr = err as { data?: { error?: unknown; needed?: unknown }; message?: unknown };
  const code = typeof anyErr.data?.error === 'string' ? anyErr.data.error : '';
  const msg = typeof anyErr.message === 'string' ? anyErr.message : '';
  if (code === 'missing_scope' || /missing_scope/i.test(msg)) {
    const needed = typeof anyErr.data?.needed === 'string' ? anyErr.data.needed : undefined;
    return { missing: true, needed };
  }
  return { missing: false };
}

function inferCompaniesFromProfile(parts: Array<string | null | undefined>): string[] {
  const haystack = parts.filter(Boolean).join(' | ').toLowerCase();
  if (!haystack) return [];
  const matched = new Set<string>();
  if (
    haystack.includes('fcb') ||
    haystack.includes('academy') ||
    haystack.includes('fcpathway')
  ) {
    matched.add('FCB Academy UAE');
  }
  if (haystack.includes('esqyre') || haystack.includes('esquire')) {
    matched.add('Esqyre');
  }
  if (haystack.includes('fractur') || haystack.includes('fracture')) {
    matched.add('Fractur');
  }
  return Array.from(matched);
}

function pickCustomField(
  fields: Record<string, SlackCustomFieldValue>,
  labelPattern: RegExp,
): string | null {
  for (const entry of Object.values(fields)) {
    if (labelPattern.test(entry.label) && entry.value.trim()) {
      return entry.value.trim();
    }
  }
  return null;
}

export async function getSlackRosterSyncStatus(
  db: SqlExecutor,
): Promise<SlackRosterSyncStatus> {
  try {
    const res = await db.query<{ value: unknown }>(
      `SELECT value FROM app_settings WHERE key = $1`,
      [SLACK_ROSTER_SYNC_KEY],
    );
    const raw = res.rows[0]?.value;
    if (!raw) {
      return {
        syncedAt: null,
        syncedCount: 0,
        profilesEnrichedCount: 0,
        missingScopes: [],
        error: null,
      };
    }
    const obj = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<SlackRosterSyncStatus>;
    return {
      syncedAt: typeof obj.syncedAt === 'string' ? obj.syncedAt : null,
      syncedCount: Number(obj.syncedCount ?? 0),
      profilesEnrichedCount: Number(obj.profilesEnrichedCount ?? 0),
      missingScopes: Array.isArray(obj.missingScopes)
        ? obj.missingScopes.filter((s): s is string => typeof s === 'string')
        : [],
      error: typeof obj.error === 'string' ? obj.error : null,
    };
  } catch {
    return {
      syncedAt: null,
      syncedCount: 0,
      profilesEnrichedCount: 0,
      missingScopes: [],
      error: null,
    };
  }
}

async function saveSlackRosterSyncStatus(
  db: SqlExecutor,
  status: SlackRosterSyncStatus,
): Promise<void> {
  await db.query(
    `INSERT INTO app_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2::jsonb, 'system', NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_at = NOW()`,
    [SLACK_ROSTER_SYNC_KEY, JSON.stringify(status)],
  );
}

async function mapPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<void>,
): Promise<void> {
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
}

/**
 * Pulls the full Slack workspace roster (basic identity via `users.list`, plus rich
 * custom profile fields via `team.profile.get` and `users.profile.get` when
 * `users.profile:read` is granted) and stores it in Postgres `people`.
 */
export async function syncWorkspaceRoster(input: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  defaultTz: string;
  now?: Date;
}): Promise<SlackRosterSyncStatus> {
  const { db, slack, defaultTz } = input;
  const now = input.now ?? new Date();
  const missingScopes = new Set<string>();

  try {
    // 1. Optional: fetch workspace custom profile field definitions once (avoids include_labels rate limit)
    const fieldLabelMap = new Map<string, string>();
    let canReadRichProfile =
      typeof (slack.web as { users?: { profile?: { get?: unknown } } }).users?.profile?.get ===
      'function';

    if (
      canReadRichProfile &&
      typeof (slack.web as { team?: { profile?: { get?: unknown } } }).team?.profile?.get ===
        'function'
    ) {
      try {
        const teamProfileRes = await slack.withRateLimitRetry('team.profile.get', () =>
          slack.web.team.profile.get({}),
        );
        const defs = teamProfileRes.profile?.fields ?? [];
        for (const f of defs) {
          if (f.id && f.label) fieldLabelMap.set(f.id, f.label);
        }
      } catch (err) {
        const ms = isMissingScopeError(err);
        if (ms.missing) {
          missingScopes.add(ms.needed || 'users.profile:read');
          canReadRichProfile = false;
        }
      }
    }

    // 2. Page through all workspace users via users.list
    type SlackMember = NonNullable<
      Awaited<ReturnType<typeof slack.web.users.list>>['members']
    >[number];
    const rawMembers: SlackMember[] = [];

    let cursor: string | undefined;
    do {
      const res = await slack.withRateLimitRetry('users.list', () =>
        slack.web.users.list({ cursor, limit: 200 }),
      );
      for (const u of res.members ?? []) {
        if (!u.id || u.is_bot || u.is_app_user || u.is_workflow_bot || u.id === 'USLACKBOT') {
          continue;
        }
        rawMembers.push(u);
      }
      const next = res.response_metadata?.next_cursor?.trim();
      cursor = next && next.length > 0 ? next : undefined;
    } while (cursor);

    // 3. Optionally fetch full custom fields per active human member
    const extraProfiles = new Map<
      string,
      NonNullable<Awaited<ReturnType<typeof slack.web.users.profile.get>>['profile']>
    >();

    if (canReadRichProfile) {
      const activeMembers = rawMembers.filter((m) => !m.deleted && m.id);
      let richScopeAborted = false;
      const useIncludeLabels = fieldLabelMap.size === 0;

      await mapPool(activeMembers, 3, async (m) => {
        if (richScopeAborted || !m.id) return;
        try {
          const profRes = await slack.withRateLimitRetry('users.profile.get', () =>
            slack.web.users.profile.get({
              user: m.id!,
              ...(useIncludeLabels ? { include_labels: true } : {}),
            }),
          );
          if (profRes.profile) extraProfiles.set(m.id, profRes.profile);
        } catch (err) {
          const ms = isMissingScopeError(err);
          if (ms.missing) {
            richScopeAborted = true;
            missingScopes.add(ms.needed || 'users.profile:read');
          }
        }
      });
    }

    let anyEmailSeen = false;
    let profilesEnrichedCount = 0;

    const upserts: UpsertPersonInput[] = rawMembers.map((u) => {
      const uid = u.id!;
      const baseP = u.profile;
      const fullP = extraProfiles.get(uid);
      const customFields: Record<string, SlackCustomFieldValue> = {};

      if (fullP?.fields) {
        for (const [fieldId, entry] of Object.entries(fullP.fields)) {
          const value = entry?.value?.trim();
          if (!value) continue;
          const label = (entry?.label || fieldLabelMap.get(fieldId) || fieldId).trim();
          customFields[fieldId] = { label, value };
        }
      }

      const skype = (fullP?.skype ?? baseP?.skype)?.trim();
      if (skype) {
        customFields.skype = { label: 'Skype', value: skype };
      }

      if (Object.keys(customFields).length > 0 || fullP) {
        profilesEnrichedCount += 1;
      }

      const email =
        (fullP?.email ?? baseP?.email)?.trim() ||
        pickCustomField(customFields, /^e?-?mail$|work email/i);
      if (email) anyEmailSeen = true;

      const customTitle = pickCustomField(customFields, /^title$/i);
      const baseTitle = (fullP?.title ?? baseP?.title)?.trim();
      const roleTitle =
        baseTitle && baseTitle.split(/\s+/).length <= 6
          ? baseTitle
          : customTitle && customTitle.split(/\s+/).length <= 6
            ? customTitle
            : baseTitle || pickCustomField(customFields, /\b(title|role|position|designation)\b/i);
      const department = pickCustomField(
        customFields,
        /\b(department|dept|division|unit|team|company|brand|entity)\b/i,
      );
      const phone =
        (fullP?.phone ?? baseP?.phone)?.trim() ||
        pickCustomField(customFields, /\b(phone|mobile|whatsapp|cell|tel)\b/i);
      const startDate =
        (fullP?.start_date ?? baseP?.start_date)?.trim() ||
        pickCustomField(customFields, /\b(start\s*date|joined|hire\s*date)\b/i);
      const pronouns = (fullP?.pronouns ?? baseP?.pronouns)?.trim() || null;

      const rawDisplayName =
        (fullP?.display_name ?? baseP?.display_name)?.trim() ||
        (fullP?.real_name ?? baseP?.real_name)?.trim() ||
        u.real_name?.trim() ||
        u.name?.trim() ||
        uid;
      const displayName = rawDisplayName
        .split(/\s+/)
        .map((w) => (w[0] && w[0] >= 'a' && w[0] <= 'z' ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' ');

      const realName =
        (fullP?.real_name ?? baseP?.real_name)?.trim() || u.real_name?.trim() || null;

      const avatarUrl =
        fullP?.image_192?.trim() ||
        baseP?.image_192?.trim() ||
        fullP?.image_72?.trim() ||
        baseP?.image_72?.trim() ||
        null;

      const statusText = (fullP?.status_text ?? baseP?.status_text)?.trim() || null;
      const statusEmoji = (fullP?.status_emoji ?? baseP?.status_emoji)?.trim() || null;

      const inferredCompanies = inferCompaniesFromProfile([
        email,
        roleTitle,
        department,
        statusText,
        ...Object.values(customFields).flatMap((f) => [f.label, f.value]),
      ])
        .map((c) => normalizeCompanyName(c))
        .filter((c): c is string => Boolean(c));

      return {
        slackUserId: uid,
        displayName,
        realName,
        email,
        tz: u.tz ?? defaultTz,
        active: !u.deleted,
        ...(inferredCompanies.length > 0
          ? { companies: inferredCompanies, companiesOnlyIfEmpty: true }
          : {}),
        roleTitle: roleTitle ?? null,
        roleTitleOnlyIfEmpty: true,
        phone: phone ?? null,
        handle: u.name?.trim() || null,
        tzLabel: u.tz_label?.trim() || null,
        avatarUrl,
        statusText,
        statusEmoji,
        department: department ?? null,
        startDate: startDate ?? null,
        pronouns,
        isAdmin: Boolean(u.is_admin),
        isOwner: Boolean(u.is_owner || u.is_primary_owner),
        customFields,
        profileSyncedAt: now,
      };
    });

    if (rawMembers.some((m) => !m.deleted) && !anyEmailSeen) {
      missingScopes.add('users:read.email');
    }

    await upsertPeople(db, upserts);

    const status: SlackRosterSyncStatus = {
      syncedAt: now.toISOString(),
      syncedCount: upserts.length,
      profilesEnrichedCount,
      missingScopes: Array.from(missingScopes),
      error: null,
    };
    await saveSlackRosterSyncStatus(db, status).catch(() => undefined);
    return status;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const ms = isMissingScopeError(error);
    if (ms.missing) {
      missingScopes.add(ms.needed || 'users:read');
    }
    const status: SlackRosterSyncStatus = {
      syncedAt: now.toISOString(),
      syncedCount: 0,
      profilesEnrichedCount: 0,
      missingScopes: Array.from(missingScopes),
      error: msg,
    };
    await saveSlackRosterSyncStatus(db, status).catch(() => undefined);
    await recordAppEvent(db, {
      level: 'warn',
      category: 'roster_sync',
      message: 'Failed to sync workspace roster from Slack',
      meta: { error: msg },
    }).catch(() => undefined);
    return status;
  }
}
