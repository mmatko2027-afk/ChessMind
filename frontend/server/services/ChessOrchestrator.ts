import crypto from 'node:crypto';
import { Chess } from 'chess.js';
import { queryStockfishApi, uciToMoveObj } from '../engines/chessEngine.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type {
  EngineEvalSnapshot,
  GameLevel,
  GameMode,
  ProviderRequest,
  ResolvedPlaystyle,
  TurnColor,
} from '../types.ts';
import { AIGateway } from './AIGateway.ts';

export interface OrchestratorInput {
  question: string;
  position: string;
  fen: string;
  mode?: 'explain' | 'hint';
  depth?: number;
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

function resolveBestmoveSan(fen: string, bestmoveUci: string | null): string | null {
  if (!bestmoveUci || bestmoveUci.length < 4) return null;
  try {
    const copy = new Chess(fen);
    const moveObj = uciToMoveObj(copy, bestmoveUci);
    if (!moveObj) return null;
    const applied = copy.move(moveObj);
    return applied?.san ?? null;
  } catch {
    return null;
  }
}

export class ChessOrchestrator {
  public readonly gateway: AIGateway;

  constructor(gateway?: AIGateway) {
    this.gateway = gateway ?? new AIGateway();
  }

  public async explain(input: OrchestratorInput): Promise<{
    answer: string;
    suggestion: string;
    request_id: string;
    has_enough_data: boolean;
    missing_information: string[];
    provider: string;
    model: string;
    fallback_used: boolean;
    fallback_reason: string | null;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost: number;
    stockfish_eval: EngineEvalSnapshot;
    bestmove_san: string | null;
  }> {
    const requestId = input.request_id || crypto.randomUUID();
    const mode = input.mode ?? 'explain';
    const depth = input.depth ?? (mode === 'hint' ? 10 : 8);

    emitTelemetry('INFO', `AI orchestration started (mode=${mode})`, requestId, {
      component: 'orchestration',
    });

    const chess = new Chess();
    try {
      if (input.fen) chess.load(input.fen);
    } catch {
      // Fallback to initial FEN
    }

    const stockfishEval = await queryStockfishApi(chess.fen(), depth, requestId);
    const bestmoveSan = resolveBestmoveSan(chess.fen(), stockfishEval.bestmove);

    const legalSample =
      mode === 'hint'
        ? undefined
        : chess
            .moves({ verbose: true })
            .slice(0, 14)
            .map((m) => `${m.san} (${m.from}${m.to})`);

    const providerReq: ProviderRequest = {
      question: input.question,
      position: input.position,
      request_id: requestId,
      fen: chess.fen(),
      mode,
      bestmove_san: bestmoveSan,
      level: input.level,
      playstyle: input.playstyle,
      game_mode: input.game_mode,
      player_color: input.player_color,
      move_history: mode === 'hint' ? undefined : input.move_history,
      legal_sample: legalSample,
      stockfish_eval: stockfishEval,
      auto_fallback: input.auto_fallback,
      simulate_error: input.simulate_error,
      user_id: input.user_id,
    };

    const result = await this.gateway.explain(providerReq);
    emitTelemetry('INFO', 'AI orchestration completed', requestId, {
      component: 'orchestration',
    });

    return {
      answer: result.output.answer,
      suggestion: result.output.suggestion,
      request_id: requestId,
      has_enough_data: result.output.has_enough_data,
      missing_information: result.output.missing_information,
      provider: result.provider,
      model: result.model,
      fallback_used: Boolean(result.fallback_used),
      fallback_reason: result.fallback_reason ?? null,
      input_tokens: result.input_tokens,
      output_tokens: result.output_tokens,
      total_tokens: result.total_tokens,
      cost: result.cost,
      stockfish_eval: stockfishEval,
      bestmove_san: bestmoveSan,
    };
  }
}