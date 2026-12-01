import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { MockAIProvider } from '../server/providers/mock.ts';
import { AIGateway } from '../server/services/AIGateway.ts';
import { ChessOrchestrator } from '../server/services/ChessOrchestrator.ts';
import { ChessService } from '../server/services/ChessService.ts';
import { store } from '../server/storage/store.ts';
import { PRIMARY_ADMIN_EMAIL, PRIMARY_ADMIN_NAME } from '../server/config/settings.ts';

let server: http.Server;
let baseUrl = '';
let tempDir = '';
const realFetch = globalThis.fetch.bind(globalThis);

async function reqJson(
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await realFetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, headers: res.headers, data };
}

describe('PR1: ChessMind Architecture, Admin RBAC, Google Identity & Ownership Isolation', () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chessmind-pr1-'));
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
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('preserves ChessService -> ChessOrchestrator -> AIGateway -> AIProvider chain', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('stockfish.online') || url.includes('chess-api.com')) {
        return new Response(
          JSON.stringify({ success: true, evaluation: 0.35, bestmove: 'bestmove e7e5 ponder g1f3' }),
          { status: 200 },
        );
      }
      return realFetch(input, init);
    });

    const mockProvider = new MockAIProvider();
    const gateway = new AIGateway(mockProvider, mockProvider);
    const orchestrator = new ChessOrchestrator(gateway);
    const service = new ChessService(orchestrator);

    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const res = await service.explainPosition({
      question: 'Чому важливий контроль центру?',
      position: fen,
      fen,
      request_id: 'test-chain-1',
    });

    expect(res.has_enough_data).toBe(true);
    expect(res.answer.length).toBeGreaterThan(10);
    expect(res.suggestion.length).toBeGreaterThan(5);
    expect(res.provider).toBe('mock');

    await expect(
      service.explainPosition({
        question: 'Що робити далі?',
        position: fen,
        fen,
        simulate_error: 'timeout',
        request_id: 'test-chain-2',
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it('recognizes verified Google user chess.m.m.mind@gmail.com as admin Марина and rejects unverified emails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/tokeninfo')) {
        if (url.includes('valid-admin-token')) {
          return new Response(
            JSON.stringify({
              sub: 'google-sub-admin-1',
              email: 'chess.m.m.mind@gmail.com',
              email_verified: 'true',
              name: 'Maryna Admin',
              iss: 'https://accounts.google.com',
              exp: String(Math.floor(Date.now() / 1000) + 3600),
            }),
            { status: 200 },
          );
        }
        if (url.includes('unverified-token')) {
          return new Response(
            JSON.stringify({
              sub: 'google-sub-unv',
              email: 'chess.m.m.mind@gmail.com',
              email_verified: 'false',
              iss: 'https://accounts.google.com',
              exp: String(Math.floor(Date.now() / 1000) + 3600),
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            sub: 'google-sub-player-1',
            email: 'alex.player@gmail.com',
            email_verified: 'true',
            name: 'Олексій',
            iss: 'https://accounts.google.com',
            exp: String(Math.floor(Date.now() / 1000) + 3600),
          }),
          { status: 200 },
        );
      }
      return realFetch(input, init);
    });

    const unverifiedRes = await reqJson('/api/auth/google/verify', {
      method: 'POST',
      body: { id_token: 'unverified-token' },
    });
    expect(unverifiedRes.status).toBe(401);

    const adminRes = await reqJson('/api/auth/google/verify', {
      method: 'POST',
      body: { id_token: 'valid-admin-token' },
    });
    expect(adminRes.status).toBe(200);
    expect(adminRes.data.user.email).toBe('chess.m.m.mind@gmail.com');
    expect(adminRes.data.user.username).toBe('Марина');
    expect(adminRes.data.user.role).toBe('admin');
    expect(adminRes.data.user.is_admin).toBe(true);
    expect(adminRes.data.user.auth_provider).toBe('google');

    const playerRes = await reqJson('/api/auth/google/verify', {
      method: 'POST',
      body: { id_token: 'valid-player-token' },
    });
    expect(playerRes.status).toBe(200);
    expect(playerRes.data.user.role).toBe('player');
    expect(playerRes.data.user.is_admin).toBe(false);
  });

  it('authenticates the configured admin using email, name, and the environment secret', async () => {
    const previousSecret = process.env.ADMIN_LOGIN_SECRET;
    const configuredSecret = 'test-admin-secret-0123456789-abcdefghijk';
    process.env.ADMIN_LOGIN_SECRET = configuredSecret;

    try {
      const invalid = await reqJson('/api/auth/admin/login', {
        method: 'POST',
        body: {
          email: PRIMARY_ADMIN_EMAIL,
          username: 'Wrong Name',
          secret: configuredSecret,
        },
      });
      expect(invalid.status).toBe(401);

      const wrongSecret = await reqJson('/api/auth/admin/login', {
        method: 'POST',
        body: {
          email: PRIMARY_ADMIN_EMAIL,
          username: PRIMARY_ADMIN_NAME,
          secret: 'wrong-admin-secret-0123456789-abcdefghijk',
        },
      });
      expect(wrongSecret.status).toBe(401);

      const login = await reqJson('/api/auth/admin/login', {
        method: 'POST',
        body: {
          email: PRIMARY_ADMIN_EMAIL,
          username: PRIMARY_ADMIN_NAME,
          secret: configuredSecret,
        },
      });
      expect(login.status).toBe(200);
      expect(login.data.user.email).toBe(PRIMARY_ADMIN_EMAIL);
      expect(login.data.user.username).toBe(PRIMARY_ADMIN_NAME);
      expect(login.data.user.role).toBe('admin');
      expect(login.data.user.auth_provider).toBe('local');
      expect((await reqJson('/api/admin/users', { token: login.data.access_token })).status).toBe(200);
    } finally {
      if (previousSecret === undefined) delete process.env.ADMIN_LOGIN_SECRET;
      else process.env.ADMIN_LOGIN_SECRET = previousSecret;
    }
  });

  it('prevents self-elevation, blocks local impersonation of admin email, and enforces RBAC on admin routes', async () => {
    const impersonateRes = await reqJson('/api/auth/register', {
      method: 'POST',
      body: {
        username: 'FakeAdmin',
        email: 'chess.m.m.mind@gmail.com',
        password: 'StrongPassword123',
        role: 'admin',
        is_admin: true,
      },
    });
    expect(impersonateRes.status).toBe(403);

    const regRes = await reqJson('/api/auth/register', {
      method: 'POST',
      body: {
        username: 'Тарас',
        email: 'taras@example.com',
        password: 'StrongPassword123',
        role: 'admin',
        is_admin: true,
      },
    });
    expect(regRes.status).toBe(201);
    expect(regRes.data.user.role).toBe('player');
    expect(regRes.data.user.is_admin).toBe(false);

    const playerToken = regRes.data.access_token as string;
    const playerId = regRes.data.user.user_id as string;

    const usersForbidden = await reqJson('/api/admin/users', { token: playerToken });
    expect(usersForbidden.status).toBe(403);

    const roleForbidden = await reqJson(`/api/admin/users/${playerId}/role`, {
      method: 'PATCH',
      token: playerToken,
      body: { role: 'admin' },
    });
    expect(roleForbidden.status).toBe(403);

    const logsForbidden = await reqJson('/api/telemetry/logs', { token: playerToken });
    expect(logsForbidden.status).toBe(403);

    // Admin signs in via Google verified ID token
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/tokeninfo')) {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-admin-1',
            email: 'chess.m.m.mind@gmail.com',
            email_verified: true,
            name: 'Марина',
            iss: 'accounts.google.com',
            exp: String(Math.floor(Date.now() / 1000) + 3600),
          }),
          { status: 200 },
        );
      }
      return realFetch(input, init);
    });

    const adminLogin = await reqJson('/api/auth/google/verify', {
      method: 'POST',
      body: { id_token: 'admin-token-2' },
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.data.access_token as string;
    const adminId = adminLogin.data.user.user_id as string;

    const usersOk = await reqJson('/api/admin/users', { token: adminToken });
    expect(usersOk.status).toBe(200);
    expect(usersOk.data.users.length).toBe(2);

    // Cannot demote primary admin
    const demotePrimary = await reqJson(`/api/admin/users/${adminId}/role`, {
      method: 'PATCH',
      token: adminToken,
      body: { role: 'player' },
    });
    expect(demotePrimary.status).toBe(403);

    // Promote regular player
    const promoteRes = await reqJson(`/api/admin/users/${playerId}/role`, {
      method: 'PATCH',
      token: adminToken,
      body: { role: 'admin' },
    });
    expect(promoteRes.status).toBe(200);
    expect(promoteRes.data.user.role).toBe('admin');

    const auditRes = await reqJson('/api/admin/audit-logs', { token: adminToken });
    expect(auditRes.status).toBe(200);
    expect(auditRes.data.logs.some((l: { action: string }) => l.action === 'CHANGE_USER_ROLE')).toBe(true);
  });

  it('enforces game ownership isolation (IDOR prevention) and refresh token rotation', async () => {
    const p1 = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'PlayerOne', email: 'p1@example.com', password: 'Password1234' },
    });
    const p2 = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { username: 'PlayerTwo', email: 'p2@example.com', password: 'Password1234' },
    });
    const t1 = p1.data.access_token as string;
    const t2 = p2.data.access_token as string;

    const createdGame = await reqJson('/api/games', {
      method: 'POST',
      token: t1,
      body: { level: 'beginner', starter_mode: 'white' },
    });
    expect(createdGame.status).toBe(200);
    const gameId = createdGame.data.game_id as string;

    const p2Access = await reqJson(`/api/games/${gameId}`, { token: t2 });
    expect(p2Access.status).toBe(403);

    const p2Review = await reqJson(`/api/games/${gameId}/review`, { token: t2 });
    expect(p2Review.status).toBe(403);

    const p2History = await reqJson('/api/games/history', { token: t2 });
    expect(p2History.status).toBe(200);
    expect(p2History.data.games.length).toBe(0);

    // Refresh cookie rotation check
    const rawCookies = p1.headers.getSetCookie?.() || [];
    const cookieHeader = rawCookies.map((c) => c.split(';')[0]).join('; ');
    const refreshRes = await realFetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'X-Requested-With': 'XMLHttpRequest' },
    });
    expect(refreshRes.status).toBe(200);
    const refreshData = await refreshRes.json();
    expect(refreshData.access_token).toBeTruthy();

    // Old refresh cookie should now be revoked
    const replayRefresh = await realFetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'X-Requested-With': 'XMLHttpRequest' },
    });
    expect(replayRefresh.status).toBe(401);
  });
});
