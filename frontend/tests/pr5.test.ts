import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { localStockfish } from '../server/engines/localStockfish.ts';
import { gameAnalysisService } from '../server/services/GameAnalysisService.ts';
import { analysisRepository } from '../server/storage/analysisRepository.ts';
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

describe('PR5: Persistent Post-Game Stockfish Analysis, Duplicate Protection & History Review', () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chessmind-pr5-'));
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
    analysisRepository.configurePathForTest(
      path.join(tempDir, `analysis-${Date.now()}-${Math.random()}.json`),
    );
  });

  afterAll(async () => {
    localStockfish.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('auto-triggers persistent post-game analysis, prevents duplicate jobs, and enforces RBAC/ownership', async () => {
    const p1 = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'Analyst', email: 'pr5-p1@example.com', password: 'Password123' },
    });
    const p2 = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'Other', email: 'pr5-p2@example.com', password: 'Password123' },
    });
    const t1 = p1.data.access_token as string;
    const t2 = p2.data.access_token as string;

    const created = await reqJson('/api/games', {
      method: 'POST',
      token: t1,
      body: { level: 'intermediate', starter_mode: 'white' },
    });
    const gameId = created.data.game_id as string;

    await reqJson(`/api/games/${gameId}/moves`, {
      method: 'POST',
      token: t1,
      body: { move: 'e2e4' },
    });
    await reqJson(`/api/games/${gameId}/moves`, {
      method: 'POST',
      token: t1,
      body: { move: 'd2d4' },
    });

    // Finish game via resign -> triggers post-game analysis job
    const resign = await reqJson(`/api/games/${gameId}/resign`, { method: 'POST', token: t1 });
    expect(resign.status).toBe(200);

    const completedJob = await gameAnalysisService.waitForGameAnalysis(gameId);
    expect(completedJob?.status).toBe('completed');
    expect(completedJob?.result?.accuracy_pct).toBeGreaterThan(0);
    expect(completedJob?.result?.pgn).toContain('e4');
    expect(completedJob?.result?.analyzed_moves.length).toBeGreaterThanOrEqual(4);

    // Duplicate enqueue protection returns same job without re-running
    const dup1 = await reqJson('/api/games/analyze', {
      method: 'POST',
      token: t1,
      body: { game_id: gameId },
    });
    expect(dup1.status).toBe(202);
    expect(dup1.data.duplicate_prevented).toBe(true);
    expect(dup1.data.job_id).toBe(completedJob?.job_id);

    // Review endpoint includes analysis
    const review = await reqJson(`/api/games/${gameId}/review`, { token: t1 });
    expect(review.status).toBe(200);
    expect(review.data.analysis?.status).toBe('completed');

    // Ownership isolation blocks second user
    const forbidden = await reqJson(`/api/games/${gameId}/analysis`, { token: t2 });
    expect(forbidden.status).toBe(403);
  }, 25000);
});
