import { z } from 'zod';
import type {
  AiClient,
  AiGenerateRequest,
  AiProviderName,
  AiResult,
  ModelOption,
  PdfEngine,
} from './types.js';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

/**
 * OpenRouter speaks the OpenAI chat-completions dialect, so one client covers every
 * model on the platform. Three request shapes matter here:
 *
 *  - structured output: response_format { type: 'json_schema', json_schema: {...} },
 *    with provider.require_parameters so routing only lands on endpoints that honour it
 *  - images: a content part { type: 'image_url', image_url: { url: 'data:...;base64,...' } }
 *  - PDFs:   a content part { type: 'file', file: { filename, file_data: 'data:application/pdf;base64,...' } }
 *
 * PDF parsing engine is left unset by default ('auto'), because OpenRouter then prefers
 * the model's own native file reading and only falls back to paid OCR when the model
 * cannot read files at all. That is the cheapest correct behaviour; 'mistral-ocr' is
 * billed per page and is opt-in from the dashboard for scanned documents.
 */

interface ChatContentPart {
  type: 'text' | 'image_url' | 'file' | 'input_audio';
  text?: string;
  image_url?: { url: string };
  input_audio?: { data: string; format: string };
  file?: { filename: string; file_data: string };
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
  };
  model?: string;
  error?: { message?: string; code?: number | string };
}

function dataUrl(mimeType: string, bytes: Buffer): string {
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

function buildPlugins(pdfEngine: PdfEngine | undefined, isPdf: boolean) {
  if (!isPdf || !pdfEngine || pdfEngine === 'auto') return undefined;
  return [{ id: 'file-parser', pdf: { engine: pdfEngine } }];
}

export interface OpenRouterPricing {
  inPerM: number;
  outPerM: number;
}

export class OpenRouterClient implements AiClient {
  readonly provider: AiProviderName = 'openrouter';

  constructor(
    private readonly apiKey: string,
    private readonly deps: {
      fetchImpl?: typeof fetch;
      /** Resolves USD-per-1M-token pricing for a model, for cost attribution. */
      pricingFor?: (model: string) => Promise<OpenRouterPricing | null>;
      /** Sent as HTTP-Referer / X-Title so usage is identifiable in the OpenRouter dashboard. */
      appUrl?: string;
    } = {},
  ) {}

  async generate<T>(request: AiGenerateRequest<T>): Promise<AiResult<T>> {
    const fetchFn = this.deps.fetchImpl ?? fetch;
    const content: ChatContentPart[] = [{ type: 'text', text: request.prompt }];
    let isPdf = false;

    if (request.file) {
      const { mimeType, bytes, filename } = request.file;
      if (mimeType.startsWith('image/')) {
        content.push({ type: 'image_url', image_url: { url: dataUrl(mimeType, bytes) } });
      } else if (mimeType.startsWith('audio/')) {
        // OpenAI-style audio part: raw base64 (no data: prefix) plus a short format name.
        const format = mimeType.includes('mpeg') || mimeType.includes('mp3') ? 'mp3' : 'wav';
        content.push({
          type: 'input_audio',
          input_audio: { data: bytes.toString('base64'), format },
        });
      } else {
        isPdf = mimeType === 'application/pdf';
        content.push({
          type: 'file',
          file: { filename, file_data: dataUrl(mimeType, bytes) },
        });
      }
    }

    const body: Record<string, unknown> = {
      model: request.model,
      messages: [
        ...(request.systemInstruction
          ? [{ role: 'system', content: request.systemInstruction }]
          : []),
        { role: 'user', content },
      ],
      max_tokens: request.maxOutputTokens,
      temperature: request.temperature ?? 0.1,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: request.schemaName,
          strict: true,
          schema: z.toJSONSchema(request.schema),
        },
      },
      // Only route to endpoints that actually enforce the schema.
      provider: { require_parameters: true },
      // Ask for the real charged cost back, so attribution does not rely on our table.
      usage: { include: true },
    };

    const plugins = buildPlugins(request.pdfEngine, isPdf);
    if (plugins) body.plugins = plugins;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'Project Pulse',
    };
    if (this.deps.appUrl) headers['HTTP-Referer'] = this.deps.appUrl;

    const resp = await fetchFn(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });

    const payload = (await resp.json().catch(() => null)) as ChatCompletionResponse | null;

    if (!resp.ok || payload?.error) {
      const reason = payload?.error?.message ?? `HTTP ${resp.status} ${resp.statusText}`;
      throw new Error(`OpenRouter request failed for ${request.model}: ${reason}`);
    }

    const rawText = payload?.choices?.[0]?.message?.content;
    if (!rawText) {
      const finish = payload?.choices?.[0]?.finish_reason ?? 'unknown';
      throw new Error(
        `OpenRouter model ${request.model} returned no content (finish_reason=${finish})`,
      );
    }

    const data = request.schema.parse(JSON.parse(rawText));
    const tokensIn = payload?.usage?.prompt_tokens ?? 0;
    const tokensOut = payload?.usage?.completion_tokens ?? 0;

    // Prefer the cost OpenRouter actually charged; fall back to the catalog's rates.
    let estimatedCostUsd = typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null;
    if (estimatedCostUsd === null) {
      const pricing = (await this.deps.pricingFor?.(request.model)) ?? null;
      estimatedCostUsd = pricing
        ? (tokensIn / 1_000_000) * pricing.inPerM + (tokensOut / 1_000_000) * pricing.outPerM
        : 0;
    }

    return {
      data,
      provider: 'openrouter',
      model: payload?.model ?? request.model,
      tokensIn,
      tokensOut,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
    };
  }
}

