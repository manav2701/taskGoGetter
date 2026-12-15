import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { buildWorkspaceKnowledgePrompt } from '../src/ai/workspace-context.js';
import { createLeaveEntry } from '../src/db/repositories/leave.js';
import { findPersonByEmail, upsertPeople } from '../src/db/repositories/people.js';
import { getTaskById, upsertTasks } from '../src/db/repositories/tasks.js';
import { listTeamsWithMembers } from '../src/db/repositories/teams.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { executePulseTool } from '../src/tools/pulse-tools.js';
import { SESSION_COOKIE_NAME, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: {
    method: string;
    url: string;
    body?: string | Buffer;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const reqStream = new PassThrough() as unknown as IncomingMessage;
  reqStream.method = opts.method;
  reqStream.url = opts.url;
  reqStream.headers = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) {
    if (!reqStream.headers['content-type']) {
      reqStream.headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    reqStream.end(opts.body);
  } else {
    reqStream.end();
  }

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
  return {
    status,
    headers,
    body: Buffer.concat(chunks).toString('utf8'),
  };
}

describe('Multi-Manager RBAC Visibility & Separate Teams', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('lists active managers clearly, supports multi-manager assignment/revocation without wiping profile metadata, and manages separate teams end-to-end', async () => {
    const t = await createTestDb();
    pg = t.pg;
    const { db } = t;
    const config = createTestConfig({
      DASHBOARD_MANAGER_ONLY: true,
      PULSE_MANAGER_ID: 'U_MUHAD',
      adminRecipientId: 'U_MANAV',
      allowedEmailDomains: ['fcpathway.com', 'esqyre.com', 'fractur.co'],
    });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MUHAD',
        displayName: 'Muhad',
        realName: 'Muhad',
        email: 'muhad@esqyre.com',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        isOwner: true,
        isAdmin: true,
        companies: ['Esqyre'],
        roleTitle: 'Chief Operating Officer',
      },
      {
        slackUserId: 'U_MANAV',
        displayName: 'Manav Mehta',
        realName: 'Manav Mehta',
        email: 'manav@fractur.co',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        dashboardRole: 'manager',
        companies: ['Fractur'],
        roleTitle: 'Software and Automation',
      },
      {
        slackUserId: 'U_SARAH',
        displayName: 'Sarah Ali',
        realName: 'Sarah Ali',
        email: 'sarah@fcpathway.com',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        companies: ['FCB Academy UAE'],
        roleTitle: 'Partnerships Executive',
        phone: '+971500000111',
      },
      {
        slackUserId: 'U_JOSH',
        displayName: 'Josh',
        realName: 'Josh',
        email: 'josh@esqyre.com',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        isAdmin: true,
        companies: ['Esqyre'],
        roleTitle: 'Operations Lead',
      },
      {
        slackUserId: 'U_TAREK',
        displayName: 'Tarek',
        realName: 'Tarek',
        email: 'tarek@fractur.co',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        companies: ['Fractur'],
        roleTitle: 'CPO',
      },
    ]);

    const slack = new PulseSlackClient(
      {
        conversations: { open: async () => ({ ok: true, channel: { id: 'DM_X' } }) },
        chat: { postMessage: async () => ({ ok: true, ts: '1.1' }) },
      } as never,
      { dryRun: true, staggerMs: 0, db },
    );
    const listRepo = {
      createTaskRow: async () => 'Rec_T1',
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;
    const ai = createFakeAiRouter([]);
    const handler = createHttpHandler({ config, db, slack, listRepo, ai });

    const manavCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'manav@fractur.co',
      name: 'Manav Mehta',
      slackUserId: 'U_MANAV',
      companies: ['Fractur'],
      isManager: true,
    });
    const joshCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'josh@esqyre.com',
      name: 'Josh',
      slackUserId: 'U_JOSH',
      companies: ['Esqyre'],
      isManager: false,
    });
    const tarekCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'tarek@fractur.co',
      name: 'Tarek',
      slackUserId: 'U_TAREK',
      companies: ['Fractur'],
      isManager: false,
    });

    // Initially Josh & Tarek are blocked, while Muhad & Manav show in Active Managers panel
    const joshInitial = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=home',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(joshCookie)}` },
    });
    expect(joshInitial.status).toBe(403);

    const peoplePage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=people',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(peoplePage.status).toBe(200);
    expect(peoplePage.body).toContain('Slack Workspace Profiles');
    expect(peoplePage.body).not.toContain('id="managers-panel"');
    expect(peoplePage.body).not.toContain('id="teams-directory"');

    const teamsPage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=teams',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(teamsPage.status).toBe(200);
    expect(teamsPage.body).toContain('Dashboard Managers (2 Active)');
    expect(teamsPage.body).toContain('Root Env (PULSE_MANAGER_ID)');
    expect(teamsPage.body).toContain('Slack Owner');
    expect(teamsPage.body).toContain('data-person-picker');
    expect(teamsPage.body).toContain('data-picker-search');
    expect(teamsPage.body).toContain('data-picker-select');
    expect(teamsPage.body).not.toContain('type="checkbox" name="managerIds"');

    // Bulk-assign Josh + Tarek alongside Manav & Muhad
    const bulkBody = new URLSearchParams();
    for (const id of ['U_MUHAD', 'U_MANAV', 'U_JOSH', 'U_TAREK']) {
      bulkBody.append('managerIds', id);
    }
    const bulkRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/people/managers',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: bulkBody.toString(),
    });
    expect(bulkRes.status).toBe(303);

    const joshAllowed = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=teams',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(joshCookie)}` },
    });
    expect(joshAllowed.status).toBe(200);
    expect(joshAllowed.body).toContain('Dashboard Managers (4 Active)');

    const tarekAllowed = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=home',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(tarekCookie)}` },
    });
    expect(tarekAllowed.status).toBe(200);

    // 1-click Revoke Manager with preserveMeta=1 must demote Sarah (after promoting) WITHOUT wiping companies/roleTitle/phone
    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/people/profile',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        userId: 'U_SARAH',
        preserveMeta: '1',
        dashboardRole: 'manager',
      }).toString(),
    });
    let sarah = await findPersonByEmail(db, 'sarah@fcpathway.com');
    expect(sarah?.dashboardRole).toBe('manager');
    expect(sarah?.companies).toEqual(['FCB Academy UAE']);
    expect(sarah?.phone).toBe('+971500000111');

    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/people/profile',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        userId: 'U_SARAH',
        preserveMeta: '1',
        dashboardRole: 'member',
      }).toString(),
    });
    sarah = await findPersonByEmail(db, 'sarah@fcpathway.com');
    expect(sarah?.dashboardRole).toBe('member');
    expect(sarah?.companies).toEqual(['FCB Academy UAE']);
    expect(sarah?.roleTitle).toBe('Partnerships Executive');
    expect(sarah?.phone).toBe('+971500000111');

    // Create two separate Teams: Fractur Core (Managers: Manav, Tarek) and FCB Partnerships (Manager: Sarah + Grant Dashboard Access)
    const team1Form = new URLSearchParams({
      name: 'Fractur Core',
      company: 'Fractur',
      description: 'Engineering, automation, and compliance sprints',
      grantDashboardManager: '1',
    });
    team1Form.append('managerIds', 'U_MANAV');
    team1Form.append('managerIds', 'U_TAREK');

    const saveTeam1 = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/teams/save',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: team1Form.toString(),
    });
    expect(saveTeam1.status).toBe(303);

    const team2Form = new URLSearchParams({
      name: 'FCB Partnerships',
      company: 'FCB Academy UAE',
      description: 'UAE sponsors and academy activations',
      grantDashboardManager: '1',
    });
    team2Form.append('managerIds', 'U_SARAH');
    team2Form.append('memberIds', 'U_JOSH');

    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/teams/save',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: team2Form.toString(),
    });

    const teams = await listTeamsWithMembers(db);
    expect(teams).toHaveLength(2);
    const fcbTeam = teams.find((tm) => tm.name === 'FCB Partnerships')!;
    const fracturTeam = teams.find((tm) => tm.name === 'Fractur Core')!;
    expect(fcbTeam.managers.map((m) => m.slackUserId)).toEqual(['U_SARAH']);
    expect(fcbTeam.members.map((m) => m.slackUserId)).toEqual(['U_JOSH']);

    // Granting Sarah Team Manager with grantDashboardManager=1 made Sarah a Dashboard Manager too
    sarah = await findPersonByEmail(db, 'sarah@fcpathway.com');
    expect(sarah?.dashboardRole).toBe('manager');

    // Assign tasks & filter Board and Leave Tracker by Team
    await upsertTasks(db, [
      {
        slackListId: config.PULSE_LIST_ID,
        slackItemId: 'Rec_FRACTUR_1',
        title: 'Ship Fractur Wallet API',
        ownerSlackId: 'U_MANAV',
        dueDate: '2026-12-20',
        status: 'In progress',
        doneWhen: 'API live on staging',
        company: 'Fractur',
        teamId: fracturTeam.id,
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MUHAD',
      },
      {
        slackListId: config.PULSE_LIST_ID,
        slackItemId: 'Rec_FCB_1',
        title: 'Finalize 30 UAE Sponsors Deck',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-21',
        status: 'Not started',
        doneWhen: 'PDF deck approved',
        company: 'FCB Academy UAE',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MUHAD',
      },
    ]);

    // Link Rec_FCB_1 to FCB Partnerships via /app/tasks/update
    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/update',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        taskId: 'Rec_FCB_1',
        title: 'Finalize 30 UAE Sponsors Deck',
        company: 'FCB Academy UAE',
        teamId: String(fcbTeam.id),
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-21',
        status: 'Not started',
        priority: 'high',
      }).toString(),
    });
    const updatedFcbTask = await getTaskById(db, 'Rec_FCB_1');
    expect(updatedFcbTask?.teamId).toBe(fcbTeam.id);

    const boardFiltered = await invokeHttp(handler, {
      method: 'GET',
      url: `/app?tab=board&team=${fcbTeam.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(boardFiltered.status).toBe(200);
    expect(boardFiltered.body).toContain('Finalize 30 UAE Sponsors Deck');
    expect(boardFiltered.body).not.toContain('Ship Fractur Wallet API');

    // Team filter on Leave Tracker
    await createLeaveEntry(
      db,
      {
        slackUserId: 'U_SARAH',
        startDate: '2026-12-16',
        endDate: '2026-12-17',
        leaveType: 'Annual',
        status: 'Approved',
        note: 'Sarah PTO',
      },
      '2026-12-15',
    );
    await createLeaveEntry(
      db,
      {
        slackUserId: 'U_MANAV',
        startDate: '2026-12-18',
        endDate: '2026-12-19',
        leaveType: 'Annual',
        status: 'Approved',
        note: 'Manav PTO',
      },
      '2026-12-15',
    );
    const leaveFiltered = await invokeHttp(handler, {
      method: 'GET',
      url: `/app?tab=leave&month=2026-12&team=${fcbTeam.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(leaveFiltered.status).toBe(200);
    expect(leaveFiltered.body).toContain('Sarah PTO');
    expect(leaveFiltered.body).not.toContain('Manav PTO');

    // Workspace context & Pulse AI tools expose Separate Teams
    const ctxPrompt = await buildWorkspaceKnowledgePrompt({
      db,
      timeZone: 'Asia/Dubai',
      todayIso: '2026-12-15',
      actor: { slackUserId: 'U_MANAV', email: 'manav@fractur.co', name: 'Manav Mehta' },
    });
    expect(ctxPrompt).toContain('SEPARATE TEAMS & TEAM MANAGERS (2):');
    expect(ctxPrompt).toContain('[Team: FCB Partnerships]');
    expect(ctxPrompt).toContain('managers=[Sarah Ali]');

    const toolList = await executePulseTool(
      { config, db, slack, listRepo, actorSlackId: 'U_MANAV' },
      'list_teams',
      {},
    );
    expect(toolList.prose).toContain('Fractur Core');
    expect(toolList.prose).toContain('FCB Partnerships');

    // Create/update a team via AI tool and delete via web endpoint
    const toolSave = await executePulseTool(
      { config, db, slack, listRepo, actorSlackId: 'U_MANAV' },
      'manage_team',
      {
        action: 'save',
        name: 'Esqyre Finance',
        company: 'Esqyre',
        managers: ['Muhad', 'Josh'],
        members: ['Tarek'],
      },
    );
    expect(toolSave.prose).toContain('Esqyre Finance');
    expect(toolSave.prose).toContain('2 manager(s)');

    const afterToolTeams = await listTeamsWithMembers(db);
    const esqFin = afterToolTeams.find((tm) => tm.name === 'Esqyre Finance')!;
    expect(esqFin.managers).toHaveLength(2);

    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/teams/delete',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({ teamId: String(esqFin.id) }).toString(),
    });
    const remainingTeams = await listTeamsWithMembers(db);
    expect(remainingTeams.find((tm) => tm.id === esqFin.id)).toBeUndefined();
  });
});
