import crypto from 'node:crypto';
import { Chess, type Move } from 'chess.js';
import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../auth/rbac.ts';
import {
  buildPuzzleMeta,
  CHALLENGE_BANK,
  classifyMoveQuality,
  computeEngineReply,
  evalSnapshotToWhiteCp,
  evaluateBoardMaterial,
  normalizeFenKey,
  queryStockfishApi,
  resolvePlaystyle,
} from '../engines/chessEngine.ts';
import { gameAnalysisService } from '../services/GameAnalysisService.ts';
import { gameHistoryService } from '../services/GameHistoryService.ts';
import { store } from '../storage/store.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type {
  GameHistoryItem,
  GameLevel,
  GameMode,
  Playstyle,
  PublicUserDTO,
  StoredGame,
  TimeControl,
  TurnColor,
} from '../types.ts';

export const activeGames = new Map<string, StoredGame>();
let gameCounter = 0;

function resolveTimeControl(
  mode: GameMode,
  customMinutes?: number,
  customIncrement?: number,
): TimeControl | null {
  if (mode === 'blitz') return { initial_sec: 180, increment_sec: 2, label: '3+2 Бліц' };
  if (mode === 'rapid') return { initial_sec: 600, increment_sec: 5, label: '10+5 Рапід' };
  if (mode === 'custom' && typeof customMinutes === 'number' && customMinutes > 0) {
    const mins = Math.max(1, Math.min(90, Math.round(customMinutes)));
    const inc = Math.max(0, Math.min(60, Math.round(customIncrement ?? 0)));
    return { initial_sec: mins * 60, increment_sec: inc, label: `${mins}+${inc}` };
  }
  return null;
}

function computeGameStatus(game: StoredGame): {
  status: 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'timeout' | 'survival_over';
  winner: TurnColor | 'draw' | null;
} {
  if (game.resigned_winner) {
    return { status: 'resigned', winner: game.resigned_winner };
  }
  if (game.timeout_winner) {
    return { status: 'timeout', winner: game.timeout_winner };
  }
  if (game.survival_failed) {
    return {
      status: 'survival_over',
      winner: game.player_color === 'white' ? 'black' : 'white',
    };
  }
  const { chess } = game;
  if (chess.isCheckmate()) {
    return {
      status: 'checkmate',
      winner: chess.turn() === 'w' ? 'black' : 'white',
    };
  }
  if (chess.isStalemate()) {
    return { status: 'stalemate', winner: 'draw' };
  }
  if (chess.isDraw()) {
    return { status: 'draw', winner: 'draw' };
  }
  return { status: 'active', winner: null };
}

export function serializeGame(game: StoredGame) {
  const { chess } = game;
  const { status, winner } = computeGameStatus(game);

  return {
    game_id: game.game_id,
    status,
    level: game.level,
    game_mode: game.game_mode,
    playstyle: game.playstyle,
    resolved_playstyle: game.resolved_playstyle,
    opponent: game.opponent,
    engine_label: game.engine_label,
    adaptive_elo: game.adaptive_elo,
    custom_elo: game.custom_elo ?? null,
    player_color: game.player_color,
    starter_mode: game.starter_mode,
    starter_note: game.starter_note,
    current_turn: chess.turn() === 'w' ? ('white' as const) : ('black' as const),
    fen: chess.fen(),
    is_check: chess.isCheck(),
    is_checkmate: chess.isCheckmate(),
    is_draw: chess.isDraw() || chess.isStalemate(),
    winner,
    moves: game.moves,
    captured: game.captured,
    last_move: game.last_move,
    engine_eval: game.engine_eval,
    last_player_feedback: game.last_player_feedback,
    time_control: game.time_control,
    clocks: game.clocks,
    survival_lives: game.survival_lives,
    puzzle_meta: game.puzzle_meta,
    challenge_title: game.challenge_title ?? null,
  };
}