/* ------------------------------------------------------------------ *
 * Live model catalog
 *
 * The dashboard picker is populated from OpenRouter itself rather than a
 * hardcoded list, so it stays correct as models and prices change, and so
 * "model agnostic" means any model on the platform rather than a list we
 * happened to think of. pricing.prompt / pricing.completion are USD *per
 * token* strings; "-1" marks router pseudo-models and "0" marks free ones.
 * ------------------------------------------------------------------ */

interface RawCatalogModel {
  id?: string;
  name?: string;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { input_modalities?: string[] };
  supported_parameters?: string[];
}

export function parseCatalogModel(raw: RawCatalogModel): ModelOption | null {
  if (!raw.id) return null;

  const promptPerToken = Number(raw.pricing?.prompt ?? 'NaN');
  const completionPerToken = Number(raw.pricing?.completion ?? 'NaN');
  if (!Number.isFinite(promptPerToken) || !Number.isFinite(completionPerToken)) return null;
  // Routers price at -1: their real cost is unknowable up front, so cost attribution
  // (and the monthly spend figure the plan asks for) would silently break.
  if (promptPerToken < 0 || completionPerToken < 0) return null;

  const modalities = raw.architecture?.input_modalities ?? [];
  const params = raw.supported_parameters ?? [];

  return {
    provider: 'openrouter',
    id: raw.id,
    label: raw.name ?? raw.id,
    vision: modalities.includes('image'),
    audio: modalities.includes('audio'),
    files: modalities.includes('file'),
    structuredOutput:
      params.includes('response_format') || params.includes('structured_outputs'),
    inPerM: promptPerToken * 1_000_000,
    outPerM: completionPerToken * 1_000_000,
  };
}

export class OpenRouterCatalog {
  private cache: { models: ModelOption[]; fetchedAt: number } | null = null;
  private readonly ttlMs = 6 * 60 * 60 * 1000;

  constructor(
    private readonly deps: { fetchImpl?: typeof fetch; apiKey?: string } = {},
  ) {}

  async list(forceRefresh = false): Promise<ModelOption[]> {
    if (!forceRefresh && this.cache && Date.now() - this.cache.fetchedAt < this.ttlMs) {
      return this.cache.models;
    }

    const fetchFn = this.deps.fetchImpl ?? fetch;
    const headers: Record<string, string> = {};
    if (this.deps.apiKey) headers.Authorization = `Bearer ${this.deps.apiKey}`;

    const resp = await fetchFn(`${OPENROUTER_BASE}/models`, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      throw new Error(`OpenRouter model catalog fetch failed: HTTP ${resp.status}`);
    }

    const payload = (await resp.json()) as { data?: RawCatalogModel[] };
    const models = (payload.data ?? [])
      .map(parseCatalogModel)
      .filter((m): m is ModelOption => m !== null)
      // Structured output is non-negotiable: the pipeline parses typed JSON.
      .filter((m) => m.structuredOutput)
      .sort((a, b) => a.inPerM - b.inPerM || a.id.localeCompare(b.id));

    this.cache = { models, fetchedAt: Date.now() };
    return models;
  }

  async pricingFor(modelId: string): Promise<OpenRouterPricing | null> {
    const models = await this.list().catch(() => [] as ModelOption[]);
    const hit = models.find((m) => m.id === modelId);
    return hit ? { inPerM: hit.inPerM, outPerM: hit.outPerM } : null;
  }
}
