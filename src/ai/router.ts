import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import {
  defaultAiSettings,
  getAiSettings,
  type AiSettings,
  type AiSettingsRecord,
} from '../db/repositories/settings.js';
import { assertAiWithinBudget } from '../db/repositories/usage.js';
import { GeminiClient, geminiModelOptions } from './gemini.js';
import { OpenRouterCatalog, OpenRouterClient } from './openrouter.js';
import {
  isCostEfficient,
  type AiCapability,
  type AiClient,
  type AiGenerateRequest,
  type AiResult,
  type ModelOption,
} from './types.js';

/**
 * Resolves "which model should answer this?" at call time.
 *
 * Two things are deliberately separated:
 *   - capability: a request that carries an image or a scanned PDF must go to a model
 *     that can read one. The router picks the configured vision model for those and the
 *     cheap text model for everything else, which is the plan's Flash-Lite-by-default
 *     rule generalised to any provider.
 *   - identity: which concrete model that is comes from the dashboard setting, not from
 *     the code, so swapping providers or models needs no redeploy.
 *
 * Settings are read per call with a short cache, so a dashboard change takes effect on
 * the next proof without restarting the service.
 */
export class AiRouter {
  private clients = new Map<string, AiClient>();
  private settingsCache: { value: AiSettingsRecord; at: number } | null = null;
  private readonly settingsTtlMs = 30_000;
  readonly catalog: OpenRouterCatalog | null;

  constructor(
    private readonly deps: {
      config: AppConfig;
      db: SqlExecutor;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.catalog = deps.config.OPENROUTER_API_KEY
      ? new OpenRouterCatalog({
          apiKey: deps.config.OPENROUTER_API_KEY,
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        })
      : null;
  }

  private envDefaults(): AiSettings {
    return defaultAiSettings(this.deps.config);
  }

  /** True when at least one provider has a key configured. */
  get configured(): boolean {
    return Boolean(this.deps.config.GEMINI_API_KEY || this.deps.config.OPENROUTER_API_KEY);
  }

  async settings(forceRefresh = false): Promise<AiSettingsRecord> {
    if (
      !forceRefresh &&
      this.settingsCache &&
      Date.now() - this.settingsCache.at < this.settingsTtlMs
    ) {
      return this.settingsCache.value;
    }
    const value = await getAiSettings(this.deps.db, this.envDefaults());
    this.settingsCache = { value, at: Date.now() };
    return value;
  }

  invalidateSettings(): void {
    this.settingsCache = null;
  }

  private clientFor(provider: 'gemini' | 'openrouter'): AiClient {
    const cached = this.clients.get(provider);
    if (cached) return cached;

    let client: AiClient;
    if (provider === 'openrouter') {
      const key = this.deps.config.OPENROUTER_API_KEY;
      if (!key) {
        throw new Error('OPENROUTER_API_KEY is not configured but provider is set to openrouter');
      }
      client = new OpenRouterClient(key, {
        ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
        ...(this.catalog ? { pricingFor: (m) => this.catalog!.pricingFor(m) } : {}),
        ...(this.deps.config.BASE_URL ? { appUrl: this.deps.config.BASE_URL } : {}),
      });
    } else {
      const key = this.deps.config.GEMINI_API_KEY;
      if (!key) {
        throw new Error('GEMINI_API_KEY is not configured but provider is set to gemini');
      }
      client = new GeminiClient(key);
    }

    this.clients.set(provider, client);
    return client;
  }

  /**
   * Turns a setting into a concrete model id. An empty setting means "auto": take the
   * cheapest model in the live catalog that can serve this capability, so Pulse never
   * depends on a model id staying available.
   */
  async resolveModel(settings: AiSettings, capability: AiCapability): Promise<string> {
    const configured =
      capability === 'vision'
        ? settings.visionModel
        : capability === 'audio'
          ? settings.audioModel
          : settings.textModel;
    if (configured.trim()) return configured.trim();

    if (settings.provider === 'gemini') {
      // Reading images and hearing speech both want the stronger model; plain text
      // drafting and link checks run on the cheap one.
      return capability === 'text'
        ? this.deps.config.GEMINI_MODEL_CHEAP
        : this.deps.config.GEMINI_MODEL_CAPABLE;
    }

    if (!this.catalog) {
      throw new Error('OpenRouter catalog unavailable and no model configured');
    }

    const models = await this.catalog.list();
    const canServe = (m: ModelOption): boolean =>
      capability === 'vision' ? m.vision : capability === 'audio' ? m.audio : true;
    const eligible = models.filter(canServe).filter(isCostEfficient);

    const pick = eligible[0] ?? models.find(canServe);
    if (!pick) {
      throw new Error(
        `No OpenRouter model found that supports structured output${
          capability === 'vision' ? ' and image input' : capability === 'audio' ? ' and audio input' : ''
        }`,
      );
    }
    return pick.id;
  }

  /**
   * Runs a request on whichever model the dashboard has selected for this capability.
   * `model`, `maxOutputTokens` and `pdfEngine` are filled in here, so callers describe
   * the job and never name a vendor.
   */
  async run<T>(
    capability: AiCapability,
    request: Omit<AiGenerateRequest<T>, 'model' | 'maxOutputTokens' | 'pdfEngine'> & {
      maxOutputTokens?: number;
    },
  ): Promise<AiResult<T>> {
    const settings = await this.settings();
    await assertAiWithinBudget(this.deps.db, this.deps.config, settings);
    const client = this.clientFor(settings.provider);
    const model = await this.resolveModel(settings, capability);

    return client.generate<T>({
      ...request,
      model,
      maxOutputTokens: request.maxOutputTokens ?? settings.maxOutputTokens,
      pdfEngine: settings.pdfEngine,
    });
  }

  /**
   * Models offerable in the dashboard picker: the live OpenRouter catalog plus the
   * direct Gemini options. `costEfficientOnly` keeps the list to models that are cheap
   * enough for this workload, which is the default the plan's budget assumes.
   */
  async availableModels(options: { costEfficientOnly?: boolean } = {}): Promise<{
    models: ModelOption[];
    catalogError: string | null;
  }> {
    const costEfficientOnly = options.costEfficientOnly ?? true;
    const models: ModelOption[] = [];
    let catalogError: string | null = null;

    if (this.deps.config.GEMINI_API_KEY) {
      models.push(...geminiModelOptions());
    }

    if (this.catalog) {
      try {
        models.push(...(await this.catalog.list()));
      } catch (error) {
        catalogError = error instanceof Error ? error.message : String(error);
      }
    }

    const filtered = costEfficientOnly ? models.filter(isCostEfficient) : models;
    return { models: filtered, catalogError };
  }
}
