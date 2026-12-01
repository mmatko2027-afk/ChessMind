import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { AnthropicProvider } from '../server/providers/anthropic.ts';
import { type AIProvider } from '../server/providers/base.ts';
import {
  ProviderAuthenticationError,
  ProviderRateLimitError,
  ProviderUnavailableError,
} from '../server/providers/errors.ts';
import { aiProviderManager } from '../server/providers/manager.ts';
import { OpenAIProvider } from '../server/providers/openai.ts';
import { AIGateway } from '../server/services/AIGateway.ts';
import { store } from '../server/storage/store.ts';
import { usageRepository } from '../server/storage/usageRepository.ts';
import { aiUsage } from '../server/telemetry/telemetryService.ts';
import type { ProviderRequest, ProviderResult } from '../server/types.ts';

let server: http.Server;
let baseUrl = '';
let tempDir = '';
const realFetch = globalThis.fetch.bind(globalThis);

const sampleRequest: ProviderRequest = {
  question: 'Оціни позицію',
  position: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
  fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
  request_id: 'pr3-req-1',
  user_id: 'usr-pr3',
  level: 'intermediate',
};

async function reqJson(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await realFetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

describe('PR3: Dynamic AIProviderManager, Multi-Provider Failover, CircuitBreaker & Live Admin Config', () => {
  const origOpenAiKey = process.env.OPENAI_API_KEY;
  const origAnthropicKey = process.env.ANTHROPIC_API_KEY;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chessmind-pr3-'));
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    store.configurePathForTest(path.join(tempDir, `store-${Date.now()}-${Math.random()}.json`));
    usageRepository.configurePathForTest(path.join(tempDir, `usage-${Date.now()}-${Math.random()}.json`));
    aiProviderManager.configurePathForTest(path.join(tempDir, `ai-cfg-${Date.now()}-${Math.random()}.json`));
    aiUsage.request_count = 0;
    aiUsage.total_cost = 0;
    aiUsage.error_count = 0;
    aiUsage.fallback_triggered_count = 0;
    aiUsage.by_model = {};
    vi.restoreAllMocks();
    if (origOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = origOpenAiKey;
    if (origAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = origAnthropicKey;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (origOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = origOpenAiKey;
    if (origAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = origAnthropicKey;
  });

  it('parses OpenAI and Anthropic responses and maps HTTP 401/429/503 errors accurately', async () => {
    process.env.OPENAI_API_KEY = 'test-openai-key';
    process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

    const openai = new OpenAIProvider('gpt-4o-mini', 'https://api.openai.com/v1');
    const anthropic = new AnthropicProvider('claude-3-5-haiku-latest');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('api.openai.com')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: 'Центр під контролем білих.',
                    suggestion: 'Розвивайте коня на f3.',
                    has_enough_data: true,
                    missing_information: [],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 110, completion_tokens: 45 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.anthropic.com')) {
        return new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: '```json\n{"answer":"Гарний розвиток.","suggestion":"Зіграйте Bc4.","has_enough_data":true,"missing_information":[]}\n```',
              },
            ],
            usage: { input_tokens: 95, output_tokens: 55 },
          }),
          { status: 200 },
        );
      }
      return realFetch(input);
    });

    const oaRes = await openai.explain(sampleRequest);
    expect(oaRes.provider).toBe('openai');
    expect(oaRes.output.suggestion).toBe('Розвивайте коня на f3.');
    expect(oaRes.total_tokens).toBe(155);

    const antRes = await anthropic.explain(sampleRequest);
    expect(antRes.provider).toBe('anthropic');
    expect(antRes.output.suggestion).toBe('Зіграйте Bc4.');
    expect(antRes.total_tokens).toBe(150);

    // HTTP error mapping
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
    await expect(openai.explain(sampleRequest)).rejects.toBeInstanceOf(ProviderRateLimitError);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('bad key', { status: 401 }));
    await expect(anthropic.explain(sampleRequest)).rejects.toBeInstanceOf(ProviderAuthenticationError);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('down', { status: 503 }));
    await expect(openai.explain(sampleRequest)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('filters incompatible providers by task_type (voice/stt/tts never routed to text-only providers)', async () => {
    process.env.OPENAI_API_KEY = 'test-openai-key';
    process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

    aiProviderManager.updateConfig({
      primary_provider: 'openai',
      primary_model: 'gpt-4o-mini',
      fallback_provider: 'anthropic',
      fallback_model: 'claude-3-5-haiku-latest',
      secondary_fallbacks: [],
      allow_local_fallback: true,
    });

    const voiceCandidates = aiProviderManager.buildCandidateChain('voice', true);
    const providersInVoice = voiceCandidates.map((c) => c.provider);
    expect(providersInVoice).not.toContain('openai');
    expect(providersInVoice).not.toContain('anthropic');

    const sttCandidates = aiProviderManager.buildCandidateChain('stt', true);
    expect(sttCandidates.map((c) => c.provider)).not.toContain('openai');
    expect(sttCandidates.map((c) => c.provider)).not.toContain('anthropic');

    const textCandidates = aiProviderManager.buildCandidateChain('text', true);
    expect(textCandidates[0].provider).toBe('openai');
  });

  it('executes automatic multi-tier failover, counts retries/switches, and opens/resets CircuitBreaker', async () => {
    let customPrimaryCalls = 0;
    let customSecondaryCalls = 0;

    const flakyPrimary: AIProvider = {
      name: 'custom-primary',
      supportedTasks: ['text', 'analysis'],
      isConfigured: () => true,
      getDefaultModel: () => 'custom-p1',
      async explain(): Promise<ProviderResult> {
        customPrimaryCalls += 1;
        throw new ProviderRateLimitError('429 limit reached');
      },
    };

    const brokenFallback: AIProvider = {
      name: 'custom-fallback',
      supportedTasks: ['text', 'analysis'],
      isConfigured: () => true,
      getDefaultModel: () => 'custom-f1',
      async explain(): Promise<ProviderResult> {
        throw new ProviderUnavailableError('503 temporary outage');
      },
    };

    const healthySecondary: AIProvider = {
      name: 'custom-secondary',
      supportedTasks: ['text', 'analysis'],
      isConfigured: () => true,
      getDefaultModel: () => 'custom-s1',
      async explain(_req, modelOverride): Promise<ProviderResult> {
        customSecondaryCalls += 1;
        return {
          output: {
            answer: 'Відповідь резервної моделі.',
            suggestion: 'Nf3',
            has_enough_data: true,
            missing_information: [],
          },
          provider: 'custom-secondary',
          model: modelOverride || 'custom-s1',
          input_tokens: 40,
          output_tokens: 30,
          total_tokens: 70,
          cost: 0.001,
        };
      },
    };

    aiProviderManager.registerProvider(flakyPrimary);
    aiProviderManager.registerProvider(brokenFallback);
    aiProviderManager.registerProvider(healthySecondary);

    aiProviderManager.updateConfig({
      primary_provider: 'custom-primary',
      primary_model: 'custom-p1',
      fallback_provider: 'custom-fallback',
      fallback_model: 'custom-f1',
      secondary_fallbacks: [{ provider: 'custom-secondary', model: 'custom-s1' }],
      fallback_enabled: true,
      max_retries: 1,
      circuit_breaker_threshold: 2,
      circuit_breaker_cooldown_ms: 60_000,
    });

    const gw = new AIGateway();
    const res1 = await gw.explain(sampleRequest, 'text');
    expect(res1.provider).toBe('custom-secondary');
    expect(res1.fallback_used).toBe(true);
    expect(res1.switched_from_model).toBe('custom-p1');
    expect(res1.retry_count).toBeGreaterThanOrEqual(2);
    expect(customPrimaryCalls).toBe(1); // 429 switches immediately without retrying same model
    expect(customSecondaryCalls).toBe(1);

    // Second call opens custom-primary circuit (threshold = 2)
    await gw.explain(sampleRequest, 'text');
    const circuits = aiProviderManager.getCircuitStatuses();
    const primaryCircuit = circuits.find((c) => c.key === 'custom-primary:custom-p1');
    expect(primaryCircuit?.state).toBe('open');

    // Third call bypasses custom-primary completely because its circuit is open
    const callsBeforeSkip = customPrimaryCalls;
    await gw.explain(sampleRequest, 'text');
    expect(customPrimaryCalls).toBe(callsBeforeSkip);

    // Reset circuits restores eligibility
    aiProviderManager.resetCircuits('custom-primary:custom-p1');
    const afterReset = aiProviderManager.buildCandidateChain('text', true);
    expect(afterReset[0].provider).toBe('custom-primary');
  });

  it('allows admin to inspect and live-update AI routing config with RBAC and audit logging', async () => {
    const player = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'Player3', email: 'player-pr3@example.com', password: 'Password123' },
    });
    const playerToken = player.data.access_token as string;

    const deniedGet = await reqJson('/api/admin/ai-config', { token: playerToken });
    expect(deniedGet.status).toBe(403);

    const deniedPatch = await reqJson('/api/admin/ai-config', {
      method: 'PATCH',
      token: playerToken,
      body: { primary_provider: 'openai', primary_model: 'gpt-4o' },
    });
    expect(deniedPatch.status).toBe(403);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/tokeninfo')) {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-admin-pr3',
            email: 'chess.m.m.mind@gmail.com',
            email_verified: true,
            name: 'Марина',
            iss: 'https://accounts.google.com',
            exp: String(Math.floor(Date.now() / 1000) + 3600),
          }),
          { status: 200 },
        );
      }
      return realFetch(input, init);
    });

    const admin = await reqJson('/api/auth/google/verify', {
      method: 'POST',
      body: { id_token: 'admin-pr3-token' },
    });
    const adminToken = admin.data.access_token as string;

    const getRes = await reqJson('/api/admin/ai-config', { token: adminToken });
    expect(getRes.status).toBe(200);
    expect(Array.isArray(getRes.data.providers)).toBe(true);

    const patchRes = await reqJson('/api/admin/ai-config', {
      method: 'PATCH',
      token: adminToken,
      body: {
        primary_provider: 'anthropic',
        primary_model: 'claude-3-5-sonnet-latest',
        max_retries: 2,
      },
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.config.primary_provider).toBe('anthropic');
    expect(patchRes.data.config.primary_model).toBe('claude-3-5-sonnet-latest');
    expect(patchRes.data.config.max_retries).toBe(2);

    const resetRes = await reqJson('/api/admin/ai-config/reset-circuits', {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(resetRes.status).toBe(200);

    const auditRes = await reqJson('/api/admin/audit-logs', { token: adminToken });
    expect(auditRes.status).toBe(200);
    expect(
      auditRes.data.logs.some((log: { action: string }) => log.action === 'UPDATE_AI_ROUTING_CONFIG'),
    ).toBe(true);
  });
});
