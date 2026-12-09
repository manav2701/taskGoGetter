import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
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

      parts.push({ text: request.prompt });

      const response = await this.ai.models.generateContent({
        model: request.model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: request.systemInstruction,
          temperature: request.temperature ?? 0.1,
          maxOutputTokens: request.maxOutputTokens,
          responseMimeType: 'application/json',
          responseJsonSchema: z.toJSONSchema(request.schema),
        },
      });

      const rawText = response.text;
      if (!rawText) {
        throw new Error(`Gemini model ${request.model} returned an empty response`);
      }

      const data = request.schema.parse(JSON.parse(rawText));
      const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
      const tokensOut = response.usageMetadata?.candidatesTokenCount ?? 0;

      return {
        data,
        provider: 'gemini',
        model: request.model,
        tokensIn,
        tokensOut,
        estimatedCostUsd: estimateGeminiCostUsd(request.model, tokensIn, tokensOut),
      };
    } finally {
      if (uploadedFileName) {
        await this.ai.files.delete({ name: uploadedFileName }).catch(() => undefined);
      }
    }
  }
}
