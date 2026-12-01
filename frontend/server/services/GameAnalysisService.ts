import crypto from 'node:crypto';
import { Chess } from 'chess.js';
import {
  classifyMoveQuality,
  evalSnapshotToWhiteCp,
  queryStockfishApi,
  uciToMoveObj,
} from '../engines/chessEngine.ts';
import { analysisRepository } from '../storage/analysisRepository.ts';
import { store } from '../storage/store.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type {
  AnalysisMistake,
  AnalyzedMoveEntry,
  GameAnalysisResult,
  GameHistoryItem,
  MistakeCategory,
  MoveRecord,
  StoredAnalysisJob,
  TurnColor,
} from '../types.ts';

function categorizeMistake(params: {
  ply: number;
  cpLoss: number;
  chessBefore: Chess;
  move: MoveRecord;
  playedKingCheck: boolean;
}): MistakeCategory {
  const { ply, cpLoss, chessBefore, playedKingCheck } = params;
  const pieceCount = chessBefore
    .board()
    .flat()
    .filter((sq) => Boolean(sq)).length;

  if (ply <= 12) return 'opening_inaccuracy';
  if (pieceCount <= 12) return 'endgame_error';
  if (playedKingCheck || chessBefore.inCheck()) return 'king_safety';
  if (cpLoss >= 280) return 'hanging_piece';
  if (cpLoss >= 140) return 'missed_tactic';
  return 'positional_error';
}

function cpLossToAccuracy(losses: number[]): number {
  if (losses.length === 0) return 100;
  const avg = losses.reduce((s, v) => s + Math.min(600, Math.max(0, v)), 0) / losses.length;
  return Math.max(12, Math.min(100, Math.round(103 * Math.exp(-0.0038 * avg))));
}

function uciToSan(chess: Chess, uci: string | null | undefined): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const clone = new Chess(chess.fen());
    const moveObj = uciToMoveObj(clone, uci);
    if (!moveObj) return uci;
    const executed = clone.move(moveObj);
    return executed?.san ?? uci;
  } catch {
    return uci;
  }
}

export class GameAnalysisService {
  private readonly activeRunPromises = new Map<string, Promise<StoredAnalysisJob>>();

  public enqueueAnalysis(params: {
    gameId: string;
    ownerId: string;
    moves: MoveRecord[];
    playerColor: TurnColor;
    force?: boolean;
    requestId?: string;
  }): { job: StoredAnalysisJob; duplicate_prevented: boolean } {
    const existing = analysisRepository.getJobByGameId(params.gameId);
    if (
      existing &&
      !params.force &&
      (existing.status === 'pending' || existing.status === 'running' || existing.status === 'completed')
    ) {
      return { job: existing, duplicate_prevented: true };
    }

    const now = new Date().toISOString();
    const job: StoredAnalysisJob = {
      job_id: existing && params.force ? existing.job_id : `analysis-${crypto.randomUUID().slice(0, 8)}`,
      game_id: params.gameId,
      owner_id: params.ownerId,
      status: 'pending',
      retry_count: existing?.retry_count ?? 0,
      error: null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      completed_at: null,
    };
    analysisRepository.upsertJob(job);

    const runPromise = this.runWithRetry(job, params.moves, params.playerColor, params.requestId || '-');
    this.activeRunPromises.set(params.gameId, runPromise);
    runPromise.finally(() => {
      this.activeRunPromises.delete(params.gameId);
    });

    return { job, duplicate_prevented: false };
  }

  public async waitForGameAnalysis(gameId: string): Promise<StoredAnalysisJob | null> {
    const running = this.activeRunPromises.get(gameId);
    if (running) {
      return await running;
    }
    return analysisRepository.getJobByGameId(gameId);
  }

  public getJob(jobId: string): StoredAnalysisJob | null {
    return analysisRepository.getJobById(jobId);
  }

  public getGameAnalysis(gameId: string): StoredAnalysisJob | null {
    return analysisRepository.getJobByGameId(gameId);
  }

