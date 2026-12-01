import { Chess, type Move } from 'chess.js';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type {
  EngineEvalSnapshot,
  GameLevel,
  MoveQuality,
  Playstyle,
  PuzzleMeta,
  ResolvedPlaystyle,
  StoredGame,
} from '../types.ts';
import { localStockfish, type StockfishPvLine } from './localStockfish.ts';

const PIECE_VALUES: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
};

export const CONCRETE_PLAYSTYLES: ResolvedPlaystyle[] = [
  'balanced',
  'aggressive',
  'defensive',
  'tactical',
  'positional',
];

export const PUZZLE_BANK: Array<{
  puzzle_id: string;
  title: string;
  theme: string;
  goal: string;
  fen: string;
  player_color: 'white' | 'black';
  solution_uci: string[];
}> = [
  {
    puzzle_id: 'puz-backrank-1',
    title: 'Мат по останній горизонталі',
    theme: 'Мат у 2 ходи',
    goal: 'Знайдіть комбінацію з матом у 2 ходи для білих.',
    fen: '6k1/5ppp/8/8/8/8/5PPP/3RR1K1 w - - 0 1',
    player_color: 'white',
    solution_uci: ['d1d8', 'e1e8'],
  },
  {
    puzzle_id: 'puz-fork-1',
    title: 'Королівська вилка конем',
    theme: 'Вилка',
    goal: 'Виграйте ферзя або туру чорних тактичним ударом.',
    fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQ1RK1 w kq - 0 1',
    player_color: 'white',
    solution_uci: ['f3g5'],
  },
  {
    puzzle_id: 'puz-smother-1',
    title: 'Матова атака на h7',
    theme: 'Атака на короля',
    goal: 'Знайдіть найсильніше продовження атаки.',
    fen: 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 1',
    player_color: 'white',
    solution_uci: ['c1g5'],
  },
];

export const CHALLENGE_BANK: Array<{
  id: string;
  title: string;
  description: string;
  fen: string;
  player_color: 'white' | 'black';
}> = [
  {
    id: 'chal-rook-endgame',
    title: 'Туровий ендшпіль (Лучена)',
    description: 'Реалізуйте зайвого пішака в технічному туровому ендшпілі.',
    fen: '4k3/4P3/8/8/8/8/3R4/4K2r w - - 0 1',
    player_color: 'white',
  },
  {
    id: 'chal-bishop-pair',
    title: 'Перевага двох слонів',
    description: 'Використайте пару слонів проти коня та слона в відкритій позиції.',
    fen: 'r2q1rk1/ppp2ppp/2n1bn2/3p4/3P4/2NBPN2/PPQ2PPP/R3K2R w KQ - 0 1',
    player_color: 'white',
  },
];

export function resolvePlaystyle(playstyle?: Playstyle): ResolvedPlaystyle {
  if (!playstyle || playstyle === 'random') {
    return CONCRETE_PLAYSTYLES[Math.floor(Math.random() * CONCRETE_PLAYSTYLES.length)];
  }
  return playstyle;
}

export function buildPuzzleMeta(index = 0): {
  puzzle: PuzzleMeta;
  fen: string;
  player_color: 'white' | 'black';
} {
  const picked = PUZZLE_BANK[Math.abs(index) % PUZZLE_BANK.length];
  return {
    puzzle: {
      puzzle_id: picked.puzzle_id,
      title: picked.title,
      theme: picked.theme,
      goal: picked.goal,
      solution_uci: [...picked.solution_uci],
      solved: false,
    },
    fen: picked.fen,
    player_color: picked.player_color,
  };
}

export function evaluateBoardMaterial(chess: Chess): number {
  let score = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      const val = PIECE_VALUES[sq.type] ?? 0;
      score += sq.color === 'w' ? val : -val;
    }
  }
  return score;
}

export function normalizeFenKey(fen: string): string {
  // Position key ignoring halfmove/fullmove counters to detect repeating positions cleanly
  return fen.split(' ').slice(0, 4).join(' ');
}

