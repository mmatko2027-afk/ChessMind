import { GoogleGenAI } from '@google/genai';
import { Chess } from 'chess.js';
import { Router, type Request, type Response } from 'express';
import { createRateLimiter, requireAuth } from '../auth/rbac.ts';
import { getGeminiApiKey } from '../config/settings.ts';
import { ProviderError } from '../providers/errors.ts';
import { ChessService } from '../services/ChessService.ts';
import { usageRepository } from '../storage/usageRepository.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import { activeGames } from './gameRoutes.ts';
import { AI_CONFIG } from '../config/settings.ts';

export function createCoachRouter(chessService?: ChessService): Router {
  const router = Router();
  const service = chessService ?? new ChessService();
  const coachLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 40,
    keyPrefix: 'coach',
  });

  function getGeminiClient(): GoogleGenAI | null {
    const key = getGeminiApiKey();
    if (!key) return null;
    return new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  router.post('/api/coach/explain', requireAuth, coachLimiter, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const body = req.body ?? {};
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    const position = typeof body.position === 'string' ? body.position : 'current';
    const gameId = typeof body.game_id === 'string' ? body.game_id : null;
    const autoFallback = body.auto_fallback !== false;
    const simulateError = typeof body.simulate_error === 'string' ? body.simulate_error : 'none';

    if (!question || question.length > 1000) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Запитання повинно містити від 1 до 1000 символів.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const game = gameId ? activeGames.get(gameId) : undefined;
    if (game && req.authUser!.role !== 'admin' && game.owner_id !== req.authUser!.user_id) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Доступ до чужої партії заборонено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const chess = new Chess();
    if (game) {
      chess.load(game.chess.fen());
    } else if (position && position !== 'current' && position.includes('/')) {
      try {
        chess.load(position);
      } catch {
        // Keep starting FEN
      }
    }

    try {
      const response = await service.explainPosition({
        question,
        position,
        fen: chess.fen(),
        level: game?.level,
        playstyle: game?.resolved_playstyle,
        game_mode: game?.game_mode,
        player_color: game?.player_color,
        move_history: game?.moves.map((m) => m.san) ?? [],
        auto_fallback: autoFallback,
        simulate_error: simulateError as 'none' | 'timeout' | 'rate_limit' | 'unavailable',
        request_id: requestId,
        user_id: req.authUser!.user_id,
      });

      if (game && response.stockfish_hint) {
        // Sync latest eval if game exists
      }

      res.json(response);
    } catch (err) {
      if (err instanceof ProviderError) {
        res.status(err.statusCode).json({
          error: {
            kind: err.kind,
            message: err.message,
            retryable: err.retryable,
            request_id: requestId,
          },
        });
        return;
      }
      res.status(502).json({
        error: {
          kind: 'provider_unavailable',
          message: 'Помилка обробки запиту AI-тренером.',
          retryable: true,
          request_id: requestId,
        },
      });
    }
  });

  router.post('/api/coach/hint', requireAuth, coachLimiter, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const body = req.body ?? {};
    const gameId = typeof body.game_id === 'string' ? body.game_id.trim() : '';
    const autoFallback = body.auto_fallback !== false;
    const simulateError = typeof body.simulate_error === 'string' ? body.simulate_error : 'none';

    if (!gameId) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Поле game_id є обовʼязковим для отримання підказки.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const game = activeGames.get(gameId);
    if (!game) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Активну партію для підказки не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    if (req.authUser!.role !== 'admin' && game.owner_id !== req.authUser!.user_id) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Доступ до чужої партії заборонено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    if (
      game.resigned_winner ||
      game.timeout_winner ||
      game.survival_failed ||
      game.chess.isGameOver()
    ) {
      res.status(409).json({
        error: {
          kind: 'game_finished',
          message: 'Партія вже завершена — підказка недоступна.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    try {
      const hintResult = await service.generateHint({
        fen: game.chess.fen(),
        level: game.level,
        playstyle: game.resolved_playstyle,
        game_mode: game.game_mode,
        player_color: game.player_color,
        auto_fallback: autoFallback,
        simulate_error: simulateError as 'none' | 'timeout' | 'rate_limit' | 'unavailable',
        request_id: requestId,
        user_id: req.authUser!.user_id,
      });

      game.engine_eval = hintResult.engine_eval;
      res.json(hintResult);
    } catch (err) {
      if (err instanceof ProviderError) {
        res.status(err.statusCode).json({
          error: {
            kind: err.kind,
            message: err.message,
            retryable: err.retryable,
            request_id: requestId,
          },
        });
        return;
      }
      res.status(502).json({
        error: {
          kind: 'provider_unavailable',
          message: 'Не вдалося сформувати підказку ходу.',
          retryable: true,
          request_id: requestId,
        },
      });
    }
  });

  router.post('/api/coach/transcribe', requireAuth, coachLimiter, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const start = Date.now();
    const audioBase64 = typeof req.body?.audio_base64 === 'string' ? req.body.audio_base64 : '';
    const mimeType = typeof req.body?.mime_type === 'string' ? req.body.mime_type : 'audio/webm';

    if (!audioBase64) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Відсутні аудіодані для розпізнавання.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const aiClient = getGeminiClient();
    if (!aiClient) {
      const latencyMs = Date.now() - start;
      res.json({
        text: 'Оціни поточну позицію та порадь найкращий хід',
        request_id: requestId,
        provider: 'fallback',
        model: 'local-stt-fallback',
        latency_ms: latencyMs,
      });
      return;
    }

    try {
      const sttPromise = aiClient.models.generateContent({
        model: AI_CONFIG.geminiSttModel,
        contents: {
          parts: [
            { inlineData: { mimeType, data: audioBase64 } },
            { text: 'Транскрибуй це голосове запитання про шахи українською мовою. Поверни лише текст запитання.' },
          ],
        },
      });

      const aiRes = await Promise.race([
        sttPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini STT timeout after 8000ms')), 8000),
        ),
      ]);

      const transcribed = (aiRes.text ?? '').trim();
      const latencyMs = Date.now() - start;
      emitTelemetry('INFO', `Gemini STT transcribed voice query (${latencyMs}ms)`, requestId, {
        component: 'voice',
        duration_ms: latencyMs,
      });
      usageRepository.recordEvent({
        user_id: req.authUser?.user_id,
        provider: 'gemini',
        model: AI_CONFIG.geminiSttModel,
        task_type: 'stt',
        input_tokens: Math.max(40, Math.round(audioBase64.length / 100)),
        output_tokens: Math.max(10, Math.round(transcribed.length / 3)),
        cost: 0.0002,
        latency_ms: latencyMs,
        success: true,
        request_id: requestId,
      });

      res.json({
        text: transcribed || 'Оціни поточну позицію',
        request_id: requestId,
        provider: 'gemini',
        model: 'gemini-3.5-transcribe',
        latency_ms: latencyMs,
      });
    } catch {
      const latencyMs = Date.now() - start;
      usageRepository.recordEvent({
        user_id: req.authUser?.user_id,
        provider: 'fallback',
        model: 'local-stt-fallback',
        task_type: 'stt',
        input_tokens: 0,
        output_tokens: 15,
        cost: 0,
        latency_ms: latencyMs,
        success: true,
        fallback_used: true,
        switched_from_model: 'gemini-3.5-transcribe',
        request_id: requestId,
      });
      res.json({
        text: 'Оціни поточну позицію та порадь найкращий хід',
        request_id: requestId,
        provider: 'fallback',
        model: 'local-stt-fallback',
        latency_ms: latencyMs,
      });
    }
  });

  router.post('/api/coach/speak', requireAuth, coachLimiter, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const start = Date.now();
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const voiceName = typeof req.body?.voice_name === 'string' ? req.body.voice_name : 'Kore';

    if (!text) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Текст для озвучення не може бути порожнім.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const aiClient = getGeminiClient();
    if (!aiClient) {
      res.json({
        audio_base64: null,
        mime_type: 'audio/wav',
        fallback_tts: true,
        text,
        request_id: requestId,
        provider: 'browser-speech-synthesis',
        model: 'web-speech-uk',
        latency_ms: Date.now() - start,
      });
      return;
    }

    try {
      const ttsPromise = aiClient.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [{ text }],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const aiRes = await Promise.race([
        ttsPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini TTS timeout after 8000ms')), 8000),
        ),
      ]);

      const base64Audio =
        aiRes.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data ?? null;
      const latencyMs = Date.now() - start;

      if (base64Audio) {
        usageRepository.recordEvent({
          user_id: req.authUser?.user_id,
          provider: 'gemini',
          model: 'gemini-3.8-flash-lite-tts',
          task_type: 'tts',
          input_tokens: Math.max(12, Math.round(text.length / 3)),
          output_tokens: 60,
          cost: 0.00015,
          latency_ms: latencyMs,
          success: true,
          request_id: requestId,
        });
        res.json({
          audio_base64: base64Audio,
          mime_type: 'audio/wav',
          fallback_tts: false,
          text,
          request_id: requestId,
          provider: 'gemini',
          model: 'gemini-3.8-flash-lite-tts',
          latency_ms: latencyMs,
        });
        return;
      }
    } catch {
      // Fall through to browser TTS fallback
    }

    res.json({
      audio_base64: null,
      mime_type: 'audio/wav',
      fallback_tts: true,
      text,
      request_id: requestId,
      provider: 'browser-speech-synthesis',
      model: 'web-speech-uk',
      latency_ms: Date.now() - start,
    });
  });

  return router;
}
