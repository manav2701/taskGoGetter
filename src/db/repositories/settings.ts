import { z } from 'zod';
import type { SqlExecutor } from '../pool.js';
import type { AiProviderName, PdfEngine } from '../../ai/types.js';

export const AI_SETTINGS_KEY = 'ai';

export const AiSettingsSchema = z.object({
  provider: z.enum(['gemini', 'openrouter']),
  /** Model for text and link proof, and for task drafting. '' = auto-pick cheapest. */
  textModel: z.string(),
  /** Model for images and scanned PDFs; must be vision-capable. '' = auto-pick cheapest. */
  visionModel: z.string(),
  /** Model that transcribes a recorded request; must accept audio. '' = auto-pick. */
  audioModel: z.string().default(''),
  maxOutputTokens: z.number().int().positive().max(4000),
  pdfEngine: z.enum(['auto', 'native', 'mistral-ocr']),
});

export type AiSettings = z.infer<typeof AiSettingsSchema>;

export interface AiSettingsRecord extends AiSettings {
  updatedAt: Date | null;
  updatedBy: string | null;
  /** True when no row exists yet and env defaults are being used. */
  isDefault: boolean;
}

export function defaultAiSettings(env: {
  AI_PROVIDER: AiProviderName;
  GEMINI_MODEL_CHEAP: string;
  GEMINI_MODEL_CAPABLE: string;
  OPENROUTER_MODEL_CHEAP: string;
  OPENROUTER_MODEL_VISION: string;
  OPENROUTER_MODEL_AUDIO: string;
  GEMINI_MAX_OUTPUT_TOKENS: number;
  AI_PDF_ENGINE: PdfEngine;
}): AiSettings {
  const openrouter = env.AI_PROVIDER === 'openrouter';
  return {
    provider: env.AI_PROVIDER,
    textModel: openrouter ? env.OPENROUTER_MODEL_CHEAP : env.GEMINI_MODEL_CHEAP,
    visionModel: openrouter ? env.OPENROUTER_MODEL_VISION : env.GEMINI_MODEL_CAPABLE,
    audioModel: openrouter ? env.OPENROUTER_MODEL_AUDIO : env.GEMINI_MODEL_CAPABLE,
    maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    pdfEngine: env.AI_PDF_ENGINE,
  };
}

export async function getAiSettings(
  db: SqlExecutor,
  fallback: AiSettings,
): Promise<AiSettingsRecord> {
  const res = await db.query<{
    value: unknown;
    updated_at: Date | string;
    updated_by: string | null;
  }>(`SELECT value, updated_at, updated_by FROM app_settings WHERE key = $1`, [AI_SETTINGS_KEY]);

  const row = res.rows[0];
  if (!row) {
    return { ...fallback, updatedAt: null, updatedBy: null, isDefault: true };
  }

  const raw = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  const parsed = AiSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    // A malformed row must never take the AI layer down; fall back to env defaults.
    return { ...fallback, updatedAt: null, updatedBy: null, isDefault: true };
  }

  return {
    ...parsed.data,
    updatedAt: new Date(row.updated_at),
    updatedBy: row.updated_by,
    isDefault: false,
  };
}

export async function saveAiSettings(
  db: SqlExecutor,
  settings: AiSettings,
  updatedBy: string | null,
): Promise<void> {
  const validated = AiSettingsSchema.parse(settings);
  await db.query(
    `
    INSERT INTO app_settings (key, value, updated_by)
    VALUES ($1, $2::jsonb, $3)
    ON CONFLICT (key) DO UPDATE SET
      value = EXCLUDED.value,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
    `,
    [AI_SETTINGS_KEY, JSON.stringify(validated), updatedBy],
  );
}