  private async runWithRetry(
    job: StoredAnalysisJob,
    moves: MoveRecord[],
    playerColor: TurnColor,
    requestId: string,
  ): Promise<StoredAnalysisJob> {
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        job.status = 'running';
        job.updated_at = new Date().toISOString();
        analysisRepository.upsertJob(job);

        const result = await this.computeFullAnalysis(moves, playerColor, requestId);
        job.status = 'completed';
        job.result = result;
        job.error = null;
        job.completed_at = new Date().toISOString();
        job.updated_at = job.completed_at;
        analysisRepository.upsertJob(job);

        // Sync accuracy_pct back into GameHistoryItem if present
        const hist = store.getHistoryGame(job.game_id);
        if (hist) {
          hist.accuracy_pct = result.accuracy_pct;
          hist.mistakes_count = result.counts.inaccuracy + result.counts.mistake;
          hist.blunders_count = result.counts.blunder;
          store.upsertHistoryGame(hist);
        }

        emitTelemetry(
          'INFO',
          `Post-game Stockfish analysis completed for ${job.game_id} (accuracy=${result.accuracy_pct}%)`,
          requestId,
          { component: 'stockfish' },
        );
        return job;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < maxAttempts) {
          job.retry_count = (job.retry_count ?? 0) + 1;
          emitTelemetry('WARNING', `Retrying analysis for ${job.game_id}: ${msg}`, requestId, {
            component: 'stockfish',
          });
          continue;
        }
        job.status = 'failed';
        job.error = msg;
        job.updated_at = new Date().toISOString();
        analysisRepository.upsertJob(job);
        return job;
      }
    }
    return job;
  }

  public async computeFullAnalysis(
    moves: MoveRecord[],
    playerColor: TurnColor,
    requestId: string,
  ): Promise<GameAnalysisResult> {
    const replay = new Chess();
    const analyzedMoves: AnalyzedMoveEntry[] = [];
    const mistakes: AnalysisMistake[] = [];
    const counts = { best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };

    const playerLosses: number[] = [];
    const opponentLosses: number[] = [];
    const phaseLosses: Record<'opening' | 'middlegame' | 'endgame', number[]> = {
      opening: [],
      middlegame: [],
      endgame: [],
    };

    // Baseline eval before move 1
    let preWhiteCp = 20;
    let preBestUci: string | null = 'e2e4';

    if (moves.length > 0 && typeof moves[0].eval_cp !== 'number') {
      const initEval = await queryStockfishApi(replay.fen(), 8, requestId);
      preWhiteCp = evalSnapshotToWhiteCp(initEval);
      preBestUci = initEval.bestmove;
    }

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const beforeChess = new Chess(replay.fen());
      const pieceCount = beforeChess
        .board()
        .flat()
        .filter((sq) => Boolean(sq)).length;

      const bestAltUci = m.bestmove ?? preBestUci;
      const bestAltSan = uciToSan(beforeChess, bestAltUci);

      try {
        replay.move({
          from: m.from,
          to: m.to,
          promotion: m.uci.length === 5 ? m.uci[4] : undefined,
        });
      } catch {
        // Handle non-standard starting FENs (puzzle/custom) gracefully
        if (m.fen) replay.load(m.fen);
      }

      let postWhiteCp: number;
      let nextBestUci: string | null = null;
      if (typeof m.eval_cp === 'number') {
        postWhiteCp = m.eval_cp;
        nextBestUci = m.bestmove ?? null;
      } else {
        const postEval = await queryStockfishApi(replay.fen(), 8, requestId);
        postWhiteCp = evalSnapshotToWhiteCp(postEval);
        nextBestUci = postEval.bestmove;
      }

      const cpLoss =
        typeof m.cp_loss === 'number'
          ? m.cp_loss
          : Math.max(0, m.color === 'white' ? preWhiteCp - postWhiteCp : postWhiteCp - preWhiteCp);

      const { quality, note } = classifyMoveQuality(cpLoss, m.uci, bestAltUci);
      const isPlayerMove = m.color === playerColor;

      if (isPlayerMove) {
        playerLosses.push(cpLoss);
        if (m.ply <= 12) phaseLosses.opening.push(cpLoss);
        else if (pieceCount <= 12) phaseLosses.endgame.push(cpLoss);
        else phaseLosses.middlegame.push(cpLoss);

        counts[quality] += 1;
      } else {
        opponentLosses.push(cpLoss);
      }

      let category: MistakeCategory | null = null;
      if (isPlayerMove && (quality === 'inaccuracy' || quality === 'mistake' || quality === 'blunder')) {
        category = categorizeMistake({
          ply: m.ply,
          cpLoss,
          chessBefore: beforeChess,
          move: m,
          playedKingCheck: replay.inCheck(),
        });
        mistakes.push({
          ply: m.ply,
          move: m.san,
          severity: quality,
          category,
          best_alternative: bestAltSan ?? bestAltUci ?? null,
          cp_loss: cpLoss,
          note: m.mistake_note || note,
        });
      }

      analyzedMoves.push({
        ply: m.ply,
        san: m.san,
        uci: m.uci,
        color: m.color,
        eval_cp: postWhiteCp,
        bestmove_uci: bestAltUci ?? null,
        bestmove_san: bestAltSan,
        cp_loss: cpLoss,
        quality,
        category,
        note: m.mistake_note || note,
      });

      preWhiteCp = postWhiteCp;
      preBestUci = nextBestUci;
    }

    const accuracyPct = cpLossToAccuracy(playerLosses);
    const opponentAccuracyPct = cpLossToAccuracy(opponentLosses);
    const phaseAccuracy = {
      opening: cpLossToAccuracy(phaseLosses.opening),
      middlegame: cpLossToAccuracy(phaseLosses.middlegame),
      endgame: cpLossToAccuracy(phaseLosses.endgame),
    };

    const recommendations = this.buildRecommendations(mistakes, phaseAccuracy, accuracyPct);
    const summary =
      moves.length === 0
        ? 'Партія ще у початковій позиції — зробіть кілька ходів для розбору.'
        : `Проаналізовано ${moves.length} півходів (Stockfish). Точність: ${accuracyPct}%. Неточностей: ${counts.inaccuracy}, помилок: ${counts.mistake}, грубих зівків: ${counts.blunder}.`;

    return {
      summary,
      pgn: replay.pgn() || moves.map((m) => m.san).join(' '),
      accuracy_pct: accuracyPct,
      opponent_accuracy_pct: opponentAccuracyPct,
      phase_accuracy: phaseAccuracy,
      counts,
      analyzed_moves: analyzedMoves,
      mistakes,
      recommendations,
    };
  }

  private buildRecommendations(
    mistakes: AnalysisMistake[],
    phases: { opening: number; middlegame: number; endgame: number },
    accuracyPct: number,
  ): string[] {
    const recs: string[] = [];
    const byCat: Record<string, number> = {};
    for (const m of mistakes) {
      if (m.category) byCat[m.category] = (byCat[m.category] ?? 0) + 1;
    }

    if ((byCat.hanging_piece ?? 0) > 0) {
      recs.push('Перед кожним ходом перевіряйте незахищені фігури та можливі відповіді з взяттям.');
    }
    if ((byCat.missed_tactic ?? 0) > 0) {
      recs.push('Тренуйте тактичні комбінації (вилки, звʼязки, подвійний удар) у режимі Задач.');
    }
    if ((byCat.opening_inaccuracy ?? 0) > 0 || phases.opening < 75) {
      recs.push('У дебюті боріться за центр (e4/d4) і робіть рокіровку у перші 10 ходів.');
    }
    if (phases.endgame < 75 || (byCat.endgame_error ?? 0) > 0) {
      recs.push('Активізуйте короля в ендшпілі та ведіть прохідні пішаки за підтримки фігур.');
    }
    if (recs.length === 0) {
      recs.push(
        accuracyPct >= 88
          ? 'Дуже чиста гра! Спробуйте вищий рівень складності або режим бліц 3+2.'
          : 'Зосередьтеся на пошуку кандидат-ходів суперника перед прийняттям рішення.',
      );
    }
    return recs;
  }

  public aggregateFromHistory(history: GameHistoryItem[]) {
    return history.map((item) => ({
      game: item,
      analysis: analysisRepository.getJobByGameId(item.game_id),
    }));
  }
}

export const gameAnalysisService = new GameAnalysisService();