function recordMoveOnGame(
  game: StoredGame,
  move: Move,
  engine?: string,
  analysis?: {
    eval_cp?: number | null;
    mate?: number | null;
    bestmove?: string | null;
    quality?: StoredGame['moves'][number]['quality'];
    cp_loss?: number;
    mistake_note?: string | null;
  },
) {
  const color: TurnColor = move.color === 'w' ? 'white' : 'black';
  if (move.captured) {
    game.captured[color].push(move.captured);
  }
  const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
  game.last_move = { from: move.from, to: move.to };

  const fen = game.chess.fen();
  const key = normalizeFenKey(fen);
  game.position_counts[key] = (game.position_counts[key] ?? 0) + 1;

  game.moves.push({
    ply: game.moves.length + 1,
    san: move.san,
    uci,
    from: move.from,
    to: move.to,
    color,
    piece: move.piece,
    captured: move.captured,
    fen,
    timestamp: new Date().toISOString(),
    engine,
    ...analysis,
  });
}

function computeAccuracyPct(game: StoredGame): number {
  const playerMoves = game.moves.filter(
    (m) => m.color === game.player_color && typeof m.cp_loss === 'number',
  );
  if (playerMoves.length === 0) return 100;
  const avgLoss =
    playerMoves.reduce((sum, m) => sum + Math.min(500, m.cp_loss ?? 0), 0) / playerMoves.length;
  return Math.max(15, Math.min(100, Math.round(103 * Math.exp(-0.0038 * avgLoss))));
}

function syncGameToHistory(game: StoredGame, xpAwarded?: number) {
  const serialized = serializeGame(game);
  const mistakesCount = game.moves.filter(
    (m) => m.color === game.player_color && (m.quality === 'mistake' || m.quality === 'inaccuracy'),
  ).length;
  const blundersCount = game.moves.filter(
    (m) => m.color === game.player_color && m.quality === 'blunder',
  ).length;

  if (serialized.status !== 'active' && !game.finished_at) {
    game.finished_at = new Date().toISOString();
  }

  const existing = store.getHistoryGame(game.game_id);
  const item: GameHistoryItem = {
    game_id: game.game_id,
    owner_id: game.owner_id,
    username: game.username,
    level: game.level,
    game_mode: game.game_mode,
    playstyle: game.resolved_playstyle,
    status: serialized.status,
    winner: serialized.winner,
    player_color: game.player_color,
    moves_count: game.moves.length,
    mistakes_count: mistakesCount,
    blunders_count: blundersCount,
    accuracy_pct: computeAccuracyPct(game),
    adaptive_elo_after: game.adaptive_elo,
    xp_awarded: (existing?.xp_awarded ?? 0) + (xpAwarded ?? 0),
    created_at: game.created_at,
    finished_at: game.finished_at,
    fen: serialized.fen,
    moves: game.moves,
  };
  store.upsertHistoryGame(item);
}

function canAccessGame(user: PublicUserDTO | null | undefined, ownerId: string): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.user_id === ownerId;
}

function updateClockOnMove(game: StoredGame, side: TurnColor): boolean {
  if (!game.clocks || !game.time_control) return false;
  const now = Date.now();
  const elapsed = game.last_clock_tick_at ? Math.max(0, now - game.last_clock_tick_at) : 0;
  game.last_clock_tick_at = now;

  if (side === 'white') {
    game.clocks.white_ms = Math.max(0, game.clocks.white_ms - elapsed);
    if (game.clocks.white_ms <= 0) {
      game.timeout_winner = 'black';
      return true;
    }
    game.clocks.white_ms += game.time_control.increment_sec * 1000;
  } else {
    game.clocks.black_ms = Math.max(0, game.clocks.black_ms - elapsed);
    if (game.clocks.black_ms <= 0) {
      game.timeout_winner = 'white';
      return true;
    }
    game.clocks.black_ms += game.time_control.increment_sec * 1000;
  }
  return false;
}

