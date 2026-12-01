import { aiUsage, emitTelemetry } from '../telemetry/telemetryService.ts';
import type { GameLevel, GameMode, ResolvedPlaystyle, TurnColor } from '../types.ts';
import { ChessOrchestrator } from './ChessOrchestrator.ts';

export interface ExplainPositionInput {
  question: string;
  position: string;
  fen: string;
  level?: GameLevel;
  playstyle?: ResolvedPlaystyle;
  game_mode?: GameMode;
  player_color?: TurnColor;
  move_history?: string[];
  auto_fallback?: boolean;
  simulate_error?: 'none' | 'timeout' | 'rate_limit' | 'unavailable';
  request_id?: string;
  user_id?: string;
}

export class ChessService {
  public readonly orchestrator: ChessOrchestrator;

  constructor(orchestrator?: ChessOrchestrator) {
    this.orchestrator = orchestrator ?? new ChessOrchestrator();
  }

  public async explainPosition(input: ExplainPositionInput) {
    const start = Date.now();
    const requestId = input.request_id || '-';
    emitTelemetry('INFO', 'Chess service started', requestId, {
      component: 'service',
    });

    const result = await this.orchestrator.explain({
      ...input,
      mode: 'explain',
      request_id: requestId,
    });

    const latencyMs = Date.now() - start;
    aiUsage.total_latency_ms += latencyMs;

    emitTelemetry('INFO', `Chess service completed (${latencyMs}ms)`, result.request_id, {
      component: 'service',
      duration_ms: latencyMs,
    });

    return {
      answer: result.answer,
      suggestion: result.suggestion,
      request_id: result.request_id,
      has_enough_data: result.has_enough_data,
      missing_information: result.missing_information,
      provider: result.provider,
      model: result.model,
      fallback_used: result.fallback_used,
      fallback_reason: result.fallback_reason,
      latency_ms: latencyMs,
      input_tokens: result.input_tokens,
      output_tokens: result.output_tokens,
      cost: result.cost,
      stockfish_hint: result.stockfish_eval.bestmove
        ? `${result.bestmove_san ?? result.stockfish_eval.bestmove} (${result.stockfish_eval.evaluation ?? 'mate'})`
        : null,
    };
  }

  public async generateHint(
    input: Omit<ExplainPositionInput, 'question' | 'position' | 'move_history'>,
  ) {
    const start = Date.now();
    const requestId = input.request_id || '-';
    emitTelemetry('INFO', 'Chess hint service started', requestId, {
      component: 'service',
    });

    const result = await this.orchestrator.explain({
      ...input,
      mode: 'hint',
      depth: 10,
      position: input.fen,
      question: 'Поясни найкращий хід, знайдений Stockfish, у цій позиції.',
      request_id: requestId,
    });

    const latencyMs = Date.now() - start;
    aiUsage.total_latency_ms += latencyMs;

    const uci = result.stockfish_eval.bestmove;
    const hintMove =
      uci && uci.length >= 4
        ? {
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            uci,
            san: result.bestmove_san,
          }
        : null;

    emitTelemetry('INFO', `Chess hint completed (${latencyMs}ms)`, result.request_id, {
      component: 'service',
      duration_ms: latencyMs,
    });

    return {
      hint_move: hintMove,
      engine_eval: result.stockfish_eval,
      coach: {
        answer: result.answer,
        suggestion: result.suggestion,
        request_id: result.request_id,
        has_enough_data: result.has_enough_data,
        missing_information: result.missing_information,
        provider: result.provider,
        model: result.model,
        fallback_used: result.fallback_used,
        fallback_reason: result.fallback_reason,
        latency_ms: latencyMs,
        input_tokens: result.input_tokens,
        output_tokens: result.output_tokens,
        cost: result.cost,
        stockfish_hint: uci
          ? `${result.bestmove_san ?? uci} (${result.stockfish_eval.evaluation ?? 'mate'})`
          : null,
      },
    };
  }
}