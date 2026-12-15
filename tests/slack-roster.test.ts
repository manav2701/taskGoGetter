import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import { buildWorkspaceKnowledgePrompt } from '../src/ai/workspace-context.js';
import { normalizeCompanyName } from '../src/db/repositories/contacts.js';
import { getActiveRoster, setPersonProfile, upsertPeople } from '../src/db/repositories/people.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { getSlackRosterSyncStatus, syncWorkspaceRoster } from '../src/slack/roster.js';
import { SESSION_COOKIE_NAME, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { formatPersonName, summarizeDashboardRole } from '../src/web/theme.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: { method: string; url: string; headers?: Record<string, string> },
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const reqStream = new PassThrough() as unknown as IncomingMessage;
  reqStream.method = opts.method;
  reqStream.url = opts.url;
  reqStream.headers = { ...(opts.headers ?? {}) };
  reqStream.end();

  let status = 200;
  const headers: Record<string, string | string[]> = {};
  const chunks: Buffer[] = [];
  const res = {
    setHeader(name: string, val: string | string[]) {
      headers[name.toLowerCase()] = val;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      status = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = v;
        }
      }
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    },
  } as unknown as ServerResponse;

  await handler(reqStream, res);
  return { status, headers, body: Buffer.concat(chunks).toString('utf8') };
}

