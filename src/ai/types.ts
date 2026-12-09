import type { z } from 'zod';

/**
 * Provider-neutral AI contract.
 *
 * Pulse is deliberately model-agnostic: the only thing the verification pipeline needs
 * is "read this text (and maybe this file) and return JSON matching this schema, with
 * token counts so the bill stays attributable". Anything that can do that — Gemini
 * direct, or any model reachable through OpenRouter — is a valid provider.
 *
 * The one hard requirement is capability, not vendor: a model may only be handed an
 * image or a scanned PDF if it can actually read one (`vision`). Capability routing
 * lives in `router.ts`; the clients here just execute what they are given.
 */

export type AiProviderName = 'gemini' | 'openrouter';

/** What a request needs from the model, used to pick a model that can serve it. */
export type AiCapability = 'text' | 'vision' | 'audio';

export interface AiInputFile {
  bytes: Buffer;
  mimeType: string;
  filename: string;
}

export interface AiGenerateRequest<T> {
  model: string;
  /** Schema name sent to providers that require one (OpenRouter json_schema). */
  schemaName: string;
  schema: z.ZodType<T>;
  systemInstruction?: string;
  prompt: string;
  /** Optional proof file. Plain-text types are inlined as text by the caller. */
  file?: AiInputFile | null;
  maxOutputTokens: number;
  temperature?: number;
  /**
   * PDF parsing strategy, honoured by providers that expose one (OpenRouter).
   * 'auto' lets the provider prefer the model's native file reading and only fall
   * back to paid OCR when the model cannot read files itself — the cheapest default.
   */
  pdfEngine?: PdfEngine;
}

export type PdfEngine = 'auto' | 'native' | 'mistral-ocr';

export const PDF_ENGINES: PdfEngine[] = ['auto', 'native', 'mistral-ocr'];

export interface AiResult<T> {
  data: T;
  provider: AiProviderName;
  model: string;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
}

export interface AiClient {
  readonly provider: AiProviderName;
  generate<T>(request: AiGenerateRequest<T>): Promise<AiResult<T>>;
}

/** A model offered in the dashboard picker. */
export interface ModelOption {
  provider: AiProviderName;
  id: string;
  label: string;
  /** Can read images and scanned pages. */
  vision: boolean;
  /** Accepts spoken audio as input (used to transcribe a recorded request). */
  audio: boolean;
  /** Accepts PDFs/files natively (no separate OCR pass needed). */
  files: boolean;
  /** Enforces a JSON schema on the response. */
  structuredOutput: boolean;
  /** USD per 1M tokens. */
  inPerM: number;
  outPerM: number;
}

/** Cost per 1M tokens above which a model is not offered as a default choice. */
export const COST_EFFICIENT_INPUT_CEILING_PER_M = 1.0;
export const COST_EFFICIENT_OUTPUT_CEILING_PER_M = 5.0;

export function isCostEfficient(model: Pick<ModelOption, 'inPerM' | 'outPerM'>): boolean {
  return (
    model.inPerM <= COST_EFFICIENT_INPUT_CEILING_PER_M &&
    model.outPerM <= COST_EFFICIENT_OUTPUT_CEILING_PER_M
  );
}

export function formatPricePerM(usdPerM: number): string {
  if (usdPerM === 0) return 'free';
  if (usdPerM < 0.01) return `$${usdPerM.toFixed(4)}/M`;
  return `$${usdPerM.toFixed(2)}/M`;
}
