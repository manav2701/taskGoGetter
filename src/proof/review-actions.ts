import type { SqlExecutor } from '../db/pool.js';
import { getProofById } from '../db/repositories/proofs.js';
import { getTaskById, updateTaskLocalFields } from '../db/repositories/tasks.js';
import { appendVerdict } from '../db/repositories/verdicts.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';

export async function approveSubmittedProof(deps: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  proofId: number;
  reviewerSlackId: string;
}): Promise<{ taskTitle: string }> {
  const { db, slack, listRepo, proofId, reviewerSlackId } = deps;
  const proof = await getProofById(db, proofId);
  if (!proof) throw new Error(`Proof ${proofId} not found`);

  const task = await getTaskById(db, proof.taskId);
  if (!task) throw new Error(`Task ${proof.taskId} not found`);

  await listRepo.updateTaskCells(task.slackListId, task.slackItemId, {
    status: 'Done',
  });
  await updateTaskLocalFields(db, task.slackItemId, { status: 'Done' });

  await appendVerdict(db, {
    proofId: proof.id,
    taskId: task.slackItemId,
    tier: 'declared',
    outcome: 'approved',
    meetsCriteria: 'yes',
    confidence: 1.0,
    summary: `Approved by manager (${reviewerSlackId}).`,
    reasoning: 'Human review approved submitted proof.',
    humanOverride: true,
    overriddenBy: reviewerSlackId,
  });

  if (task.ownerSlackId) {
    await slack.postMessage({
      kind: 'dm',
      userId: task.ownerSlackId,
      text: `:white_check_mark: <@${reviewerSlackId}> approved your submission for *${task.title}* — marked *Done*.`,
      contextLabel: `review_approve_owner:${task.slackItemId}`,
    });
  }

  return { taskTitle: task.title };
}

export async function sendBackSubmittedProof(deps: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  proofId: number;
  reviewerSlackId: string;
  note: string;
}): Promise<{ taskTitle: string }> {
  const { db, slack, listRepo, proofId, reviewerSlackId, note } = deps;
  const proof = await getProofById(db, proofId);
  if (!proof) throw new Error(`Proof ${proofId} not found`);

  const task = await getTaskById(db, proof.taskId);
  if (!task) throw new Error(`Task ${proof.taskId} not found`);

  const cleanNote = note.trim() || 'Please revisit the definition of done and resubmit.';

  await listRepo.updateTaskCells(task.slackListId, task.slackItemId, {
    status: 'In progress',
  });
  await updateTaskLocalFields(db, task.slackItemId, { status: 'In progress' });

  await appendVerdict(db, {
    proofId: proof.id,
    taskId: task.slackItemId,
    tier: 'declared',
    outcome: 'sent_back',
    meetsCriteria: 'partially',
    confidence: 1.0,
    summary: `Sent back by manager (${reviewerSlackId}): ${cleanNote}`,
    reasoning: cleanNote,
    missing: cleanNote,
    humanOverride: true,
    overriddenBy: reviewerSlackId,
  });

  const targetOwner = task.ownerSlackId ?? proof.submittedBy;
  await slack.postMessage({
    kind: 'dm',
    userId: targetOwner,
    text: `Hey — <@${reviewerSlackId}> reviewed *${task.title}* and sent a note:\n> ${cleanNote}\n\nThe task is back in *In progress*.`,
    contextLabel: `review_send_back_owner:${task.slackItemId}`,
  });

  return { taskTitle: task.title };
}
