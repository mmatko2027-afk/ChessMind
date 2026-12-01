import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { MockAIProvider } from '../server/providers/mock.ts';
import { AIGateway } from '../server/services/AIGateway.ts';
import { store } from '../server/storage/store.ts';
import { usageRepository } from '../server/storage/usageRepository.ts';

let server: http.Server;
let baseUrl = '';
let tempDir = '';
const realFetch = globalThis.fetch.bind(globalThis);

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

describe('PR2: Persistent AI Usage Dashboard, Quotas, Period/User/Provider Filters & RBAC', () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chessmind-pr2-'));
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
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('tracks real AIGateway events and aggregates by period, user, provider, errors, retries, and switches', async () => {
    const mock = new MockAIProvider();
    const gw = new AIGateway(mock, mock);
    await gw.explain({
      question: 'Оціни позицію',
      position: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      request_id: 'pr2-req-1',
      user_id: 'usr-a',
    });

    const now = new Date('2026-11-30T12:00:00Z');
    usageRepository.recordEvent({
      timestamp: '2026-11-30T10:00:00Z',
      user_id: 'usr-a',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      task_type: 'text',
      input_tokens: 120,
      output_tokens: 80,
      cost: 0.012,
      latency_ms: 420,
      success: true,
      retry_count: 1,
      switched_from_model: null,
      request_id: 'r-today',
    });
    usageRepository.recordEvent({
      timestamp: '2026-11-26T10:00:00Z',
      user_id: 'usr-b',
      provider: 'openai',
      model: 'gpt-4o-mini',
      task_type: 'text',
      input_tokens: 300,
      output_tokens: 150,
      cost: 0.03,
      latency_ms: 880,
      success: false,
      error_kind: 'rate_limit',
      retry_count: 2,
      switched_from_model: 'gemini-4-hydrogen',
      fallback_used: true,
      request_id: 'r-week',
    });
    usageRepository.recordEvent({
      timestamp: '2026-10-15T10:00:00Z',
      user_id: 'usr-b',
      provider: 'anthropic',
      model: 'claude-3-5-haiku',
      task_type: 'analysis',
      input_tokens: 500,
      output_tokens: 200,
      cost: 0.05,
      latency_ms: 600,
      success: true,
      retry_count: 0,
      request_id: 'r-old',
    });

    const weekDash = usageRepository.getDashboard({ period: 'week', now });
    expect(weekDash.by_provider.length).toBeGreaterThanOrEqual(2);
    expect(weekDash.summary.retry_count).toBeGreaterThanOrEqual(3);
    expect(weekDash.summary.switch_count).toBe(1);
    expect(weekDash.summary.error_count).toBe(1);

    const allDash = usageRepository.getDashboard({ period: 'all', now });
    expect(allDash.by_provider.map((p) => p.provider)).toEqual(
      expect.arrayContaining(['gemini', 'openai', 'anthropic', 'mock']),
    );

    const userBDash = usageRepository.getDashboard({ period: 'all', userId: 'usr-b', now });
    expect(userBDash.summary.requests).toBe(2);
    expect(userBDash.summary.total_cost).toBeCloseTo(0.08, 5);

    const openaiDash = usageRepository.getDashboard({ period: 'all', provider: 'openai', now });
    expect(openaiDash.summary.requests).toBe(1);
    expect(openaiDash.by_model[0].model).toBe('gpt-4o-mini');
  });

  it('protects AI Usage Dashboard & quota controls with Admin RBAC and computes remaining daily/monthly limits', async () => {
    const player = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'Player', email: 'player-pr2@example.com', password: 'Password123' },
    });
    const playerToken = player.data.access_token as string;

    const deniedDash = await reqJson('/api/admin/usage/dashboard', { token: playerToken });
    expect(deniedDash.status).toBe(403);

    const deniedLimits = await reqJson('/api/admin/usage/limits', {
      method: 'PATCH',
      token: playerToken,
      body: { daily_request_limit: 999 },
    });
    expect(deniedLimits.status).toBe(403);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/tokeninfo')) {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-admin-pr2',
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
      body: { id_token: 'admin-pr2-token' },
    });
    const adminToken = admin.data.access_token as string;

    const patchRes = await reqJson('/api/admin/usage/limits', {
      method: 'PATCH',
      token: adminToken,
      body: {
        daily_request_limit: 50,
        daily_budget_usd: 2.5,
        monthly_request_limit: 500,
        monthly_budget_usd: 25,
      },
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.quotas.daily_request_limit).toBe(50);

    usageRepository.recordEvent({
      user_id: admin.data.user.user_id,
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      task_type: 'text',
      input_tokens: 100,
      output_tokens: 50,
      cost: 0.25,
      latency_ms: 300,
      success: true,
      request_id: 'pr2-http-1',
    });

    const dashRes = await reqJson('/api/admin/usage/dashboard?period=today', {
      token: adminToken,
    });
    expect(dashRes.status).toBe(200);
    expect(dashRes.data.quota_status.daily_requests_used).toBe(1);
    expect(dashRes.data.quota_status.daily_requests_remaining).toBe(49);
    expect(dashRes.data.quota_status.daily_budget_remaining).toBeCloseTo(2.25, 4);
    expect(dashRes.data.quota_status.monthly_requests_remaining).toBe(499);
  });
});