describe('Slack Full Profile Sync & Esqyre / Fractur Normalization', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('normalizes legacy and current spellings to FCB Academy UAE, Esqyre, and Fractur', () => {
    expect(normalizeCompanyName('Esquire')).toBe('Esqyre');
    expect(normalizeCompanyName('esqyre')).toBe('Esqyre');
    expect(normalizeCompanyName('Fracture')).toBe('Fractur');
    expect(normalizeCompanyName('fractur')).toBe('Fractur');
    expect(normalizeCompanyName('FCB Academy')).toBe('FCB Academy UAE');
  });

  it('syncs full Slack profiles including custom fields, department, avatar, status & company inference', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    const mockWeb = {
      team: {
        profile: {
          get: async () => ({
            ok: true,
            profile: {
              fields: [
                { id: 'Xf01DEPT', label: 'Department' },
                { id: 'Xf02LOC', label: 'City' },
                { id: 'Xf03MGR', label: 'Reports To' },
              ],
            },
          }),
        },
      },
      users: {
        list: async () => ({
          ok: true,
          members: [
            {
              id: 'U_OMAR',
              name: 'omar.h',
              real_name: 'Omar Haddad',
              tz: 'Asia/Dubai',
              tz_label: 'Gulf Standard Time',
              is_admin: true,
              deleted: false,
              profile: {
                display_name: 'Omar',
                real_name: 'Omar Haddad',
                title: 'Commercial Director',
                email: 'omar@esqyre.com',
                phone: '+971501112233',
                image_192: 'https://ca.slack-edge.com/omar-192.png',
                status_emoji: ':zap:',
                status_text: 'Focused on Q1',
              },
            },
            {
              id: 'U_LAYLA',
              name: 'layla',
              real_name: 'Layla Nasser',
              tz: 'Asia/Dubai',
              deleted: false,
              profile: {
                display_name: 'Layla',
                title: 'Brand Lead',
              },
            },
            {
              id: 'U_BOT',
              is_bot: true,
              name: 'pulsebot',
            },
          ],
          response_metadata: { next_cursor: '' },
        }),
        profile: {
          get: async ({ user }: { user: string }) => {
            if (user === 'U_OMAR') {
              return {
                ok: true,
                profile: {
                  title: 'Commercial Director',
                  phone: '+971501112233',
                  start_date: '2024-03-01',
                  pronouns: 'he/him',
                  fields: {
                    Xf01DEPT: { value: 'Esqyre Partnerships' },
                    Xf02LOC: { value: 'Dubai' },
                  },
                },
              };
            }
            return {
              ok: true,
              profile: {
                fields: {
                  Xf01DEPT: { value: 'Fractur Creative' },
                  Xf03MGR: { value: 'Manav Mehta' },
                },
              },
            };
          },
        },
      },
    };

    const slack = new PulseSlackClient(mockWeb as never, {
      dryRun: true,
      staggerMs: 0,
      db,
    });

    const syncRes = await syncWorkspaceRoster({
      db,
      slack,
      defaultTz: 'Asia/Dubai',
      now: new Date('2026-12-14T10:00:00Z'),
    });

    expect(syncRes.error).toBeNull();
    expect(syncRes.syncedCount).toBe(2);
    expect(syncRes.profilesEnrichedCount).toBe(2);
    expect(syncRes.missingScopes).toEqual([]);

    const roster = await getActiveRoster(db);
    const omar = roster.find((p) => p.slackUserId === 'U_OMAR')!;
    expect(omar.handle).toBe('omar.h');
    expect(omar.roleTitle).toBe('Commercial Director');
    expect(omar.department).toBe('Esqyre Partnerships');
    expect(omar.phone).toBe('+971501112233');
    expect(omar.tzLabel).toBe('Gulf Standard Time');
    expect(omar.avatarUrl).toBe('https://ca.slack-edge.com/omar-192.png');
    expect(omar.statusText).toBe('Focused on Q1');
    expect(omar.statusEmoji).toBe(':zap:');
    expect(omar.startDate).toBe('2024-03-01');
    expect(omar.isAdmin).toBe(true);
    expect(omar.companies).toEqual(['Esqyre']);
    expect(omar.customFields?.Xf02LOC).toEqual({ label: 'City', value: 'Dubai' });

    const layla = roster.find((p) => p.slackUserId === 'U_LAYLA')!;
    expect(layla.department).toBe('Fractur Creative');
    expect(layla.companies).toEqual(['Fractur']);
    expect(layla.customFields?.Xf03MGR).toEqual({ label: 'Reports To', value: 'Manav Mehta' });

    // Manual company edits on the dashboard are preserved across subsequent Slack syncs
    await setPersonProfile(db, 'U_OMAR', { companies: ['Esqyre', 'Fractur'] });
    await syncWorkspaceRoster({
      db,
      slack,
      defaultTz: 'Asia/Dubai',
      now: new Date('2026-12-14T12:00:00Z'),
    });
    const refreshedOmar = (await getActiveRoster(db)).find((p) => p.slackUserId === 'U_OMAR')!;
    expect(refreshedOmar.companies).toEqual(['Esqyre', 'Fractur']);
  });

  it('falls back gracefully and records missing scopes when users.profile:read / users:read.email are missing, and supports POST /app/people/sync', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    const mockWeb = {
      team: {
        profile: {
          get: async () => {
            const err = new Error('An API error occurred: missing_scope');
            (err as { data?: unknown }).data = {
              ok: false,
              error: 'missing_scope',
              needed: 'users.profile:read',
            };
            throw err;
          },
        },
      },
      users: {
        list: async () => ({
          ok: true,
          members: [
            {
              id: 'U_SARAH',
              name: 'sarah',
              real_name: 'Sarah Ali',
              tz: 'Asia/Dubai',
              deleted: false,
              profile: {
                display_name: 'Sarah',
                title: 'FCB Academy UAE Partnerships Lead',
                phone: '+971509998888',
              },
            },
          ],
          response_metadata: { next_cursor: '' },
        }),
        profile: {
          get: async () => {
            throw new Error('missing_scope');
          },
        },
      },
    };

    const slack = new PulseSlackClient(mockWeb as never, {
      dryRun: true,
      staggerMs: 0,
      db,
    });
    const listRepo = {
      listItems: async () => [],
      createTaskRow: async () => 'Rec_1',
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const handler = createHttpHandler({ config, db, slack, listRepo });
    const sessionCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'manav@fractur.co',
      name: 'Manav Mehta',
      slackUserId: 'U_MANAV',
      companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      isManager: true,
    });

    const syncHttpRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/people/sync',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}` },
    });
    expect(syncHttpRes.status).toBe(303);
    expect(syncHttpRes.headers.location).toContain('notice=roster_synced&n=1');

    const status = await getSlackRosterSyncStatus(db);
    expect(status.syncedCount).toBe(1);
    expect(status.missingScopes).toContain('users.profile:read');
    expect(status.missingScopes).toContain('users:read.email');

    const roster = await getActiveRoster(db);
    expect(roster[0]?.roleTitle).toBe('FCB Academy UAE Partnerships Lead');
    expect(roster[0]?.phone).toBe('+971509998888');
    expect(roster[0]?.companies).toEqual(['FCB Academy UAE']);

    const peoplePage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=people',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}` },
    });
    expect(peoplePage.status).toBe(200);
    expect(peoplePage.body).toContain('Sync Slack Profiles');
    expect(peoplePage.body).toContain('users.profile:read');
    expect(peoplePage.body).toContain('Esqyre');
    expect(peoplePage.body).toContain('Fractur');
    expect(peoplePage.body).toContain('rf-card-grid');
    expect(peoplePage.body).toContain('profile-card');
    expect(peoplePage.body).toContain('Full Slack Profile &amp; Edit');

    const aiKnowledge = await buildWorkspaceKnowledgePrompt({
      db,
      timeZone: 'Asia/Dubai',
      todayIso: '2026-12-14',
    });
    expect(aiKnowledge).toContain('FCB Academy UAE Partnerships Lead');
    expect(aiKnowledge).toContain('+971509998888');
  });

  it('summarizes long dashboard descriptions to 3-6 words, capitalizes lowercase names consistently, and preserves CEO / Co-founder / Fractur assignments across Slack sync', async () => {
    expect(formatPersonName('oswin crasta')).toBe('Oswin Crasta');
    expect(formatPersonName('cherif')).toBe('Cherif');
    expect(formatPersonName('Labeeb K.P')).toBe('Labeeb K.P');

    expect(
      summarizeDashboardRole(
        'Supports daily operational activities and the systematic execution of internal operational processes across departments.',
      ),
    ).toBe('Daily Operations & Process Support');
    expect(
      summarizeDashboardRole(
        'Lead marketing, partnerships, business development, and revenue growth across AH Holdings, driving strategic partnerships, sales, brand initiatives, and new business opportunities across the group’s portfolio.',
      ),
    ).toBe('Director of Growth & Partnerships');
    expect(
      summarizeDashboardRole(
        'Oversee the operations, kit inventory, inventory for equipment, followup with parents, 360 player management',
      ),
    ).toBe('Academy Operations & Player Management');
    expect(
      summarizeDashboardRole(
        'Public Relations & Corporate Communications of FRACTUR, Esqyre & FC Bayern Academy UAE',
      ),
    ).toBe('PR & Corporate Communications Lead');

    const setup = await createTestDb();
    pg = setup.pg;
    const { db } = setup;

    await upsertPeople(db, [
      {
        slackUserId: 'U0B2AMN70KE',
        displayName: 'Mahmoud Abusway',
        email: 'mahmoud@esqyre.com',
        roleTitle: 'CEO',
        companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      },
      {
        slackUserId: 'U0B2L3GBT7T',
        displayName: 'Rabih',
        email: 'Rabih@esqyre.com',
        roleTitle: 'Co-founder',
        companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      },
      {
        slackUserId: 'U0B276PAGQ2',
        displayName: 'Matheus Puppe',
        email: 'matheus@mpuppe.com',
        companies: ['Fractur'],
      },
      {
        slackUserId: 'U0B2ADZDTJA',
        displayName: 'Mateus Santos',
        email: 'mateus@axiadigitalsolutions.com',
        companies: ['Fractur'],
      },
      {
        slackUserId: 'U0C3SMVHEUW',
        displayName: 'oswin crasta',
        email: 'oswin@fcpathway.com',
        roleTitle: 'Sales and Admin',
        companies: ['FCB Academy UAE'],
      },
    ]);

    // Subsequent Slack roster sync must normalize lowercase names cleanly while preserving dashboard CEO / Co-founder / Fractur assignments
    const mockWeb = {
      users: {
        list: async () => ({
          ok: true,
          members: [
            {
              id: 'U0B2AMN70KE',
              name: 'mahmoud',
              real_name: 'Mahmoud Abusway',
              profile: { display_name: 'Mahmoud Abusway', title: 'Executive', email: 'mahmoud@esqyre.com' },
            },
            {
              id: 'U0C3SMVHEUW',
              name: 'oswin',
              real_name: 'oswin crasta',
              profile: { display_name: 'oswin crasta', title: 'Sales and Admin', email: 'oswin@fcpathway.com' },
            },
          ],
        }),
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: true, staggerMs: 0, db });
    await syncWorkspaceRoster({ db, slack, defaultTz: 'Asia/Dubai' });

    const roster = await getActiveRoster(db);
    const mahmoud = roster.find((p) => p.slackUserId === 'U0B2AMN70KE')!;
    const rabih = roster.find((p) => p.slackUserId === 'U0B2L3GBT7T')!;
    const matheus = roster.find((p) => p.slackUserId === 'U0B276PAGQ2')!;
    const mateus = roster.find((p) => p.slackUserId === 'U0B2ADZDTJA')!;
    const oswin = roster.find((p) => p.slackUserId === 'U0C3SMVHEUW')!;

    expect(mahmoud.roleTitle).toBe('CEO');
    expect(mahmoud.companies).toEqual(['FCB Academy UAE', 'Esqyre', 'Fractur']);
    expect(rabih.roleTitle).toBe('Co-founder');
    expect(rabih.companies).toEqual(['FCB Academy UAE', 'Esqyre', 'Fractur']);
    expect(matheus.companies).toEqual(['Fractur']);
    expect(mateus.companies).toEqual(['Fractur']);
    expect(oswin.displayName).toBe('Oswin Crasta');
  });
});
