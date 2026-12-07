import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { runMigrations } from '../src/db/migrate.js';
import {
  getNudgeSummariesForTasks,
  recordNudgeIfAbsent,
  recordSnooze,
} from '../src/db/repositories/nudges.js';
import { upsertPeople } from '../src/db/repositories/people.js';
import { insertProof, listPendingReviewQueue } from '../src/db/repositories/proofs.js';
import {
  listCompletedTasksHistory,
  listOpenTasks,
  markMissingTasksArchived,
  upsertTasks,
} from '../src/db/repositories/tasks.js';
import { appendVerdict, getMonthlyGeminiUsage } from '../src/db/repositories/verdicts.js';
import { getTaskDraft, markTaskDraftConsumed, saveTaskDraft } from '../src/db/repositories/drafts.js';
import { createTestDb } from './helpers/pglite-db.js';

describe('Postgres schema and repositories (PGlite)', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('runs migrations idempotently and enforces append-only verdicts', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    // Re-running migrations should apply 0 new files
    const secondRun = await runMigrations(db);
    expect(secondRun).toEqual([]);

    await upsertPeople(db, [
      { slackUserId: 'U1', displayName: 'Sarah', realName: 'Sarah Ali' },
    ]);
    await upsertTasks(db, [
      {
        slackListId: 'F1',
        slackItemId: 'Rec1',
        title: 'Vendor review',
        ownerSlackId: 'U1',
        dueDate: '2026-12-10',
        status: 'Submitted',
        doneWhen: 'PDF in drive',
        proofLink: null,
        proofFileIds: ['F_FILE_1'],
        createdBy: 'U_MGR',
      },
    ]);

    const proof = await insertProof(db, {
      taskId: 'Rec1',
      kind: 'file',
      slackFileId: 'F_FILE_1',
      sha256: 'abc123',
      originalFilename: 'review.pdf',
      submittedBy: 'U1',
    });

    const v1 = await appendVerdict(db, {
      proofId: proof.id,
      taskId: 'Rec1',
      tier: 'assisted',
      outcome: 'needs_review',
      meetsCriteria: 'partially',
      confidence: 0.65,
      model: 'gemini-3.8-flash',
      summary: 'Draft uploaded, missing section 3.',
      reasoning: 'Only 2 sections visible.',
      missing: 'Section 3',
      tokensIn: 1000,
      tokensOut: 120,
      estimatedCostUsd: 0.0012,
    });

    // Attempting UPDATE or DELETE on verdicts must throw from Postgres trigger
    await expect(
      db.query(`UPDATE verdicts SET outcome = 'approved' WHERE id = $1`, [v1.id]),
    ).rejects.toThrow(/append-only/i);
    await expect(db.query(`DELETE FROM verdicts WHERE id = $1`, [v1.id])).rejects.toThrow(
      /append-only/i,
    );

    const pending = await listPendingReviewQueue(db);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.proofId).toBe(proof.id);

    // Human override inserts a NEW verdict instead of mutating
    await appendVerdict(db, {
      proofId: proof.id,
      taskId: 'Rec1',
      tier: 'declared',
      outcome: 'approved',
      meetsCriteria: 'yes',
      confidence: 1.0,
      summary: 'Approved manually.',
      reasoning: 'Accepted offline section 3.',
      humanOverride: true,
      overriddenBy: 'U_MGR',
    });
    await db.query(`UPDATE tasks SET status = 'Done' WHERE slack_item_id = 'Rec1'`);

    expect(await listPendingReviewQueue(db)).toHaveLength(0);
    const history = await listCompletedTasksHistory(db);
    expect(history).toHaveLength(1);
    expect(history[0]?.humanOverride).toBe(true);

    const usage = await getMonthlyGeminiUsage(db, new Date('2020-01-01T00:00:00Z'));
    expect(usage.tokensIn).toBe(1000);
    expect(usage.tokensOut).toBe(120);
  });

  it('deduplicates nudges atomically and tracks snoozes & archiving', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    await upsertTasks(db, [
      {
        slackListId: 'F1',
        slackItemId: 'Rec1',
        title: 'Task A',
        ownerSlackId: 'U1',
        dueDate: '2026-12-10',
        status: 'Not started',
        doneWhen: 'Done',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
      {
        slackListId: 'F1',
        slackItemId: 'Rec2',
        title: 'Task B',
        ownerSlackId: 'U1',
        dueDate: '2026-12-10',
        status: 'Not started',
        doneWhen: 'Done',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    const first = await recordNudgeIfAbsent(db, {
      taskId: 'Rec1',
      rung: 2,
      dueDateSnapshot: '2026-12-10',
      slackTs: '1700000000.000100',
      channelId: 'D123',
      dryRun: false,
    });
    const duplicate = await recordNudgeIfAbsent(db, {
      taskId: 'Rec1',
      rung: 2,
      dueDateSnapshot: '2026-12-10',
      slackTs: '1700000000.000200',
      channelId: 'D123',
      dryRun: false,
    });

    expect(first.inserted).toBe(true);
    expect(duplicate.inserted).toBe(false);

    const snoozeUntil = new Date('2026-12-11T05:00:00Z');
    await recordSnooze(db, {
      taskId: 'Rec1',
      newDueDateSnapshot: '2026-12-11',
      snoozedUntil: snoozeUntil,
    });

    const summaries = await getNudgeSummariesForTasks(db, [
      { slackItemId: 'Rec1', dueDate: '2026-12-10' },
    ]);
    expect(summaries.get('Rec1')?.sentRungsForDueDate.has(2)).toBe(true);
    expect(summaries.get('Rec1')?.snoozedUntil?.toISOString()).toBe(snoozeUntil.toISOString());

    // Archiving removes tasks absent from Slack List read
    const archivedCount = await markMissingTasksArchived(db, 'F1', ['Rec1']);
    expect(archivedCount).toBe(1);
    const open = await listOpenTasks(db);
    expect(open.map((t) => t.slackItemId)).toEqual(['Rec1']);
  });

  it('prevents double-consume of task drafts', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    await saveTaskDraft(db, {
      id: 'draft-1',
      createdBy: 'U_MGR',
      listId: 'F1',
      prompt: 'Sarah review',
      tasks: [
        {
          title: 'Vendor review',
          ownerHint: 'Sarah',
          resolvedOwnerId: 'U1',
          ownerMatchNote: null,
          dueDate: '2026-12-10',
          dateNote: null,
          doneWhen: 'Uploaded',
          confidence: 0.95,
        },
      ],
    });

    const loaded = await getTaskDraft(db, 'draft-1');
    expect(loaded?.tasks).toHaveLength(1);
    expect(await markTaskDraftConsumed(db, 'draft-1')).toBe(true);
    expect(await markTaskDraftConsumed(db, 'draft-1')).toBe(false);
  });
});
