import crypto from 'node:crypto';
import type { AiRouter } from '../ai/router.js';
import { assessProof, computeScoreOutOf100 } from '../ai/verify-proof.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { insertProof } from '../db/repositories/proofs.js';
import { getPeopleByIds } from '../db/repositories/people.js';
import { getTaskById, listOpenTasks, updateTaskLocalFields } from '../db/repositories/tasks.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import { appendVerdict } from '../db/repositories/verdicts.js';
import { buildManagerReviewBlocks } from '../slack/blocks.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import type { TaskRecord, VerdictOutcome } from '../types/domain.js';
import { createSignedDashboardUrl } from '../web/auth.js';
import { runMechanicalLinkCheck } from './checkers.js';
import {
  ALLOWED_PROOF_EXTENSIONS,
  downloadAndHashSlackFile,
  extractFileExtension,
  type DownloadedProofFile,
  type SlackUploadedFileMeta,
} from './downloader.js';

export interface WebUploadedProofFile {
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

export interface ProofSubmissionInput {
  taskId: string;
  listId: string;
  submittedBy: string;
  url?: string | null;
  files?: SlackUploadedFileMeta[];
  webFiles?: WebUploadedProofFile[];
  note?: string | null;
  dmChannelId?: string | null;
  dmMessageTs?: string | null;
  skipAckDm?: boolean;
  /** When scanning an attachment on a task already marked Done in Slack List, keep Done status even if score < 80 while still alerting manager. */
  preserveDoneStatus?: boolean;
}

export interface ProofPipelineResult {
  proofId: number;
  outcome: VerdictOutcome;
  aiScore: number;
  summary: string;
  reasoning?: string;
  missing?: string | null;
  confidence?: number;
}

export class ProofPipeline {
  constructor(
    private readonly deps: {
      config: AppConfig;
      db: SqlExecutor;
      slack: PulseSlackClient;
      listRepo: SlackListRepo;
      ai: AiRouter;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async processSubmission(input: ProofSubmissionInput): Promise<ProofPipelineResult> {
    const { config, db, slack, listRepo, ai } = this.deps;
    const aiReady = ai.configured;
    const task = await getTaskById(db, input.taskId);
    if (!task) {
      throw new Error(`Task ${input.taskId} not found in Postgres`);
    }

    const cleanUrl = input.url?.trim() || null;
    const cleanNote = input.note?.trim() || null;
    const files = input.files ?? [];
    const webFiles = input.webFiles ?? [];
    const fileIds = files.map((f) => f.id);

    const shouldKeepDone = Boolean(input.preserveDoneStatus && task.status === 'Done');
    // 1. Update Slack List status -> Submitted (unless already Done & preserved), write attachment file IDs & proof link immediately
    await listRepo.updateTaskCells(input.listId, input.taskId, {
      ...(shouldKeepDone ? {} : { status: 'Submitted' as const }),
      ...(fileIds.length > 0 ? { attachmentFileIds: fileIds } : {}),
      ...(cleanUrl ? { proofLink: cleanUrl } : {}),
    });
    await updateTaskLocalFields(db, input.taskId, {
      ...(shouldKeepDone ? {} : { status: 'Submitted' as const }),
      ...(fileIds.length > 0 ? { proofFileIds: fileIds } : {}),
      ...(cleanUrl ? { proofLink: cleanUrl } : {}),
    });

    // 2. Reply in DM thread when submitted from Slack (skip redundant DM on interactive web/voice submit)
    if (input.dmChannelId) {
      await slack.postMessage({
        kind: 'thread',
        channelId: input.dmChannelId,
        threadTs: input.dmMessageTs ?? undefined,
        text: `Got it, checking now for *${task.title}*.`,
        contextLabel: `proof_ack:${task.slackItemId}`,
      });
    } else if (!input.skipAckDm && input.submittedBy.startsWith('U')) {
      await slack.postMessage({
        kind: 'dm',
        userId: input.submittedBy,
        text: `Got it, checking now for *${task.title}*.`,
        contextLabel: `proof_ack:${task.slackItemId}`,
      });
    }

    // 3. Download & hash Slack files, plus hash direct web-uploaded files (in-memory only)
    const downloadedFiles: Array<
      Omit<DownloadedProofFile, 'slackFileId'> & { slackFileId: string | null }
    > = [];
    for (const fileMeta of files) {
      const dl = await downloadAndHashSlackFile({
        fileMeta,
        botToken: config.SLACK_BOT_TOKEN,
        web: slack.web,
        fetchImpl: this.deps.fetchImpl,
      });
      downloadedFiles.push(dl);
    }

    for (const wf of webFiles) {
      const ext = extractFileExtension(wf.filename);
      if (!ALLOWED_PROOF_EXTENSIONS.has(ext)) {
        throw new Error(
          `Unsupported file extension "${ext || 'unknown'}" for ${wf.filename}. Allowed: ${Array.from(
            ALLOWED_PROOF_EXTENSIONS,
          ).join(', ')}`,
        );
      }
      const sha256 = crypto.createHash('sha256').update(wf.bytes).digest('hex');
      downloadedFiles.push({
        slackFileId: null,
        filename: wf.filename,
        extension: ext,
        mimeType: wf.mimeType || 'application/octet-stream',
        sizeBytes: wf.bytes.byteLength,
        sha256,
        permalink: null,
        bytes: wf.bytes,
      });
    }

    // 4. Record primary proof (and additional files if multiple uploaded)
    const primaryFile = downloadedFiles[0] ?? null;
    const primaryKind = cleanUrl ? 'link' : primaryFile ? 'file' : 'declared';

    const primaryProof = await insertProof(db, {
      taskId: task.slackItemId,
      kind: primaryKind,
      slackFileId: primaryFile?.slackFileId ?? null,
      sha256: primaryFile?.sha256 ?? null,
      originalFilename: primaryFile?.filename ?? null,
      mimeType: primaryFile?.mimeType ?? null,
      fileSizeBytes: primaryFile?.sizeBytes ?? null,
      url: cleanUrl,
      note: cleanNote,
      submittedBy: input.submittedBy,
      dmChannelId: input.dmChannelId ?? null,
      dmThreadTs: input.dmMessageTs ?? null,
    });

    for (const extraFile of downloadedFiles.slice(1)) {
      await insertProof(db, {
        taskId: task.slackItemId,
        kind: 'file',
        slackFileId: extraFile.slackFileId,
        sha256: extraFile.sha256,
        originalFilename: extraFile.filename,
        mimeType: extraFile.mimeType,
        fileSizeBytes: extraFile.sizeBytes,
        url: null,
        note: cleanNote,
        submittedBy: input.submittedBy,
        dmChannelId: input.dmChannelId ?? null,
        dmThreadTs: input.dmMessageTs ?? null,
      });
    }

    // 5. Mechanical link check (Route A)
    let extractedLinkText: string | null = null;
    if (cleanUrl) {
      const mech = await runMechanicalLinkCheck({
        url: cleanUrl,
        githubToken: config.GITHUB_TOKEN,
        fetchImpl: this.deps.fetchImpl,
      });
      extractedLinkText = mech.extractedText;

      if (mech.autoClose) {
        await this.autoCloseTask({
          task,
          proofId: primaryProof.id,
          tier: 'machine',
          summary: mech.summary,
          reasoning: mech.reasoning,
          submittedBy: input.submittedBy,
          dmChannelId: input.dmChannelId,
          dmMessageTs: input.dmMessageTs,
        });
        return {
          proofId: primaryProof.id,
          outcome: 'approved',
          aiScore: 100,
          summary: mech.summary,
          reasoning: mech.reasoning,
          confidence: 1,
        };
      }

      if (!aiReady) {
        await this.routeToManagerReview({
          task,
          proofId: primaryProof.id,
          tier: 'declared',
          outcome: 'unverified',
          meetsCriteria: 'cannot_tell',
          confidence: 0,
          summary: mech.summary,
          reasoning: mech.reasoning,
          evidence: cleanUrl,
          missing: 'Manual manager verification required.',
          submittedBy: input.submittedBy,
          proofUrl: cleanUrl,
          slackFilePermalink: primaryFile?.permalink ?? null,
        });
        return {
          proofId: primaryProof.id,
          outcome: 'unverified',
          aiScore: 0,
          summary: mech.summary,
          reasoning: mech.reasoning,
          missing: 'Manual manager verification required.',
          confidence: 0,
        };
      }
    }

    // 6. Self-declared without link, file, or meaningful note -> unverified queue
    if (!cleanUrl && !primaryFile && (!cleanNote || !aiReady)) {
      const summary = cleanNote
        ? `Submitter self-declared completion with note: "${cleanNote}". No link or file attached.`
        : 'Submitter marked the task complete without attaching a link, file, or note.';
      await appendVerdict(db, {
        proofId: primaryProof.id,
        taskId: task.slackItemId,
        tier: 'declared',
        outcome: 'unverified',
        meetsCriteria: 'cannot_tell',
        confidence: 0,
        summary,
        reasoning: 'Nothing mechanically or visually verifiable submitted; logged as self-declared.',
        missing: 'Supporting link or file.',
      });
      await this.notifyManagerForReview({
        task,
        proofId: primaryProof.id,
        submittedBy: input.submittedBy,
        summary,
        meetsCriteria: 'cannot_tell',
        confidence: 0,
        evidence: cleanNote ?? 'None',
        missing: 'Link or file attachment',
        proofUrl: null,
        slackFilePermalink: null,
      });
      return {
        proofId: primaryProof.id,
        outcome: 'unverified',
        aiScore: 0,
        summary,
        missing: 'Link or file attachment',
        confidence: 0,
      };
    }

    // 7. AI assessment
    if (!aiReady) {
      const summary = primaryFile
        ? `File "${primaryFile.filename}" (${primaryFile.sizeBytes} bytes, SHA-256 ${primaryFile.sha256.slice(0, 12)}...) attached.`
        : `Submitted note: "${cleanNote ?? ''}".`;
      await this.routeToManagerReview({
        task,
        proofId: primaryProof.id,
        tier: 'declared',
        outcome: 'unverified',
        meetsCriteria: 'cannot_tell',
        confidence: 0,
        summary,
        reasoning:
          'No AI provider configured (set GEMINI_API_KEY or OPENROUTER_API_KEY); routed to manager review.',
        evidence: primaryFile?.filename ?? cleanNote ?? 'None',
        missing: 'AI verification unavailable.',
        submittedBy: input.submittedBy,
        proofUrl: cleanUrl,
        slackFilePermalink: primaryFile?.permalink ?? null,
      });
      return {
        proofId: primaryProof.id,
        outcome: 'unverified',
        aiScore: 0,
        summary,
        missing: 'AI verification unavailable.',
        confidence: 0,
      };
    }

    try {
      const lookupIds = Array.from(
        new Set([task.ownerSlackId, input.submittedBy].filter((v): v is string => Boolean(v))),
      );
      const [peopleMap, allOpen] = await Promise.all([
        lookupIds.length > 0 ? getPeopleByIds(db, lookupIds).catch(() => new Map()) : Promise.resolve(new Map()),
        task.ownerSlackId ? listOpenTasks(db).catch(() => []) : Promise.resolve([]),
      ]);
      const ownerProfile = task.ownerSlackId ? peopleMap.get(task.ownerSlackId) ?? null : null;
      const submitterProfile = input.submittedBy ? peopleMap.get(input.submittedBy) ?? null : null;
      const ownerTasks = task.ownerSlackId
        ? allOpen
            .filter((t) => t.ownerSlackId === task.ownerSlackId && t.slackItemId !== task.slackItemId)
            .slice(0, 6)
            .map((t) => `${t.company ? `[${t.company}] ` : ''}${t.title}`)
            .join('; ')
        : '';

      const passes = await assessProof({
        ai,
        input: {
          task,
          url: cleanUrl,
          note: cleanNote,
          proofText: extractedLinkText,
          ownerProfile,
          submitterProfile,
          ownerOpenTasksSummary: ownerTasks || null,
          file: primaryFile
            ? {
                bytes: primaryFile.bytes,
                mimeType: primaryFile.mimeType,
                filename: primaryFile.filename,
              }
            : null,
        },
      });

      for (const f of downloadedFiles) {
        f.bytes.fill(0);
      }

      for (let idx = 0; idx < passes.length; idx += 1) {
        const pass = passes[idx]!;
        const isFinalPass = idx === passes.length - 1;
        const passScore = computeScoreOutOf100(pass.assessment.score, pass.assessment.confidence);

        if (!isFinalPass) {
          await appendVerdict(db, {
            proofId: primaryProof.id,
            taskId: task.slackItemId,
            tier: 'assisted',
            outcome: 'needs_review',
            meetsCriteria: pass.assessment.meets_criteria,
            confidence: pass.assessment.confidence,
            aiScore: passScore,
            model: pass.model,
            summary: pass.assessment.summary,
            reasoning: `Initial pass on ${pass.model} scored ${passScore}/100 (confidence ${pass.assessment.confidence}); escalated to the configured capable model.`,
            missing: pass.assessment.missing || null,
            tokensIn: pass.tokensIn,
            tokensOut: pass.tokensOut,
            estimatedCostUsd: pass.estimatedCostUsd,
          });
          continue;
        }

        const { assessment } = pass;
        if (assessment.meets_criteria === 'yes' && passScore >= 80 && assessment.confidence >= 0.8) {
          await this.autoCloseTask({
            task,
            proofId: primaryProof.id,
            tier: 'assisted',
            summary: assessment.summary,
            reasoning: assessment.evidence || 'Meets criteria cleanly.',
            meetsCriteria: 'yes',
            confidence: assessment.confidence,
            aiScore: passScore,
            model: pass.model,
            tokensIn: pass.tokensIn,
            tokensOut: pass.tokensOut,
            estimatedCostUsd: pass.estimatedCostUsd,
            submittedBy: input.submittedBy,
            dmChannelId: input.dmChannelId,
            dmMessageTs: input.dmMessageTs,
          });
          return {
            proofId: primaryProof.id,
            outcome: 'approved',
            aiScore: passScore,
            summary: assessment.summary,
            reasoning: assessment.evidence,
            confidence: assessment.confidence,
          };
        }

        const outcome: VerdictOutcome =
          assessment.meets_criteria === 'cannot_tell' ? 'unverified' : 'needs_review';
        const tier = assessment.meets_criteria === 'cannot_tell' ? 'declared' : 'assisted';

        await this.routeToManagerReview({
          task,
          proofId: primaryProof.id,
          tier,
          outcome,
          meetsCriteria: assessment.meets_criteria,
          confidence: assessment.confidence,
          aiScore: passScore,
          model: pass.model,
          summary: assessment.summary,
          reasoning: assessment.evidence || 'Escalated for human review.',
          evidence: assessment.evidence,
          missing: assessment.missing,
          tokensIn: pass.tokensIn,
          tokensOut: pass.tokensOut,
          estimatedCostUsd: pass.estimatedCostUsd,
          submittedBy: input.submittedBy,
          proofUrl: cleanUrl,
          slackFilePermalink: primaryFile?.permalink ?? null,
        });

        return {
          proofId: primaryProof.id,
          outcome,
          aiScore: passScore,
          summary: assessment.summary,
          reasoning: assessment.evidence,
          missing: assessment.missing || null,
          confidence: assessment.confidence,
        };
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await recordAppEvent(db, {
        level: 'error',
        category: 'ai_verify',
        message: `AI proof verification failed for task ${task.slackItemId}: ${msg}`,
      });
      const fallbackSummary =
        'Proof received, but automated AI inspection hit an error; routed to manager review.';
      await this.routeToManagerReview({
        task,
        proofId: primaryProof.id,
        tier: 'declared',
        outcome: 'unverified',
        meetsCriteria: 'cannot_tell',
        confidence: 0,
        aiScore: 0,
        summary: fallbackSummary,
        reasoning: `AI error: ${msg}`,
        evidence: primaryFile?.filename ?? cleanUrl ?? cleanNote ?? 'Submitted',
        missing: 'Manual review required.',
        submittedBy: input.submittedBy,
        proofUrl: cleanUrl,
        slackFilePermalink: primaryFile?.permalink ?? null,
      });
      return {
        proofId: primaryProof.id,
        outcome: 'unverified',
        aiScore: 0,
        summary: fallbackSummary,
        missing: 'Manual review required.',
        confidence: 0,
      };
    }

    throw new Error('Unexpected end of proof pipeline');
  }

  private async autoCloseTask(input: {
    task: TaskRecord;
    proofId: number;
    tier: 'machine' | 'assisted';
    summary: string;
    reasoning: string;
    meetsCriteria?: 'yes';
    confidence?: number;
    aiScore?: number;
    model?: string;
    tokensIn?: number;
    tokensOut?: number;
    estimatedCostUsd?: number;
    submittedBy: string;
    dmChannelId?: string | null;
    dmMessageTs?: string | null;
  }): Promise<void> {
    const { config, db, slack, listRepo } = this.deps;
    const score = computeScoreOutOf100(input.aiScore, input.confidence ?? 1.0);

    await listRepo.updateTaskCells(input.task.slackListId, input.task.slackItemId, {
      status: 'Done',
    });
    await updateTaskLocalFields(db, input.task.slackItemId, { status: 'Done' });

    await appendVerdict(db, {
      proofId: input.proofId,
      taskId: input.task.slackItemId,
      tier: input.tier,
      outcome: 'approved',
      meetsCriteria: input.meetsCriteria ?? 'yes',
      confidence: input.confidence ?? 1.0,
      aiScore: score,
      model: input.model ?? null,
      summary: input.summary,
      reasoning: input.reasoning,
      tokensIn: input.tokensIn ?? 0,
      tokensOut: input.tokensOut ?? 0,
      estimatedCostUsd: input.estimatedCostUsd ?? 0,
    });

    const submitterLabel = input.submittedBy.startsWith('U')
      ? `<@${input.submittedBy}>`
      : input.submittedBy;

    await slack.postMessage({
      kind: 'dm',
      userId: config.PULSE_MANAGER_ID,
      text: `:white_check_mark: *Auto-closed (AI Score: ${score} / 100):* ${input.task.title} (${submitterLabel})\n${input.summary}`,
      contextLabel: `auto_close_manager:${input.task.slackItemId}`,
    });

    if (input.dmChannelId) {
      await slack.postMessage({
        kind: 'thread',
        channelId: input.dmChannelId,
        threadTs: input.dmMessageTs ?? undefined,
        text: `:white_check_mark: Marked *Done* (AI Score: *${score} / 100*) — ${input.summary}`,
        contextLabel: `auto_close_owner:${input.task.slackItemId}`,
      });
    }
  }

  private async routeToManagerReview(input: {
    task: TaskRecord;
    proofId: number;
    tier: 'assisted' | 'declared';
    outcome: 'needs_review' | 'unverified';
    meetsCriteria: 'yes' | 'partially' | 'no' | 'cannot_tell';
    confidence: number;
    aiScore?: number;
    model?: string;
    summary: string;
    reasoning: string;
    evidence: string;
    missing: string;
    tokensIn?: number;
    tokensOut?: number;
    estimatedCostUsd?: number;
    submittedBy: string;
    proofUrl: string | null;
    slackFilePermalink: string | null;
  }): Promise<void> {
    const score = computeScoreOutOf100(input.aiScore, input.confidence);
    await appendVerdict(this.deps.db, {
      proofId: input.proofId,
      taskId: input.task.slackItemId,
      tier: input.tier,
      outcome: input.outcome,
      meetsCriteria: input.meetsCriteria,
      confidence: input.confidence,
      aiScore: score,
      model: input.model ?? null,
      summary: input.summary,
      reasoning: input.reasoning,
      missing: input.missing || null,
      tokensIn: input.tokensIn ?? 0,
      tokensOut: input.tokensOut ?? 0,
      estimatedCostUsd: input.estimatedCostUsd ?? 0,
    });

    await this.notifyManagerForReview({ ...input, aiScore: score });
  }

  private async notifyManagerForReview(input: {
    task: TaskRecord;
    proofId: number;
    submittedBy: string;
    summary: string;
    meetsCriteria: string;
    confidence: number;
    aiScore?: number | null;
    evidence: string;
    missing: string;
    proofUrl: string | null;
    slackFilePermalink: string | null;
  }): Promise<void> {
    const dashboardUrl = createSignedDashboardUrl(this.deps.config);
    const score = computeScoreOutOf100(input.aiScore, input.confidence);
    const blocks = buildManagerReviewBlocks({
      ...input,
      aiScore: score,
      dashboardUrl,
    });
    await this.deps.slack.postMessage({
      kind: 'dm',
      userId: this.deps.config.PULSE_MANAGER_ID,
      text: `Proof review needed (AI Score: ${score} / 100): ${input.task.title} — ${input.summary}`,
      blocks,
      contextLabel: `review_queue:${input.task.slackItemId}`,
    });
  }
}
