import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { createStatsRouter } from './server/routes/statsRoutes.ts';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { verifyAccessToken } from './server/auth/jwt.ts';
import {
  ACCESS_COOKIE_NAME,
  authenticateOptional,
  parseCookies,
  verifyCsrfOrigin,
} from './server/auth/rbac.ts';
import { AI_CONFIG, getGeminiApiKey } from './server/config/settings.ts';
import { createAdminRouter } from './server/routes/adminRoutes.ts';
import { createAuthRouter } from './server/routes/authRoutes.ts';
import { createCoachRouter } from './server/routes/coachRoutes.ts';
import {
  activeGames,
  applyMoveAndAnalyze,
  createGameRouter,
  serializeGame,
} from './server/routes/gameRoutes.ts';
import { ChessService } from './server/services/ChessService.ts';
import { store } from './server/storage/store.ts';
import {
  aiUsage,
  emitTelemetry,
  FALLBACK_TEXT_MODEL,
  startedAt,
} from './server/telemetry/telemetryService.ts';
import type { PublicUserDTO } from './server/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp(chessService?: ChessService) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '12mb' }));

  // Request ID + HTTP Telemetry Middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incomingId = req.header('X-Request-ID');
    const requestId = incomingId && incomingId.trim() ? incomingId.trim() : crypto.randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);

    const start = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api') || req.path === '/health') {
        const duration = Date.now() - start;
        aiUsage.total_http_requests += 1;
        if (res.statusCode >= 400) {
          aiUsage.error_count += 1;
        }
        const level =
          res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARNING' : 'INFO';
        emitTelemetry(level, `${req.method} ${req.path} -> ${res.statusCode} (${duration}ms)`, requestId, {
          component: 'api',
          method: req.method,
          path: req.path,
          status_code: res.statusCode,
          duration_ms: duration,
        });
      }
    });

    next();
  });

  // Authenticate JWT / HttpOnly Cookie + CSRF protection
  app.use(authenticateOptional);
  app.use(verifyCsrfOrigin);

  app.get('/health', (_req: Request, res: Response) => {
    const hasGemini = Boolean(getGeminiApiKey());
    res.json({
      status: 'ok',
      version: '0.4.0',
      provider: hasGemini ? AI_CONFIG.primaryProvider : 'mock',
      model: hasGemini ? aiUsage.active_model : 'chessmind-mock',
      fallback_model: FALLBACK_TEXT_MODEL,
      mode: hasGemini ? 'live' : 'mock',
      storage: 'ok',
      extra: {
        chess_engine: 'chess.js',
        stockfish_api: 'stockfish.online / chess-api.com',
        maia_engine: 'maia-1100/1500/1900 (lichess-pv)',
        voice_models: `${AI_CONFIG.geminiVoiceModel} + ${AI_CONFIG.geminiSttModel} + ${AI_CONFIG.geminiTtsModel}`,
      },
      uptime_s: Math.floor((Date.now() - startedAt) / 1000),
    });
  });

  app.use(createAuthRouter());
  app.use(createAdminRouter());
  app.use(createGameRouter());
  app.use(createStatsRouter());
  app.use(createCoachRouter(chessService));

  return app;
}

function getUserFromWsUpgrade(req: http.IncomingMessage): PublicUserDTO | null {
  try {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const queryToken = urlObj.searchParams.get('token');
    const cookies = parseCookies(req.headers.cookie);
    const token = queryToken || cookies[ACCESS_COOKIE_NAME];
    if (!token) return null;
    const payload = verifyAccessToken(token);
    if (!payload) return null;
    const user = store.findUserById(payload.sub);
    return user ? store.toPublicUser(user) : null;
  } catch {
    return null;
  }
}