export function chooseLocalFallbackMove(
  chess: Chess,
  level: GameLevel,
): { move: Move; scoreCp: number } | null {
  const legal = chess.moves({ verbose: true });
  if (legal.length === 0) return null;

  const aiIsWhite = chess.turn() === 'w';
  const scored: Array<{ move: Move; score: number }> = [];

  for (const move of legal) {
    chess.move(move);
    let score = evaluateBoardMaterial(chess);
    if (chess.isCheckmate()) {
      score = aiIsWhite ? 100000 : -100000;
    } else if (chess.isCheck()) {
      score += aiIsWhite ? 45 : -45;
    }

    if (level === 'advanced' || level === 'expert') {
      const replies = chess.moves({ verbose: true });
      if (replies.length > 0) {
        let worstReply = aiIsWhite ? Infinity : -Infinity;
        for (const r of replies.slice(0, 20)) {
          chess.move(r);
          const replyScore = evaluateBoardMaterial(chess);
          chess.undo();
          if (aiIsWhite) {
            if (replyScore < worstReply) worstReply = replyScore;
          } else {
            if (replyScore > worstReply) worstReply = replyScore;
          }
        }
        score = worstReply;
      }
    }
    chess.undo();
    scored.push({ move, score });
  }

  scored.sort((a, b) => (aiIsWhite ? b.score - a.score : a.score - b.score));

  if (level === 'beginner') {
    const pool = scored.slice(0, Math.min(5, scored.length));
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { move: pick.move, scoreCp: pick.score };
  }

  const bestScore = scored[0].score;
  const tied = scored.filter((s) => s.score === bestScore);
  const pick = tied[Math.floor(Math.random() * tied.length)];
  return { move: pick.move, scoreCp: pick.score };
}

export function uciToMoveObj(chess: Chess, uci: string): Move | null {
  if (!uci || uci.length < 4) return null;
  const from = uci.slice(0, 2).toLowerCase();
  const to = uci.slice(2, 4).toLowerCase();
  const promotion = uci.length >= 5 ? uci[4].toLowerCase() : undefined;
  const legal = chess.moves({ verbose: true });
  return (
    legal.find(
      (m) => m.from === from && m.to === to && (!promotion || m.promotion === promotion),
    ) ?? null
  );
}