export async function applyMoveAndAnalyze(
  game: StoredGame,
  rawMove: string,
  user: PublicUserDTO | null | undefined,
  requestId: string,
) {
  if (!canAccessGame(user, game.owner_id)) {
    return {
      ok: false as const,
      status: 403,
      error: {
        kind: 'forbidden',
        message: 'У вас немає доступу до цієї партії.',
        retryable: false,
        request_id: requestId,
      },
    };
  }

  const currentStatus = computeGameStatus(game);
  if (currentStatus.status !== 'active') {
    return {
      ok: false as const,
      status: 409,
      error: {
        kind: 'game_finished',
        message: 'Ця партія вже завершена.',
        retryable: false,
        request_id: requestId,
      },
    };
  }

  const turnColor: TurnColor = game.chess.turn() === 'w' ? 'white' : 'black';
  if (game.opponent !== 'human' && turnColor !== game.player_color) {
    return {
      ok: false as const,
      status: 409,
      error: {
        kind: 'not_your_turn',
        message: 'Зараз черга ходу суперника.',
        retryable: false,
        request_id: requestId,
      },
    };
  }

  const timedOut = updateClockOnMove(game, turnColor);
  if (timedOut) {
    syncGameToHistory(game, 0);
    return {
      ok: true as const,
      payload: {
        ...serializeGame(game),
        move: rawMove,
        computer_move: null,
        computer_engine: null,
      },
    };
  }

  const preEval =
    game.engine_eval && game.engine_eval.bestmove
      ? game.engine_eval
      : await queryStockfishApi(game.chess.fen(), 8, requestId);
  const preWhiteCp = evalSnapshotToWhiteCp(preEval);

  let appliedMove: Move | null = null;
  try {
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(rawMove)) {
      const from = rawMove.slice(0, 2).toLowerCase();
      const to = rawMove.slice(2, 4).toLowerCase();
      const promotion = rawMove.length === 5 ? rawMove[4].toLowerCase() : undefined;
      appliedMove = game.chess.move({ from, to, promotion });
    } else {
      appliedMove = game.chess.move(rawMove);
    }
  } catch {
    appliedMove = null;
  }

  if (!appliedMove) {
    emitTelemetry('WARNING', `Illegal move rejected: "${rawMove}" in ${game.game_id}`, requestId, {
      component: 'engine',
    });
    return {
      ok: false as const,
      status: 400,
      error: {
        kind: 'invalid_move',
        message: 'Неможливо виконати цей шаховий хід.',
        retryable: false,
        request_id: requestId,
      },
    };
  }

  const playedUci = `${appliedMove.from}${appliedMove.to}${appliedMove.promotion ?? ''}`;
  const postEval = await queryStockfishApi(game.chess.fen(), 8, requestId);
  const postWhiteCp = evalSnapshotToWhiteCp(postEval);
  const cpLoss = Math.max(
    0,
    game.player_color === 'white' ? preWhiteCp - postWhiteCp : postWhiteCp - preWhiteCp,
  );
  const { quality, note } = classifyMoveQuality(cpLoss, playedUci, preEval.bestmove);

  recordMoveOnGame(game, appliedMove, 'player', {
    eval_cp: postWhiteCp,
    mate: postEval.mate,
    bestmove: preEval.bestmove,
    quality,
    cp_loss: cpLoss,
    mistake_note: note,
  });

  game.engine_eval = postEval;
  game.last_player_feedback = {
    ply: game.moves.length,
    move: appliedMove.san,
    quality,
    cp_loss: cpLoss,
    bestmove: preEval.bestmove,
    note,
  };

  // Puzzle solution check
  let puzzleSolvedNow = false;
  if (game.game_mode === 'puzzle' && game.puzzle_meta && !game.puzzle_meta.solved) {
    const playerMoveIdx = game.moves.filter((m) => m.color === game.player_color).length - 1;
    const expectedUci = game.puzzle_meta.solution_uci[playerMoveIdx];
    if (
      (expectedUci && playedUci === expectedUci) ||
      quality === 'best' ||
      game.chess.isCheckmate()
    ) {
      if (
        playerMoveIdx + 1 >= game.puzzle_meta.solution_uci.length ||
        game.chess.isCheckmate()
      ) {
        game.puzzle_meta.solved = true;
        puzzleSolvedNow = true;
      }
    }
  }

  // Survival mode life deduction on mistake/blunder
  if (game.game_mode === 'survival' && game.survival_lives !== null) {
    if (quality === 'blunder' || quality === 'mistake') {
      game.survival_lives = Math.max(0, game.survival_lives - 1);
      if (game.survival_lives === 0) {
        game.survival_failed = true;
      }
    }
  }

  if (game.level === 'intermediate') {
    const deltaElo =
      quality === 'best'
        ? 6
        : quality === 'good'
          ? 2
          : quality === 'inaccuracy'
            ? -3
            : quality === 'mistake'
              ? -8
              : -14;
    game.adaptive_elo = Math.min(1850, Math.max(1100, game.adaptive_elo + deltaElo));
    game.engine_label = `Адаптивний режим (${game.adaptive_elo} Elo · ${game.resolved_playstyle})`;
  }

  let computerMoveUci: string | null = null;
  let computerEngine: string | null = null;

  if (game.opponent !== 'human' && computeGameStatus(game).status === 'active') {
    const reply = await computeEngineReply(game, requestId);
    if (reply) {
      game.chess.move(reply.move);
      recordMoveOnGame(game, reply.move, reply.engineLabel, {
        eval_cp: evalSnapshotToWhiteCp(reply.evalSnapshot),
        mate: reply.evalSnapshot.mate,
        bestmove: reply.evalSnapshot.bestmove,
      });
      game.engine_eval = reply.evalSnapshot;
      computerMoveUci = `${reply.move.from}${reply.move.to}${reply.move.promotion ?? ''}`;
      computerEngine = reply.engineLabel;
      if (game.time_control && game.clocks) {
        game.clocks[game.player_color === 'white' ? 'black_ms' : 'white_ms'] +=
          game.time_control.increment_sec * 1000;
        game.last_clock_tick_at = Date.now();
      }
    }
  }

  const endState = computeGameStatus(game);
  let moveXp = quality === 'best' ? 12 : quality === 'good' ? 6 : 2;
  let outcome: 'win' | 'loss' | 'draw' | null = null;

  if (endState.status !== 'active') {
    if (endState.winner === game.player_color) {
      outcome = 'win';
      moveXp += game.level === 'expert' ? 100 : game.level === 'advanced' ? 75 : 50;
      if (game.level === 'intermediate') {
        game.adaptive_elo = Math.min(1850, game.adaptive_elo + 25);
      }
    } else if (endState.winner === 'draw') {
      outcome = 'draw';
      moveXp += 20;
    } else {
      outcome = 'loss';
      moveXp += 10;
      if (game.level === 'intermediate') {
        game.adaptive_elo = Math.max(1100, game.adaptive_elo - 20);
      }
    }
  }

  let totalXpAwarded = 0;
  let newlyUnlocked: Array<{ id: string; title: string; description: string }> = [];
  if (user) {
    store.updateUserStats(user.user_id, game.adaptive_elo, 0);
    const blundersInGame = game.moves.filter(
      (m) => m.color === game.player_color && m.quality === 'blunder',
    ).length;
    const progressRes = store.awardProgress(user.user_id, {
      xpDelta: moveXp + (puzzleSolvedNow ? 45 : 0),
      qualityMoveIncrement: quality === 'best' || quality === 'good' ? 1 : 0,
      outcome,
      level: game.level,
      blundersInGame,
      puzzleSolved: puzzleSolvedNow,
      movesInGame: game.moves.length,
    });
    totalXpAwarded = progressRes.xpAwarded;
    newlyUnlocked = progressRes.unlocked;
  }

  syncGameToHistory(game, totalXpAwarded);

  if (endState.status !== 'active') {
    gameAnalysisService.enqueueAnalysis({
      gameId: game.game_id,
      ownerId: game.owner_id,
      moves: game.moves,
      playerColor: game.player_color,
      requestId,
    });
  }

  return {
    ok: true as const,
    payload: {
      ...serializeGame(game),
      move: playedUci,
      computer_move: computerMoveUci,
      computer_engine: computerEngine,
      xp_awarded: totalXpAwarded,
      unlocked_achievements: newlyUnlocked,
    },
  };
}

