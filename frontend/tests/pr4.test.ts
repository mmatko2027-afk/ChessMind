import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Chess } from 'chess.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import {
  queryStockfishApi,
  resolvePlaystyle,
  selectMoveWithAntiRepetitionAndStyle,
} from '../server/engines/chessEngine.ts';
import { localStockfish } from '../server/engines/localStockfish.ts';
import { store } from '../server/storage/store.ts';
import { usageRepository } from '../server/storage/usageRepository.ts';
import type { StoredGame } from '../server/types.ts';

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

describe('PR4: Local Stockfish 19, 4 Levels, Anti-Repetition, Playstyles, Modes & Progression', () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chessmind-pr4-'));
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
  });

  afterAll(async () => {
    localStockfish.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('runs real local Stockfish 19 WASM with MultiPV', async () => {
    const res = await queryStockfishApi(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      6,
      'pr4-sf-1',
      { multiPv: 3 },
    );
    expect(res.source).toBe('local-stockfish-19');
    expect(res.bestmove).toMatch(/^[a-h][1-8][a-h][1-8]/);
    expect(Array.isArray(res.lines)).toBe(true);
    expect((res.lines ?? []).length).toBeGreaterThanOrEqual(2);
  }, 15000);

  it('penalizes repetitive back-and-forth knight moves unless tactically forced', () => {
    const chess = new Chess('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
    const mockGame: StoredGame = {
      game_id: 'rep-test',
      owner_id: 'u1',
      username: 'Test',
      level: 'intermediate',
      game_mode: 'classic',
      playstyle: 'balanced',
      resolved_playstyle: 'balanced',
      opponent: 'maia',
      engine_label: 'test',
      adaptive_elo: 1400,
      player_color: 'black',
      starter_mode: 'black',
      starter_note: 'test',
      chess,
      moves: [
        {
          ply: 1,
          san: 'Ng1',
          uci: 'f3g1',
          from: 'f3',
          to: 'g1',
          color: 'white',
          piece: 'n',
          fen: chess.fen(),
          timestamp: new Date().toISOString(),
        },
      ],
      captured: { white: [], black: [] },
      last_move: null,
      engine_eval: null,
      last_player_feedback: null,
      time_control: null,
      clocks: null,
      last_clock_tick_at: null,
      survival_lives: null,
      puzzle_meta: null,
      position_counts: {},
      created_at: new Date().toISOString(),
    };

    // Moving g1f3 immediately reverses f3g1 with nearly equal eval -> should prefer d2d4 / b1c3!
    const pick = selectMoveWithAntiRepetitionAndStyle({
      chess,
      candidates: [
        { uci: 'g1f3', engineCp: 25 },
        { uci: 'd2d4', engineCp: 22 },
        { uci: 'b1c3', engineCp: 20 },
      ],
      game: mockGame,
      temperature: 0,
      maxPool: 3,
      suboptimalWindowCp: 60,
    });
    expect(`${pick.move.from}${pick.move.to}`).not.toBe('g1f3');
    expect(resolvePlaystyle('random')).toMatch(/^(balanced|aggressive|defensive|tactical|positional)$/);
  });

  it('supports all 4 difficulty levels, playstyles, clocks, puzzles, survival, custom mode, resign & progression', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'GrandPlayer', email: 'pr4@example.com', password: 'Password123' },
    });
    expect(reg.status).toBe(201);
    const token = reg.data.access_token as string;

    // 1. Expert level with aggressive style & blitz 3+2 clocks
    const blitzExpert = await reqJson('/api/games', {
      method: 'POST',
      token,
      body: {
        level: 'expert',
        game_mode: 'blitz',
        playstyle: 'aggressive',
        starter_mode: 'white',
      },
    });
    expect(blitzExpert.status).toBe(200);
    expect(blitzExpert.data.level).toBe('expert');
    expect(blitzExpert.data.resolved_playstyle).toBe('aggressive');
    expect(blitzExpert.data.clocks.white_ms).toBe(180000);

    const moveRes = await reqJson(`/api/games/${blitzExpert.data.game_id}/moves`, {
      method: 'POST',
      token,
      body: { move: 'e2e4' },
    });
    expect(moveRes.status).toBe(200);
    expect(moveRes.data.computer_move).toBeTruthy();
    expect(moveRes.data.xp_awarded).toBeGreaterThan(0);

    // 2. Puzzle mode (Mate in 2)
    const puzzleGame = await reqJson('/api/games', {
      method: 'POST',
      token,
      body: {
        level: 'intermediate',
        game_mode: 'puzzle',
        puzzle_index: 0,
      },
    });
    expect(puzzleGame.status).toBe(200);
    expect(puzzleGame.data.puzzle_meta.puzzle_id).toBe('puz-backrank-1');

    // 3. Survival mode (starts with 3 lives) + resign
    const survivalGame = await reqJson('/api/games', {
      method: 'POST',
      token,
      body: {
        level: 'beginner',
        game_mode: 'survival',
        playstyle: 'random',
        starter_mode: 'white',
      },
    });
    expect(survivalGame.status).toBe(200);
    expect(survivalGame.data.survival_lives).toBe(3);

    const resignRes = await reqJson(`/api/games/${survivalGame.data.game_id}/resign`, {
      method: 'POST',
      token,
    });
    expect(resignRes.status).toBe(200);
    expect(resignRes.data.status).toBe('resigned');

    // 4. Custom FEN + Custom Elo + progression check
    const customGame = await reqJson('/api/games', {
      method: 'POST',
      token,
      body: {
        level: 'advanced',
        game_mode: 'custom',
        starter_mode: 'white',
        time_minutes: 7,
        increment_sec: 4,
        custom_elo: 1850,
        custom_fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
      },
    });
    expect(customGame.status).toBe(200);
    expect(customGame.data.custom_elo).toBe(1850);
    expect(customGame.data.clocks.white_ms).toBe(420000);

    const prog = await reqJson('/api/games/progression', { token });
    expect(prog.status).toBe(200);
    expect(prog.data.xp).toBeGreaterThan(0);
    expect(['beginner', 'intermediate', 'advanced', 'expert']).toContain(prog.data.recommended_level);
  }, 25000);
});
