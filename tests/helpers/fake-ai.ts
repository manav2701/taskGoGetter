import type { AiRouter } from '../../src/ai/router.js';
import type {
  AiCapability,
  AiGenerateRequest,
  AiProviderName,
  AiResult,
} from '../../src/ai/types.js';
import type { AiSettingsRecord } from '../../src/db/repositories/settings.js';

export interface FakeAiCall {
  capability: AiCapability;
  model: string;
  schemaName: string;
  prompt: string;
  hasFile: boolean;
  fileMimeType: string | null;
}

export interface FakeAiOptions {
  configured?: boolean;
  provider?: AiProviderName;
  textModel?: string;
  visionModel?: string;
  /** Returns the structured payload the model would have produced. */
  respond: (call: FakeAiCall) => {
    data: unknown;
    tokensIn?: number;
    tokensOut?: number;
    estimatedCostUsd?: number;
  };
}

/**
 * A stand-in for AiRouter that records what capability each call asked for and which
 * model that resolved to. Tests assert on routing (text vs vision) rather than on a
 * vendor SDK, which is the point of the provider-agnostic layer.
 */
export function createFakeAiRouter(options: FakeAiOptions): {
  ai: AiRouter;
  calls: FakeAiCall[];
} {
  const calls: FakeAiCall[] = [];
  const provider = options.provider ?? 'gemini';
  const textModel = options.textModel ?? 'gemini-3.1-flash-lite';
  const visionModel = options.visionModel ?? 'gemini-3.8-flash';

  const settings: AiSettingsRecord = {
    provider,
    textModel,
    visionModel,
    maxOutputTokens: 350,
    pdfEngine: 'auto',
    updatedAt: null,
    updatedBy: null,
    isDefault: true,
  };

  const fake = {
    configured: options.configured ?? true,
    catalog: null,

    async settings(): Promise<AiSettingsRecord> {
      return settings;
    },

    invalidateSettings(): void {},

    async resolveModel(_s: AiSettingsRecord, capability: AiCapability): Promise<string> {
      return capability === 'vision' ? visionModel : textModel;
    },

    async run<T>(
      capability: AiCapability,
      request: Omit<AiGenerateRequest<T>, 'model' | 'maxOutputTokens' | 'pdfEngine'> & {
        maxOutputTokens?: number;
      },
    ): Promise<AiResult<T>> {
      const model = capability === 'vision' ? visionModel : textModel;
      const call: FakeAiCall = {
        capability,
        model,
        schemaName: request.schemaName,
        prompt: request.prompt,
        hasFile: Boolean(request.file),
        fileMimeType: request.file?.mimeType ?? null,
      };
      calls.push(call);

      const result = options.respond(call);
      return {
        data: result.data as T,
        provider,
        model,
        tokensIn: result.tokensIn ?? 100,
        tokensOut: result.tokensOut ?? 40,
        estimatedCostUsd: result.estimatedCostUsd ?? 0.0001,
      };
    },

    async availableModels(): Promise<{ models: never[]; catalogError: null }> {
      return { models: [], catalogError: null };
    },
  };

  return { ai: fake as unknown as AiRouter, calls };
}