export function createGameRouter(): Router {
  const router = Router();

  router.get('/api/games/progression', requireAuth, (req: Request, res: Response) => {
    const fresh = store.findUserById(req.authUser!.user_id);
    if (!fresh) {
      res.status(404).json({ error: { kind: 'not_found', message: 'Користувача не знайдено.' } });
      return;
    }
    const pub = store.toPublicUser(fresh);
    res.json({
      adaptive_elo: pub.adaptive_elo,
      recommended_level: pub.recommended_level,
      xp: pub.xp,
      xp_level: pub.xp_level,
      wins: pub.wins,
      losses: pub.losses,
      draws: pub.draws,
      win_streak: pub.win_streak,
      best_win_streak: pub.best_win_streak,
      achievements: pub.achievements,
      daily_challenge: pub.daily_challenge,
    });
  });

  router.get('/api/games/history', requireAuth, (req: Request, res: Response) => {
    const items = gameHistoryService.listForUser(req.authUser!);
    res.json({ games: items });
  });

  router.get('/api/games/:gameId/review', requireAuth, (req: Request, res: Response) => {
    const gameId = String(req.params.gameId);
    const { game, analysis } = gameHistoryService.getReview(gameId);
    if (!game) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Запис партії не знайдено в історії.',
          retryable: false,
          request_id: String(res.locals.requestId || '-'),
        },
      });
      return;
    }
    if (!canAccessGame(req.authUser, game.owner_id)) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'У вас немає прав на перегляд цієї партії.',
          retryable: false,
          request_id: String(res.locals.requestId || '-'),
        },
      });
      return;
    }
    res.json({ ...game, analysis });
  });

  router.get('/api/games/:gameId/analysis', requireAuth, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const gameId = String(req.params.gameId);
    const active = activeGames.get(gameId);
    const hist = store.getHistoryGame(gameId);
    const ownerId = active?.owner_id ?? hist?.owner_id;
    const moves = active?.moves ?? hist?.moves;
    const playerColor = active?.player_color ?? hist?.player_color ?? 'white';

    if (!ownerId || !moves) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Партію для аналізу не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (!canAccessGame(req.authUser, ownerId)) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Доступ до аналізу чужої партії заборонено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const force = req.query.force === 'true';
    const existing = gameAnalysisService.getGameAnalysis(gameId);
    if (existing && !force) {
      res.json(existing);
      return;
    }

    const { job } = gameAnalysisService.enqueueAnalysis({
      gameId,
      ownerId,
      moves,
      playerColor,
      force,
      requestId,
    });
    const completed = await gameAnalysisService.waitForGameAnalysis(gameId);
    res.json(completed ?? job);
  });

  router.post('/api/games', requireAuth, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const user = req.authUser!;
    const body = req.body ?? {};

    const level: GameLevel = ['beginner', 'intermediate', 'advanced', 'expert'].includes(body.level)
      ? body.level
      : 'intermediate';
    const gameMode: GameMode = [
      'classic',
      'blitz',
      'rapid',
      'puzzle',
      'survival',
      'training',
      'challenge',
      'custom',
    ].includes(body.game_mode)
      ? body.game_mode
      : 'classic';
    const playstyle: Playstyle = [
      'balanced',
      'aggressive',
      'defensive',
      'tactical',
      'positional',
      'random',
    ].includes(body.playstyle)
      ? body.playstyle
      : 'balanced';
    const resolvedPlaystyle = resolvePlaystyle(playstyle);

    const starterMode: StoredGame['starter_mode'] = ['random', 'white', 'black'].includes(
      body.starter_mode,
    )
      ? body.starter_mode
      : 'random';

    const customElo =
      typeof body.custom_elo === 'number' && Number.isFinite(body.custom_elo)
        ? Math.max(800, Math.min(2800, Math.round(body.custom_elo)))
        : null;

    const chess = new Chess();
    let puzzleMeta: StoredGame['puzzle_meta'] = null;
    let challengeTitle: string | null = null;
    let forcedColor: TurnColor | null = null;

    if (gameMode === 'puzzle') {
      const idx =
        typeof body.puzzle_index === 'number'
          ? body.puzzle_index
          : Math.floor(Math.random() * 3);
      const puz = buildPuzzleMeta(idx);
      chess.load(puz.fen);
      puzzleMeta = puz.puzzle;
      forcedColor = puz.player_color;
    } else if (gameMode === 'challenge') {
      const idx =
        typeof body.challenge_index === 'number'
          ? body.challenge_index
          : Math.floor(Math.random() * CHALLENGE_BANK.length);
      const chal = CHALLENGE_BANK[Math.abs(idx) % CHALLENGE_BANK.length];
      chess.load(chal.fen);
      challengeTitle = `${chal.title} — ${chal.description}`;
      forcedColor = chal.player_color;
    } else if (
      gameMode === 'custom' &&
      typeof body.custom_fen === 'string' &&
      body.custom_fen.trim()
    ) {
      try {
        chess.load(body.custom_fen.trim());
      } catch {
        res.status(422).json({
          error: {
            kind: 'invalid_fen',
            message: 'Некоректний FEN для власної позиції.',
            retryable: false,
            request_id: requestId,
          },
        });
        return;
      }
    }

    const opponent: StoredGame['opponent'] =
      level === 'advanced' || level === 'expert' ? 'stockfish' : 'maia';
    const adaptiveElo = user.adaptive_elo ?? 1350;
    const styleLabelMap: Record<string, string> = {
      balanced: 'Збалансований',
      aggressive: 'Агресивний',
      defensive: 'Захисний',
      tactical: 'Тактичний',
      positional: 'Позиційний',
    };

    const engineLabel =
      level === 'beginner'
        ? `Початковий (800-1000 Elo · ${styleLabelMap[resolvedPlaystyle]})`
        : level === 'intermediate'
          ? `Середній адаптивний (${adaptiveElo} Elo · ${styleLabelMap[resolvedPlaystyle]})`
          : level === 'advanced'
            ? `Високий (Stockfish d=13 · ${styleLabelMap[resolvedPlaystyle]})`
            : `Експерт (Stockfish 19 d=16 · 2500+ Elo)`;

    const playerColor: TurnColor =
      forcedColor ??
      (starterMode === 'random'
        ? crypto.randomInt(0, 2) === 0
          ? 'white'
          : 'black'
        : starterMode);

    const starterNote = puzzleMeta
      ? `Задача: ${puzzleMeta.title} (${puzzleMeta.goal})`
      : challengeTitle
        ? `Виклик: ${challengeTitle}`
        : starterMode === 'random'
          ? playerColor === 'white'
            ? 'Жереб: ви ходите першим (Білі)'
            : 'Жереб: першим ходить суперник (Білі), ви граєте Чорними'
          : playerColor === 'white'
            ? 'Ви граєте Білими (ходите першим)'
            : 'Першим ходить суперник (Білі), ви граєте Чорними';

    const timeControl = resolveTimeControl(
      gameMode,
      typeof body.time_minutes === 'number' ? body.time_minutes : undefined,
      typeof body.increment_sec === 'number' ? body.increment_sec : undefined,
    );

    gameCounter += 1;
    const gameId = `game-${Date.now().toString(36).slice(-4)}-${String(gameCounter).padStart(3, '0')}`;
    const startFenKey = normalizeFenKey(chess.fen());

    const game: StoredGame = {
      game_id: gameId,
      owner_id: user.user_id,
      username: user.username,
      level,
      game_mode: gameMode,
      playstyle,
      resolved_playstyle: resolvedPlaystyle,
      opponent,
      engine_label: engineLabel,
      adaptive_elo: adaptiveElo,
      custom_elo: customElo,
      player_color: playerColor,
      starter_mode: starterMode,
      starter_note: starterNote,
      chess,
      moves: [],
      captured: { white: [], black: [] },
      last_move: null,
      engine_eval: {
        evaluation: 0.2,
        mate: null,
        bestmove: puzzleMeta?.solution_uci[0] ?? 'e2e4',
        depth: 8,
        source: 'opening',
      },
      last_player_feedback: null,
      time_control: timeControl,
      clocks: timeControl
        ? { white_ms: timeControl.initial_sec * 1000, black_ms: timeControl.initial_sec * 1000 }
        : null,
      last_clock_tick_at: timeControl ? Date.now() : null,
      survival_lives: gameMode === 'survival' ? 3 : null,
      puzzle_meta: puzzleMeta,
      challenge_title: challengeTitle,
      position_counts: { [startFenKey]: 1 },
      created_at: new Date().toISOString(),
    };
    activeGames.set(gameId, game);
    store.updateUserStats(user.user_id, adaptiveElo, 1);

    emitTelemetry(
      'INFO',
      `Created ${gameId} (${user.username}): level=${level} mode=${gameMode} style=${resolvedPlaystyle} color=${playerColor}`,
      requestId,
      { component: 'storage' },
    );

    const sideToMoveColor: TurnColor = chess.turn() === 'w' ? 'white' : 'black';
    if (sideToMoveColor !== playerColor) {
      const reply = await computeEngineReply(game, requestId);
      if (reply) {
        game.chess.move(reply.move);
        recordMoveOnGame(game, reply.move, reply.engineLabel, {
          eval_cp: evalSnapshotToWhiteCp(reply.evalSnapshot),
          mate: reply.evalSnapshot.mate,
          bestmove: reply.evalSnapshot.bestmove,
        });
        game.engine_eval = reply.evalSnapshot;
      }
    }

    syncGameToHistory(game, 0);
    res.status(200).json(serializeGame(game));
  });

  router.post('/api/games/:gameId/resign', requireAuth, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const game = activeGames.get(String(req.params.gameId));
    if (!game) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Партію не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (!canAccessGame(req.authUser, game.owner_id)) {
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
    if (computeGameStatus(game).status === 'active') {
      game.resigned_winner = game.player_color === 'white' ? 'black' : 'white';
      store.awardProgress(req.authUser!.user_id, {
        xpDelta: 5,
        outcome: 'loss',
        level: game.level,
      });
      syncGameToHistory(game, 5);
      gameAnalysisService.enqueueAnalysis({
        gameId: game.game_id,
        ownerId: game.owner_id,
        moves: game.moves,
        playerColor: game.player_color,
        requestId,
      });
    }
    res.json(serializeGame(game));
  });

  router.get('/api/games/:gameId', requireAuth, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const game = activeGames.get(String(req.params.gameId));
    if (!game) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Партію не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (!canAccessGame(req.authUser, game.owner_id)) {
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
    res.json(serializeGame(game));
  });

  router.post('/api/games/:gameId/moves', requireAuth, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const game = activeGames.get(String(req.params.gameId));
    if (!game) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Партію не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const rawMove = typeof req.body?.move === 'string' ? req.body.move.trim() : '';
    if (!rawMove) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Поле move є обовʼязковим.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const outcome = await applyMoveAndAnalyze(game, rawMove, req.authUser, requestId);
    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json(outcome.payload);
  });

  router.post('/api/engine/evaluate', requireAuth, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const gameId = typeof req.body?.game_id === 'string' ? req.body.game_id : '';
    const game = gameId ? activeGames.get(gameId) : undefined;
    if (game && !canAccessGame(req.authUser, game.owner_id)) {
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
    const fen =
      typeof req.body?.fen === 'string' && req.body.fen.includes('/')
        ? req.body.fen
        : game?.chess.fen() || new Chess().fen();
    const depth = Number(req.body?.depth) || 10;

    const evalSnapshot = await queryStockfishApi(fen, Math.min(Math.max(depth, 2), 18), requestId);
    if (game) {
      game.engine_eval = evalSnapshot;
    }
    res.json({ ...evalSnapshot, request_id: requestId });
  });

  router.post('/api/games/analyze', requireAuth, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const gameId = typeof req.body?.game_id === 'string' ? req.body.game_id : '';
    const force = req.body?.force === true;
    const active = activeGames.get(gameId);
    const hist = store.getHistoryGame(gameId);
    const ownerId = active?.owner_id ?? hist?.owner_id;
    const moves = active?.moves ?? hist?.moves;
    const playerColor = active?.player_color ?? hist?.player_color ?? 'white';

    if (!ownerId || !moves) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Партію для аналізу не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (!canAccessGame(req.authUser, ownerId)) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Доступ до аналізу чужої партії заборонено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const { job, duplicate_prevented } = gameAnalysisService.enqueueAnalysis({
      gameId,
      ownerId,
      moves,
      playerColor,
      force,
      requestId,
    });

    res.status(202).json({
      job_id: job.job_id,
      game_id: gameId,
      status: job.status,
      duplicate_prevented,
    });
  });

  router.get('/api/games/analyze/:jobId', requireAuth, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const job = gameAnalysisService.getJob(String(req.params.jobId));
    if (!job) {
      res.status(404).json({
        error: {
          kind: 'job_not_found',
          message: 'Завдання аналізу не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (!canAccessGame(req.authUser, job.owner_id)) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Доступ до чужого аналізу заборонено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    res.json(job);
  });

  return router;
}