export async function queryStockfishApi(
  fen: string,
  depth: number,
  requestId: string,
  options: { multiPv?: number; limitStrengthElo?: number | null } = {},
): Promise<EngineEvalSnapshot & { lines?: StockfishPvLine[] }> {
  const start = Date.now();
  const targetDepth = Math.max(1, Math.min(20, Math.round(depth)));

  // 1. Prefer Local Stockfish 19 WASM engine (zero network flakiness, real MultiPV)
  try {
    const localRes = await localStockfish.analyze({
      fen,
      depth: targetDepth,
      multiPv: options.multiPv ?? 1,
      limitStrengthElo: options.limitStrengthElo ?? null,
      timeoutMs: targetDepth >= 15 ? 8000 : 4500,
    });
    if (localRes.bestmove) {
      const duration = Date.now() - start;
      emitTelemetry(
        'INFO',
        `Local Stockfish 19 depth=${localRes.depth} bestmove=${localRes.bestmove} eval=${localRes.evaluation ?? 'mate'} (${duration}ms)`,
        requestId,
        { component: 'stockfish', duration_ms: duration },
      );
      return {
        evaluation: localRes.evaluation,
        mate: localRes.mate,
        bestmove: localRes.bestmove,
        depth: localRes.depth,
        source: localRes.source,
        lines: localRes.lines,
      };
    }
  } catch (err) {
    emitTelemetry(
      'WARNING',
      `Local Stockfish fallback to HTTP API: ${err instanceof Error ? err.message : 'unavailable'}`,
      requestId,
      { component: 'stockfish' },
    );
  }

  // 2. Fallback to stockfish.online HTTP API
  try {
    const url = `https://stockfish.online/api/s/v2.php?fen=${encodeURIComponent(fen)}&depth=${Math.min(15, targetDepth)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (res.ok) {
      const data = (await res.json()) as {
        success?: boolean;
        evaluation?: number | null;
        mate?: number | null;
        bestmove?: string;
      };
      if (data.success && data.bestmove) {
        const match = data.bestmove.match(/bestmove\s+([a-h][1-8][a-h][1-8][qrbn]?)/i);
        const uci = match ? match[1].toLowerCase() : null;
        const duration = Date.now() - start;
        return {
          evaluation: typeof data.evaluation === 'number' ? data.evaluation : null,
          mate: typeof data.mate === 'number' ? data.mate : null,
          bestmove: uci,
          depth: targetDepth,
          source: 'stockfish.online',
        };
      }
    }
  } catch {
    // Try next fallback
  }

  // 3. Fallback to chess-api.com
  try {
    const res = await fetch('https://chess-api.com/v1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fen, depth: Math.min(15, targetDepth) }),
      signal: AbortSignal.timeout(3500),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        move?: string;
        eval?: number;
        mate?: number | null;
        depth?: number;
      };
      if (data.move) {
        return {
          evaluation: typeof data.eval === 'number' ? data.eval : null,
          mate: typeof data.mate === 'number' ? data.mate : null,
          bestmove: data.move.toLowerCase(),
          depth: data.depth ?? targetDepth,
          source: 'chess-api.com',
        };
      }
    }
  } catch {
    // Fall through to deterministic local fallback
  }

  const temp = new Chess(fen);
  const local = chooseLocalFallbackMove(temp, targetDepth >= 12 ? 'advanced' : 'intermediate');
  return {
    evaluation: local ? Number((local.scoreCp / 100).toFixed(2)) : 0,
    mate: null,
    bestmove: local ? `${local.move.from}${local.move.to}${local.move.promotion ?? ''}` : null,
    depth: 2,
    source: 'local-fallback',
  };
}

function playstyleAdjustmentCp(
  chess: Chess,
  move: Move,
  style: ResolvedPlaystyle,
): number {
  if (style === 'balanced') return 0;

  let bonus = 0;
  chess.move(move);
  const gaveCheck = chess.isCheck();
  const isMate = chess.isCheckmate();
  const isCapture = Boolean(move.captured);
  const isCastle = move.flags.includes('k') || move.flags.includes('q');
  const targetRank = Number(move.to[1]);
  const advancing = move.color === 'w' ? targetRank >= 5 : targetRank <= 4;
  const centerSquares = ['e4', 'd4', 'e5', 'd5', 'c4', 'c5', 'f4', 'f5'];
  const inCenter = centerSquares.includes(move.to);
  chess.undo();

  if (isMate) return 500;

  if (style === 'aggressive') {
    if (gaveCheck) bonus += 28;
    if (isCapture) bonus += 16;
    if (advancing) bonus += 10;
    if (move.piece === 'p' && (move.to[0] === 'g' || move.to[0] === 'h' || move.to[0] === 'f')) {
      bonus += 12;
    }
  } else if (style === 'defensive') {
    if (isCastle) bonus += 35;
    if (move.piece === 'p' && !advancing) bonus += 8;
    if (isCapture) bonus += 6;
    if (move.piece === 'k' && !isCastle) bonus -= 12;
  } else if (style === 'tactical') {
    if (gaveCheck) bonus += 25;
    if (isCapture) bonus += 22;
    if (move.promotion) bonus += 30;
    if (move.piece === 'n' && inCenter) bonus += 14;
  } else if (style === 'positional') {
    if (inCenter) bonus += 20;
    if (isCastle) bonus += 22;
    if ((move.piece === 'n' || move.piece === 'b') && !move.captured) bonus += 12;
  }
  return bonus;
}

function isRepetitiveOrBacktrackingMove(
  chess: Chess,
  move: Move,
  game: StoredGame,
): boolean {
  const aiColor = chess.turn() === 'w' ? 'white' : 'black';
  const aiMoves = game.moves.filter((m) => m.color === aiColor);

  // 1. Immediate back-and-forth oscillation by the same piece (e.g. Nf3 -> Ng1 or Ra1 -> Rb1 -> Ra1)
  if (aiMoves.length >= 1) {
    const lastAi = aiMoves[aiMoves.length - 1];
    if (lastAi.piece === move.piece && lastAi.to === move.from && lastAi.from === move.to) {
      return true;
    }
  }
  if (aiMoves.length >= 2) {
    const prev1 = aiMoves[aiMoves.length - 1];
    const prev2 = aiMoves[aiMoves.length - 2];
    if (prev1.piece === move.piece && prev2.piece === move.piece && !move.captured) {
      if (prev2.from === move.from && prev2.to === move.to) {
        return true;
      }
    }
  }

  // 2. Repeated board FEN check (2-fold / 3-fold prevention)
  chess.move(move);
  const key = normalizeFenKey(chess.fen());
  const seenBefore = game.position_counts?.[key] ?? 0;
  chess.undo();

  return seenBefore >= 1;
}

export function selectMoveWithAntiRepetitionAndStyle(params: {
  chess: Chess;
  candidates: Array<{ uci: string; engineCp: number }>;
  game: StoredGame;
  temperature: number;
  maxPool: number;
  suboptimalWindowCp: number;
}): { move: Move; adjustedCp: number } {
  const { chess, candidates, game, temperature, maxPool, suboptimalWindowCp } = params;
  const aiIsWhite = chess.turn() === 'w';
  const legal = chess.moves({ verbose: true });

  const evaluated: Array<{
    move: Move;
    rawAiCp: number;
    adjustedScore: number;
    isRepetitive: boolean;
  }> = [];

  for (const cand of candidates) {
    const m = uciToMoveObj(chess, cand.uci);
    if (!m) continue;
    const rawAiCp = aiIsWhite ? cand.engineCp : -cand.engineCp;
    const isRep = isRepetitiveOrBacktrackingMove(chess, m, game);
    const styleBonus = playstyleAdjustmentCp(chess, m, game.resolved_playstyle);
    evaluated.push({
      move: m,
      rawAiCp,
      adjustedScore: rawAiCp + styleBonus,
      isRepetitive: isRep,
    });
  }

  if (evaluated.length === 0) {
    return { move: legal[0], adjustedCp: 0 };
  }

  evaluated.sort((a, b) => b.rawAiCp - a.rawAiCp);
  const topRawCp = evaluated[0].rawAiCp;

  // Apply anti-repetition penalty UNLESS repeating move is forced/uniquely winning (>120cp lead or forced mate)
  for (const item of evaluated) {
    if (item.isRepetitive) {
      const secondRaw = evaluated.find((e) => e !== item)?.rawAiCp ?? item.rawAiCp - 200;
      const uniquelySound =
        item.rawAiCp >= 9000 || (item === evaluated[0] && item.rawAiCp - secondRaw >= 120);
      if (!uniquelySound) {
        item.adjustedScore -= 160;
      }
    }
  }

  evaluated.sort((a, b) => b.adjustedScore - a.adjustedScore);

  const safePool = evaluated
    .filter((e) => topRawCp - e.rawAiCp <= suboptimalWindowCp)
    .slice(0, Math.min(maxPool, evaluated.length));
  const pool = safePool.length > 0 ? safePool : [evaluated[0]];

  if (temperature <= 0 || pool.length === 1) {
    return { move: pool[0].move, adjustedCp: pool[0].rawAiCp };
  }

  const bestAdj = pool[0].adjustedScore;
  const weights = pool.map((c) => Math.exp((c.adjustedScore - bestAdj) / temperature));
  const sumW = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * sumW;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) {
      return { move: pool[i].move, adjustedCp: pool[i].rawAiCp };
    }
  }
  return { move: pool[0].move, adjustedCp: pool[0].rawAiCp };
}

export function evalSnapshotToWhiteCp(snap: EngineEvalSnapshot | null | undefined): number {
  if (!snap) return 0;
  if (typeof snap.mate === 'number') {
    return snap.mate > 0 ? 9000 : -9000;
  }
  if (typeof snap.evaluation === 'number') {
    return Math.round(snap.evaluation * 100);
  }
  return 0;
}

export function classifyMoveQuality(
  cpLoss: number,
  playedUci: string,
  bestUci: string | null,
): { quality: MoveQuality; note: string } {
  if (bestUci && playedUci === bestUci) {
    return { quality: 'best', note: 'Найкращий хід за оцінкою Stockfish.' };
  }
  if (cpLoss >= 300) {
    return {
      quality: 'blunder',
      note: `Груба помилка (втрата ${(cpLoss / 100).toFixed(1)} пішака)${bestUci ? `. Сильніше було: ${bestUci}` : ''}.`,
    };
  }
  if (cpLoss >= 150) {
    return {
      quality: 'mistake',
      note: `Помилка (втрата ${(cpLoss / 100).toFixed(1)} пішака)${bestUci ? `. Кращий варіант: ${bestUci}` : ''}.`,
    };
  }
  if (cpLoss >= 60) {
    return {
      quality: 'inaccuracy',
      note: `Неточність (−${(cpLoss / 100).toFixed(1)})${bestUci ? `. Точніше: ${bestUci}` : ''}.`,
    };
  }
  return { quality: 'good', note: 'Хороший надійний хід.' };
}

function buildCandidatesFromEval(
  chess: Chess,
  evalRes: EngineEvalSnapshot & { lines?: StockfishPvLine[] },
): Array<{ uci: string; engineCp: number }> {
  const candidates: Array<{ uci: string; engineCp: number }> = [];
  if (Array.isArray(evalRes.lines) && evalRes.lines.length > 0) {
    for (const line of evalRes.lines) {
      const cp =
        typeof line.cp === 'number'
          ? line.cp
          : typeof line.mate === 'number'
            ? line.mate > 0
              ? 9000
              : -9000
            : 0;
      if (line.uci) {
        candidates.push({ uci: line.uci, engineCp: cp });
      }
    }
  } else if (evalRes.bestmove) {
    candidates.push({
      uci: evalRes.bestmove,
      engineCp: evalSnapshotToWhiteCp(evalRes),
    });
  }

  // Ensure legal diversity if single-PV returned
  if (candidates.length < 3) {
    const legal = chess.moves({ verbose: true });
    const aiIsWhite = chess.turn() === 'w';
    for (const m of legal) {
      const uci = `${m.from}${m.to}${m.promotion ?? ''}`;
      if (candidates.some((c) => c.uci === uci)) continue;
      chess.move(m);
      let cp = evaluateBoardMaterial(chess);
      if (chess.isCheckmate()) cp = aiIsWhite ? 100000 : -100000;
      else if (chess.isCheck()) cp += aiIsWhite ? 25 : -25;
      chess.undo();
      candidates.push({ uci, engineCp: cp });
    }
  }
  return candidates;
}

export async function computeEngineReply(
  game: StoredGame,
  requestId: string,
): Promise<{ move: Move; engineLabel: string; evalSnapshot: EngineEvalSnapshot } | null> {
  if (game.opponent === 'human' || game.chess.isGameOver()) return null;

  const legal = game.chess.moves({ verbose: true });
  if (legal.length === 0) return null;

  const level = game.level;
  const targetElo =
    game.custom_elo ??
    (level === 'beginner'
      ? 900
      : level === 'intermediate'
        ? game.adaptive_elo
        : level === 'advanced'
          ? 1950
          : 2550);

  if (level === 'beginner') {
    const sf = await queryStockfishApi(game.chess.fen(), 1, requestId, { multiPv: 6 });
    const candidates = buildCandidatesFromEval(game.chess, sf);
    // Make beginner very weak and novice-like by allowing high randomness and large suboptimal window
    const chosen = selectMoveWithAntiRepetitionAndStyle({
      chess: game.chess,
      candidates,
      game,
      temperature: 800,
      maxPool: 6,
      suboptimalWindowCp: 700,
    });
    return {
      move: chosen.move,
      engineLabel: `Початковий тренер (Elo ~750 · ${game.resolved_playstyle})`,
      evalSnapshot: {
        evaluation: sf.evaluation,
        mate: sf.mate,
        bestmove: `${chosen.move.from}${chosen.move.to}${chosen.move.promotion ?? ''}`,
        depth: sf.depth ?? 1,
        source: sf.source,
      },
    };
  }

  if (level === 'intermediate') {
    const depth = 3;
    const sf = await queryStockfishApi(game.chess.fen(), depth, requestId, {
      multiPv: 5,
      limitStrengthElo: Math.max(900, Math.min(1150, targetElo - 250)),
    });
    const candidates = buildCandidatesFromEval(game.chess, sf);
    const chosen = selectMoveWithAntiRepetitionAndStyle({
      chess: game.chess,
      candidates,
      game,
      temperature: 200,
      maxPool: 5,
      suboptimalWindowCp: 250,
    });
    return {
      move: chosen.move,
      engineLabel: `Середній адаптивний (Elo ~1100 · d=${sf.depth ?? depth} · ${game.resolved_playstyle})`,
      evalSnapshot: {
        evaluation: sf.evaluation,
        mate: sf.mate,
        bestmove: `${chosen.move.from}${chosen.move.to}${chosen.move.promotion ?? ''}`,
        depth: sf.depth ?? depth,
        source: sf.source,
      },
    };
  }

  if (level === 'advanced') {
    const depth = 13;
    const sf = await queryStockfishApi(game.chess.fen(), depth, requestId, {
      multiPv: 2,
      limitStrengthElo: game.custom_elo ?? 1980,
    });
    const candidates = buildCandidatesFromEval(game.chess, sf);
    const chosen = selectMoveWithAntiRepetitionAndStyle({
      chess: game.chess,
      candidates,
      game,
      temperature: 22,
      maxPool: 2,
      suboptimalWindowCp: 25,
    });
    return {
      move: chosen.move,
      engineLabel: `Високий Stockfish (${game.custom_elo ?? 1980} Elo · d=${sf.depth ?? depth})`,
      evalSnapshot: {
        evaluation: sf.evaluation,
        mate: sf.mate,
        bestmove: `${chosen.move.from}${chosen.move.to}${chosen.move.promotion ?? ''}`,
        depth: sf.depth ?? depth,
        source: sf.source,
      },
    };
  }

  // Expert level (2300-2600+ Elo, full strength Stockfish depth 16)
  const depth = 16;
  const sf = await queryStockfishApi(game.chess.fen(), depth, requestId, {
    multiPv: 1,
    limitStrengthElo: game.custom_elo ?? null,
  });
  let move = sf.bestmove ? uciToMoveObj(game.chess, sf.bestmove) : null;
  if (!move) {
    move = chooseLocalFallbackMove(game.chess, 'expert')?.move ?? legal[0];
  }
  return {
    move,
    engineLabel: `Експерт Stockfish 19 (2500+ Elo · d=${sf.depth ?? depth})`,
    evalSnapshot: sf,
  };
}
