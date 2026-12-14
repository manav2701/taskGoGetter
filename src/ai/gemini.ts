import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { parseStructuredJson, StructuredJsonParseError } from './json-parse.js';
import type { AiClient, AiGenerateRequest, AiProviderName, AiResult, ModelOption } from './types.js';

const INLINE_MAX_BYTES = 20 * 1024 * 1024; // 20 MB per Pulse plan Section 8

/**
 * Pricing (USD per 1M tokens) from Pulse Plan Section 8. The plan notes the promotional
 * rates on the Gemini 3.x Flash line run to 31 December 2026 and roughly double after,
 * and says to budget on the post-promo numbers — so the rate is resolved against the
 * call date and every verdict stores the cost that actually applied.
 */
const PROMO_ENDS_AT = Date.UTC(2027, 0, 1); // 2027-01-01T00:00:00Z

interface ModelRates {
  promo: { inPerM: number; outPerM: number };
  standard: { inPerM: number; outPerM: number };
}

const LITE_RATES: ModelRates = {
  promo: { inPerM: 0.25, outPerM: 1.5 },
  standard: { inPerM: 0.5, outPerM: 3.0 },
};

const FLASH_RATES: ModelRates = {
  promo: { inPerM: 0.75, outPerM: 3.75 },
  standard: { inPerM: 1.5, outPerM: 7.5 },
};

const MODEL_RATES: Record<string, ModelRates> = {
  'gemini-3.1-flash-lite': LITE_RATES,
  'gemini-3.8-flash': FLASH_RATES,
};

export function geminiRatesFor(model: string, at: Date = new Date()): {
  inPerM: number;
  outPerM: number;
} {
  const rates = MODEL_RATES[model] ?? (model.includes('lite') ? LITE_RATES : FLASH_RATES);
  return at.getTime() < PROMO_ENDS_AT ? rates.promo : rates.standard;
}

export function estimateGeminiCostUsd(
  model: string,
  tokensIn: number,
  tokensOut: number,
  at: Date = new Date(),
): number {
  const { inPerM, outPerM } = geminiRatesFor(model, at);
  const cost = (tokensIn / 1_000_000) * inPerM + (tokensOut / 1_000_000) * outPerM;
  return Number(cost.toFixed(6));
}

/** Direct-to-Google options, offered alongside the live OpenRouter catalog. */
export function geminiModelOptions(at: Date = new Date()): ModelOption[] {
  return (['gemini-3.1-flash-lite', 'gemini-3.8-flash'] as const).map((id) => {
    const { inPerM, outPerM } = geminiRatesFor(id, at);
    return {
      provider: 'gemini' as AiProviderName,
      id,
      label: id === 'gemini-3.1-flash-lite' ? 'Gemini 3.1 Flash-Lite' : 'Gemini 3.8 Flash',
      vision: true,
      audio: true,
      files: true,
      structuredOutput: true,
      inPerM,
      outPerM,
    };
  });
}

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { fileUri: string; mimeType: string };
}

export class GeminiClient implements AiClient {
  readonly provider: AiProviderName = 'gemini';
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generate<T>(request: AiGenerateRequest<T>): Promise<AiResult<T>> {
    const parts: GeminiPart[] = [];
    let uploadedFileName: string | null = null;

    try {
      if (request.file) {
        const { bytes, mimeType, filename } = request.file;
        if (bytes.byteLength < INLINE_MAX_BYTES) {
          parts.push({ inlineData: { mimeType, data: bytes.toString('base64') } });
        } else {
          // Files >= 20MB go through the Gemini Files API and are deleted right after.
          const uploaded = await this.ai.files.upload({
            file: new Blob([new Uint8Array(bytes)], { type: mimeType }),
            config: { mimeType, displayName: filename },
          });
          if (!uploaded.uri) {
            throw new Error('Gemini Files API upload returned no file URI');
          }
          uploadedFileName = uploaded.name ?? null;
          parts.push({
            fileData: { fileUri: uploaded.uri, mimeType: uploaded.mimeType ?? mimeType },
          });
        }
      }

      const jsonSchema = z.toJSONSchema(request.schema);
      const minBudget = request.file ? 4096 : 2048;
      const firstBudget = Math.max(request.maxOutputTokens || minBudget, minBudget);

      const invoke = async (maxTokens: number, promptText: string) => {
        const turnParts: GeminiPart[] = [...parts, { text: promptText }];
        const response = await this.ai.models.generateContent({
          model: request.model,
          contents: [{ role: 'user', parts: turnParts }],
          config: {
            systemInstruction: request.systemInstruction,
            temperature: request.temperature ?? 0.1,
            maxOutputTokens: maxTokens,
            responseMimeType: 'application/json',
            responseJsonSchema: jsonSchema,
          },
        });
        const rawText = response.text ?? '';
        const finishReason = response.candidates?.[0]?.finishReason ?? '';
        const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
        const tokensOut = response.usageMetadata?.candidatesTokenCount ?? 0;
        return { rawText, finishReason, tokensIn, tokensOut };
      };

      let totalIn = 0;
      let totalOut = 0;
      const first = await invoke(firstBudget, request.prompt);
      totalIn += first.tokensIn;
      totalOut += first.tokensOut;

      let parsedRaw: unknown;
      try {
        if (!first.rawText) {
          throw new StructuredJsonParseError(
            `Gemini model ${request.model} returned an empty response`,
            '',
          );
        }
        if (first.finishReason === 'MAX_TOKENS') {
          parsedRaw = parseStructuredJson(first.rawText);
        } else {
          parsedRaw = parseStructuredJson(first.rawText);
        }
      } catch (err) {
        const shouldRetry =
          err instanceof StructuredJsonParseError || first.finishReason === 'MAX_TOKENS';
        if (!shouldRetry) throw err;

        const retryBudget = Math.max(firstBudget * 2, 8192);
        const retryPrompt = `${request.prompt}\n\nIMPORTANT: Output strictly valid, complete, compact JSON matching the schema. Properly escape all quotes and newlines inside string values and never truncate.`;
        const second = await invoke(retryBudget, retryPrompt);
        totalIn += second.tokensIn;
        totalOut += second.tokensOut;

        if (!second.rawText) {
          throw new Error(
            `Gemini model ${request.model} returned an empty response on retry (${err instanceof Error ? err.message : String(err)})`,
          );
        }
        parsedRaw = parseStructuredJson(second.rawText);
      }

      const data = request.schema.parse(parsedRaw);

      return {
        data,
        provider: 'gemini',
        model: request.model,
        tokensIn: totalIn,
        tokensOut: totalOut,
        estimatedCostUsd: estimateGeminiCostUsd(request.model, totalIn, totalOut),
      };
    } finally {
      if (uploadedFileName) {
        await this.ai.files.delete({ name: uploadedFileName }).catch(() => undefined);
      }
    }
  }
}
