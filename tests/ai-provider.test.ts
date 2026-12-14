import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import { parseStructuredJson, StructuredJsonParseError } from '../src/ai/json-parse.js';
import { OpenRouterCatalog, OpenRouterClient, parseCatalogModel } from '../src/ai/openrouter.js';
import { AiRouter } from '../src/ai/router.js';
import { isCostEfficient } from '../src/ai/types.js';
import { getAiSettings, saveAiSettings } from '../src/db/repositories/settings.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

const AssessmentSchema = z.object({
  summary: z.string(),
  meets_criteria: z.enum(['yes', 'partially', 'no', 'cannot_tell']),
  confidence: z.number(),
});

function catalogResponse(): Response {
  return new Response(
    JSON.stringify({
      data: [
        {
          id: 'cheap/text-only',
          name: 'Cheap Text',
          pricing: { prompt: '0.00000005', completion: '0.0000002' },
          architecture: { input_modalities: ['text'] },
          supported_parameters: ['response_format', 'max_tokens'],
        },
        {
          id: 'cheap/vision',
          name: 'Cheap Vision',
          pricing: { prompt: '0.0000001', completion: '0.0000004' },
          architecture: { input_modalities: ['text', 'image', 'file'] },
          supported_parameters: ['structured_outputs'],
        },
        {
          id: 'pricey/vision',
          name: 'Pricey Vision',
          pricing: { prompt: '0.00001', completion: '0.00003' },
          architecture: { input_modalities: ['text', 'image'] },
          supported_parameters: ['response_format'],
        },
        {
          id: 'no/schema-support',
          name: 'No Structured Output',
          pricing: { prompt: '0.00000001', completion: '0.00000001' },
          architecture: { input_modalities: ['text'] },
          supported_parameters: ['max_tokens'],
        },
        {
          id: 'openrouter/auto',
          name: 'Router',
          pricing: { prompt: '-1', completion: '-1' },
          architecture: { input_modalities: ['text'] },
          supported_parameters: ['response_format'],
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('Provider-agnostic AI layer', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('converts per-token catalog pricing to per-million and rejects unusable models', () => {
    const cheap = parseCatalogModel({
      id: 'cheap/text-only',
      name: 'Cheap Text',
      pricing: { prompt: '0.00000005', completion: '0.0000002' },
      architecture: { input_modalities: ['text'] },
      supported_parameters: ['response_format'],
    });
    expect(cheap?.inPerM).toBeCloseTo(0.05, 6);
    expect(cheap?.outPerM).toBeCloseTo(0.2, 6);
    expect(cheap?.vision).toBe(false);
    expect(isCostEfficient(cheap!)).toBe(true);

    const vision = parseCatalogModel({
      id: 'cheap/vision',
      pricing: { prompt: '0.0000001', completion: '0.0000004' },
      architecture: { input_modalities: ['text', 'image', 'file'] },
      supported_parameters: ['structured_outputs'],
    });
    expect(vision?.vision).toBe(true);
    expect(vision?.files).toBe(true);

    // Routers price at -1: cost attribution would silently break, so they are excluded.
    expect(
      parseCatalogModel({
        id: 'openrouter/auto',
        pricing: { prompt: '-1', completion: '-1' },
        supported_parameters: ['response_format'],
      }),
    ).toBeNull();

    // A pricey vision model parses fine but is not cost-efficient.
    const pricey = parseCatalogModel({
      id: 'pricey/vision',
      pricing: { prompt: '0.00001', completion: '0.00003' },
      architecture: { input_modalities: ['text', 'image'] },
      supported_parameters: ['response_format'],
    })!;
    expect(pricey.inPerM).toBeCloseTo(10, 6);
    expect(isCostEfficient(pricey)).toBe(false);
  });

  it('lists only models that can enforce a JSON schema, cheapest first', async () => {
    const catalog = new OpenRouterCatalog({ fetchImpl: async () => catalogResponse() });
    const models = await catalog.list();

    expect(models.map((m) => m.id)).toEqual([
      'cheap/text-only',
      'cheap/vision',
      'pricey/vision',
    ]);
    expect(models.some((m) => m.id === 'no/schema-support')).toBe(false);

    const pricing = await catalog.pricingFor('cheap/vision');
    expect(pricing?.inPerM).toBeCloseTo(0.1, 6);
  });

  it('sends OpenRouter a json_schema request, images as image_url and PDFs as file parts', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const client = new OpenRouterClient('sk-or-test', {
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({
            model: 'cheap/vision',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: 'ok',
                    meets_criteria: 'yes',
                    confidence: 0.9,
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 30, cost: 0.00042 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    const imageRes = await client.generate({
      model: 'cheap/vision',
      schemaName: 'proof_assessment',
      schema: AssessmentSchema,
      prompt: 'Assess this',
      file: { bytes: Buffer.from([1, 2, 3]), mimeType: 'image/png', filename: 'shot.png' },
      maxOutputTokens: 350,
    });

    expect(imageRes.data.meets_criteria).toBe('yes');
    // Cost comes from what OpenRouter actually charged, not a local guess.
    expect(imageRes.estimatedCostUsd).toBeCloseTo(0.00042, 6);
    expect(imageRes.tokensIn).toBe(120);

    const imageReq = requests[0]!;
    expect((imageReq.response_format as { type: string }).type).toBe('json_schema');
    expect((imageReq.provider as { require_parameters: boolean }).require_parameters).toBe(true);
    const imageParts = (imageReq.messages as Array<{ content: Array<{ type: string }> }>)[0]!
      .content;
    expect(imageParts.map((p) => p.type)).toEqual(['text', 'image_url']);

    await client.generate({
      model: 'cheap/vision',
      schemaName: 'proof_assessment',
      schema: AssessmentSchema,
      prompt: 'Assess this',
      file: { bytes: Buffer.from([4, 5]), mimeType: 'application/pdf', filename: 'report.pdf' },
      maxOutputTokens: 350,
      pdfEngine: 'mistral-ocr',
    });

    const pdfReq = requests[1]!;
    const pdfParts = (pdfReq.messages as Array<{ content: Array<{ type: string }> }>)[0]!.content;
    expect(pdfParts.map((p) => p.type)).toEqual(['text', 'file']);
    expect(pdfReq.plugins).toEqual([{ id: 'file-parser', pdf: { engine: 'mistral-ocr' } }]);

    // 'auto' sends no plugin at all, so OpenRouter prefers native reading over paid OCR.
    await client.generate({
      model: 'cheap/vision',
      schemaName: 'proof_assessment',
      schema: AssessmentSchema,
      prompt: 'Assess this',
      file: { bytes: Buffer.from([6]), mimeType: 'application/pdf', filename: 'r.pdf' },
      maxOutputTokens: 350,
      pdfEngine: 'auto',
    });
    expect(requests[2]!.plugins).toBeUndefined();
  });

  it('persists dashboard model choices and auto-picks the cheapest capable model', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    const config = createTestConfig({
      AI_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or-test',
      OPENROUTER_MODEL_CHEAP: '',
      OPENROUTER_MODEL_VISION: '',
    });

    const router = new AiRouter({
      config,
      db,
      fetchImpl: async () => catalogResponse(),
    });

    // No row yet: env defaults, and '' means auto.
    const initial = await router.settings();
    expect(initial.isDefault).toBe(true);
    expect(initial.provider).toBe('openrouter');

    // Auto-resolution picks the cheapest model that can do the job — and a vision
    // request must not land on a text-only model however cheap it is.
    expect(await router.resolveModel(initial, 'text')).toBe('cheap/text-only');
    expect(await router.resolveModel(initial, 'vision')).toBe('cheap/vision');

    // Costly models are hidden from the picker by default. Both providers are offered
    // whenever a key exists for them, so the manager can switch without a redeploy.
    const { models } = await router.availableModels();
    expect(models.filter((m) => m.provider === 'openrouter').map((m) => m.id)).toEqual([
      'cheap/text-only',
      'cheap/vision',
    ]);
    expect(models.some((m) => m.provider === 'gemini')).toBe(true);
    expect(models.some((m) => m.id === 'pricey/vision')).toBe(false);
    const all = await router.availableModels({ costEfficientOnly: false });
    expect(all.models.some((m) => m.id === 'pricey/vision')).toBe(true);

    // A dashboard save overrides the defaults and survives a reload.
    await saveAiSettings(
      db,
      {
        provider: 'openrouter',
        textModel: 'cheap/vision',
        visionModel: 'pricey/vision',
        maxOutputTokens: 300,
        pdfEngine: 'mistral-ocr',
      },
      'U_MGR',
    );
    router.invalidateSettings();

    const saved = await router.settings(true);
    expect(saved.isDefault).toBe(false);
    expect(saved.textModel).toBe('cheap/vision');
    expect(saved.pdfEngine).toBe('mistral-ocr');
    expect(saved.updatedBy).toBe('U_MGR');
    expect(await router.resolveModel(saved, 'vision')).toBe('pricey/vision');
  });

  it('falls back to env defaults when the stored settings row is malformed', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    await db.query(
      `INSERT INTO app_settings (key, value) VALUES ('ai', '{"provider":"not-a-provider"}'::jsonb)`,
    );

    const fallback = {
      provider: 'gemini' as const,
      textModel: 'gemini-3.1-flash-lite',
      visionModel: 'gemini-3.8-flash',
      maxOutputTokens: 350,
      pdfEngine: 'auto' as const,
    };
    const settings = await getAiSettings(db, fallback);

    expect(settings.provider).toBe('gemini');
    expect(settings.isDefault).toBe(true);
  });

  it('strips markdown fences in structured JSON and retries once on truncated JSON output', async () => {
    expect(parseStructuredJson('```json\n{"ok":true}\n```')).toEqual({ ok: true });
    expect(() => parseStructuredJson('{\n  "summary": "Unterminated')).toThrow(
      StructuredJsonParseError,
    );

    const calls: Array<Record<string, unknown>> = [];
    const client = new OpenRouterClient('sk-test', {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        calls.push(body);
        if (calls.length === 1) {
          return new Response(
            JSON.stringify({
              model: 'cheap/vision',
              choices: [
                {
                  message: { content: '{\n  "summary": "Unterminated string' },
                  finish_reason: 'length',
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 12 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            model: 'cheap/vision',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: 'Recovered full proof JSON on expanded retry budget.',
                    meets_criteria: 'yes',
                    confidence: 0.92,
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 105, completion_tokens: 45 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    const res = await client.generate({
      model: 'cheap/vision',
      schemaName: 'proof_assessment',
      schema: AssessmentSchema,
      prompt: 'Evaluate PDF',
      maxOutputTokens: 350,
    });

    expect(calls).toHaveLength(2);
    expect(Number(calls[1]!.max_tokens)).toBeGreaterThanOrEqual(4096);
    expect(res.data.meets_criteria).toBe('yes');
    expect(res.tokensIn).toBe(205);
    expect(res.tokensOut).toBe(57);
  });
});
