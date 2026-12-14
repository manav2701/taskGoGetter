import { z } from 'zod';
import type { TaskRecord } from '../types/domain.js';
import type { AiRouter } from './router.js';
import type { AiCapability } from './types.js';

export const ProofAssessmentSchema = z.object({
  summary: z
    .string()
    .min(1)
    .describe('2-3 sentences in plain English describing what was actually submitted'),
  meets_criteria: z.enum(['yes', 'partially', 'no', 'cannot_tell']),
  score: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'Integer score from 0 to 100 measuring how completely the proof meets the task and Done-when criteria (80-100 = complete, 50-79 = partial, 0-49 = insufficient)',
    ),
  confidence: z.number().min(0).max(1),
  evidence: z.string().describe('Specific facts in the proof supporting this assessment'),
  missing: z
    .string()
    .describe('What the done_when criteria asked for that is missing or unclear, or empty if none'),
});

export function computeScoreOutOf100(
  score?: number | null,
  confidence?: number | null,
): number {
  if (typeof score === 'number' && Number.isFinite(score)) {
    return Math.min(100, Math.max(0, Math.round(score)));
  }
  const conf = typeof confidence === 'number' && Number.isFinite(confidence) ? confidence : 0;
  return Math.min(100, Math.max(0, Math.round(conf * 100)));
}

export type ProofAssessment = z.infer<typeof ProofAssessmentSchema>;

export interface ProofVerificationPass {
  assessment: ProofAssessment;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
}

export interface ProofAssessmentInput {
  task: TaskRecord;
  proofText?: string | null;
  note?: string | null;
  url?: string | null;
  file?: {
    bytes: Buffer;
    mimeType: string;
    filename: string;
  } | null;
}

const TEXT_INLINE_MIME_PREFIXES = ['text/', 'application/json', 'application/xml'];

/** Needs a model that can read pictures of things: images, and PDFs that may be scans. */
export function needsVision(mimeType: string): boolean {
  return mimeType.startsWith('image/') || mimeType === 'application/pdf';
}

export function isPlainTextMime(mimeType: string): boolean {
  return TEXT_INLINE_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

/**
 * Reads submitted proof against the task's "done when" line.
 *
 * Capability, not vendor, decides the model: text and links go to the cheap text model,
 * images and PDFs to the vision model, and a low-confidence first pass escalates once.
 * Every pass is returned so the caller can record each one in `verdicts` — the bill
 * stays attributable even when a submission took two calls.
 */
export async function assessProof(deps: {
  ai: AiRouter;
  input: ProofAssessmentInput;
}): Promise<ProofVerificationPass[]> {
  const { ai, input } = deps;
  const { task, proofText, note, url, file } = input;

  const systemInstruction = [
    'You assess submitted task proof for a manager review workflow.',
    'Compare the submitted proof strictly against the task title and "done when" criteria.',
    'Assign an honest integer `score` from 0 to 100 (80-100 = meets all criteria cleanly, 50-79 = partial or needs human check, 0-49 = missing/unrelated).',
    'Be concise: summary must be 2-3 plain English sentences describing what was actually submitted.',
    'If the proof is unclear or insufficient to verify the criteria, set meets_criteria to "cannot_tell" or "partially" with honest confidence.',
    'Judge only what the proof actually shows. Never assume work exists because a link resolves.',
  ].join('\n');

  const promptSections = [
    `Task title: ${task.title}`,
    `Done when criteria: ${task.doneWhen || 'No explicit criteria specified'}`,
    url ? `Submitted URL: ${url}` : null,
    note ? `Submitter note: ${note}` : null,
    proofText ? `Content read from the submitted link or file:\n${proofText.slice(0, 16_000)}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');

  const runPass = async (capability: AiCapability): Promise<ProofVerificationPass> => {
    // A plain-text attachment is cheaper and more reliable read as text than as a file part.
    const inlineTextFile = file && isPlainTextMime(file.mimeType) ? file : null;
    const binaryFile = file && !inlineTextFile ? file : null;

    const prompt = inlineTextFile
      ? `${promptSections}\n\nAttached file (${inlineTextFile.filename}, ${inlineTextFile.mimeType}):\n${inlineTextFile.bytes
          .toString('utf8')
          .slice(0, 24_000)}`
      : binaryFile
        ? `${promptSections}\n\nAssess the attached file (${binaryFile.filename}).`
        : promptSections;

    const res = await ai.run(capability, {
      schemaName: 'proof_assessment',
      schema: ProofAssessmentSchema,
      systemInstruction,
      prompt,
      file: binaryFile,
      maxOutputTokens: 4096,
    });

    return {
      assessment: res.data,
      provider: res.provider,
      model: res.model,
      tokensIn: res.tokensIn,
      tokensOut: res.tokensOut,
      estimatedCostUsd: res.estimatedCostUsd,
    };
  };

  // Images and PDFs can only be read by a vision model, so they go straight there.
  if (file && needsVision(file.mimeType)) {
    return [await runPass('vision')];
  }

  const firstPass = await runPass('text');
  const passes = [firstPass];

  const needsEscalation =
    firstPass.assessment.confidence < 0.8 ||
    firstPass.assessment.meets_criteria === 'cannot_tell';

  if (needsEscalation) {
    const settings = await ai.settings();
    const textModel = await ai.resolveModel(settings, 'text');
    const visionModel = await ai.resolveModel(settings, 'vision');
    // Only worth a second call if it would actually reach a different model.
    if (textModel !== visionModel) {
      passes.push(await runPass('vision'));
    }
  }

  return passes;
}