async function startServer() {
  const app = createApp();
  const port = Number(process.env.PORT) || 8000;
  const distPath = path.resolve(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distPath);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const gameWss = new WebSocketServer({ noServer: true });
  const liveWss = new WebSocketServer({ noServer: true });

  // WebSocket 1: Real-time chess moves (/ws/games/:gameId)
  gameWss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    const urlPath = (req.url || '').split('?')[0];
    const gameId = decodeURIComponent(urlPath.replace('/ws/games/', ''));
    const wsUser = getUserFromWsUpgrade(req);

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; move?: string };
        const game = activeGames.get(gameId);
        if (!game) {
          ws.send(
            JSON.stringify({
              type: 'error',
              payload: {
                kind: 'game_not_found',
                message: 'Партію не знайдено.',
                retryable: false,
                request_id: crypto.randomUUID(),
              },
            }),
          );
          return;
        }
        if (!wsUser || (wsUser.role !== 'admin' && game.owner_id !== wsUser.user_id)) {
          ws.send(
            JSON.stringify({
              type: 'error',
              payload: {
                kind: 'forbidden',
                message: 'Немає доступу до цієї партії.',
                retryable: false,
                request_id: crypto.randomUUID(),
              },
            }),
          );
          return;
        }
        if (msg.type === 'sync') {
          ws.send(JSON.stringify({ type: 'game_state', payload: serializeGame(game) }));
        } else if (msg.type === 'make_move' && msg.move) {
          const reqId = crypto.randomUUID();
          const outcome = await applyMoveAndAnalyze(game, msg.move, wsUser, reqId);
          if (outcome.ok) {
            ws.send(JSON.stringify({ type: 'move_applied', payload: outcome.payload }));
          } else {
            ws.send(JSON.stringify({ type: 'error', payload: outcome.error }));
          }
        }
      } catch {
        // Ignore invalid WS frames
      }
    });
  });

  // WebSocket 2: Real-time conversational voice coach (/ws/live-coach)
  liveWss.on('connection', async (clientWs: WebSocket, req: http.IncomingMessage) => {
    const wsUser = getUserFromWsUpgrade(req);
    if (!wsUser) {
      clientWs.send(JSON.stringify({ type: 'error', message: 'Потрібна авторизація для голосового тренера.' }));
      clientWs.close();
      return;
    }

    const geminiKey = getGeminiApiKey();
    if (!geminiKey) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          message: 'GEMINI_API_KEY не налаштований на сервері для розмовної моделі.',
        }),
      );
      clientWs.close();
      return;
    }

    const aiClient = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: {
        apiVersion: 'v1beta',
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    let liveSession: Awaited<ReturnType<typeof aiClient.live.connect>> | null = null;
    try {
      liveSession = await aiClient.live.connect({
        model: AI_CONFIG.geminiVoiceModel,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          systemInstruction:
            'Ти ChessMind — дружній розмовний шаховий тренер, який спілкується українською мовою. Допомагай гравцю прямо під час партії: коротко пояснюй ідеї, помилки та правила ходу фігур. Якщо тобі надсилають контекст позиції FEN — враховуй його у відповідях.',
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(JSON.stringify({ inputTranscript: content.inputTranscription.text }));
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(JSON.stringify({ outputTranscript: content.outputTranscription.text }));
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
          },
          onerror: (error) => {
            const detail = error.message.slice(0, 240);
            emitTelemetry(
              'ERROR',
              `Gemini Live session error (${AI_CONFIG.geminiVoiceModel}): ${detail}`,
              crypto.randomUUID(),
              { component: 'voice' },
            );
            clientWs.send(
              JSON.stringify({
                type: 'error',
                message: `Збій голосового каналу Gemini Live: ${detail}`,
              }),
            );
          },
        },
      });

      clientWs.send(JSON.stringify({ type: 'ready', model: AI_CONFIG.geminiVoiceModel }));
    } catch (err) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          message: `Не вдалося запустити розмовну модель: ${err instanceof Error ? err.message : 'error'}`,
        }),
      );
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (!liveSession) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          audio?: string;
          fen?: string;
          level?: string;
          last_mistake?: string | null;
        };
        if (msg.type === 'audio' && msg.audio) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'context' && msg.fen) {
          const ctxText = `Поточна позиція на шахівниці FEN: ${msg.fen}. Рівень гравця: ${msg.level ?? 'intermediate'}.${
            msg.last_mistake ? ` Останнє зауваження Stockfish: ${msg.last_mistake}` : ''
          }`;
          liveSession.sendRealtimeInput({ text: ctxText });
        }
      } catch {
        // Ignore malformed messages
      }
    });

    clientWs.on('close', () => {
      try {
        liveSession?.close();
      } catch {
        // Ignore close errors
      }
    });
  });

  server.on('upgrade', (request, socket, head) => {
    const pathname = (request.url || '').split('?')[0];
    if (pathname.startsWith('/ws/games/')) {
      gameWss.handleUpgrade(request, socket, head, (ws) => {
        gameWss.emit('connection', ws, request);
      });
    } else if (pathname === '/ws/live-coach') {
      liveWss.handleUpgrade(request, socket, head, (ws) => {
        liveWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  emitTelemetry(
    'INFO',
    `ChessMind server starting (AI_PROVIDER=${getGeminiApiKey() ? AI_CONFIG.primaryProvider : 'mock'})`,
    'boot',
    { component: 'startup' },
  );

  server.listen(port, '0.0.0.0', () => {
    console.log(`ChessMind 3D server running on http://0.0.0.0:${port}`);
  });
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  startServer();
}
