import { analysisRepository } from '../storage/analysisRepository.ts';
import { store } from '../storage/store.ts';
import type { GameHistoryItem, MistakeCategory, PublicUserDTO, UsagePeriod } from '../types.ts';

export interface MistakePatternSummary {
  category: MistakeCategory;
  label: string;
  occurrences: number;
  avg_cp_loss: number;
  recommendation: string;
}

export interface PlayerStatsDashboard {
  period: UsagePeriod;
  user: {
    user_id: string;
    username: string;
    email: string;
    adaptive_elo: number;
    recommended_level: PublicUserDTO['recommended_level'];
    xp: number;
    xp_level: number;
    win_streak: number;
    best_win_streak: number;
  };
  summary: {
    total_games: number;
    completed_games: number;
    wins: number;
    losses: number;
    draws: number;
    winrate_pct: number;
    total_moves: number;
    avg_accuracy_pct: number;
    total_mistakes: number;
    total_blunders: number;
  };
  phase_accuracy: {
    opening: number;
    middlegame: number;
    endgame: number;
  };
  by_level: Record<string, { games: number; wins: number; winrate_pct: number }>;
  elo_progression: Array<{ game_id: string; date: string; elo: number }>;
  mistake_patterns: MistakePatternSummary[];
  recent_games: Array<{
    game_id: string;
    created_at: string;
    level: string;
    game_mode: string;
    result: 'win' | 'loss' | 'draw' | 'active';
    moves_count: number;
    accuracy_pct: number;
    mistakes_count: number;
    blunders_count: number;
  }>;
}

const PATTERN_META: Record<MistakeCategory, { label: string; recommendation: string }> = {
  hanging_piece: {
    label: 'Незахищені фігури (зівки)',
    recommendation:
      'Перед кожним ходом виконуйте «перевірку безпеки»: чи не залишаються ваші фігури під боєм без захисту після ходу суперника.',
  },
  missed_tactic: {
    label: 'Пропущені тактичні удари',
    recommendation:
      'Щодня розвʼязуйте 5–10 задач у режимі «Тактика / Задачі» на вилки, звʼязки та подвійний удар.',
  },
  king_safety: {
    label: 'Послаблення безпеки короля',
    recommendation:
      'Намагайтесь робити рокіровку до 10-го ходу та не рухайте без потреби пішакове прикриття перед королем.',
  },
  endgame_error: {
    label: 'Помилки в ендшпілі',
    recommendation:
      'В ендшпілі активно виводьте короля до центру й підтримуйте прохідні пішаки турою ззаду.',
  },
  opening_inaccuracy: {
    label: 'Дебютні неточності',
    recommendation:
      'Дотримуйтесь базових принципів дебюту: центр (e4/d4), швидкий розвиток конів і слонів, рокіровка перед атакою ферзем.',
  },
  positional_error: {
    label: 'Позиційні прорахунки',
    recommendation:
      'Уникайте створення слабких ізольованих пішаків та переводьте найгіршу фігуру на кращу клітинку.',
  },
};

function isInPeriod(isoDate: string, period: UsagePeriod, now: Date): boolean {
  if (period === 'all') return true;
  const ts = new Date(isoDate).getTime();
  if (!Number.isFinite(ts)) return false;
  if (period === 'today') {
    return isoDate.slice(0, 10) === now.toISOString().slice(0, 10);
  }
  const days = period === 'week' ? 7 : 30;
  return ts >= now.getTime() - days * 86_400_000;
}

function resolveResult(item: GameHistoryItem): 'win' | 'loss' | 'draw' | 'active' {
  if (item.status === 'active') return 'active';
  if (item.winner === 'draw') return 'draw';
  return item.winner === item.player_color ? 'win' : 'loss';
}

export class PlayerStatsService {
  public getDashboard(user: PublicUserDTO, period: UsagePeriod = 'all', now = new Date()): PlayerStatsDashboard {
    const freshUser = store.findUserById(user.user_id);
    const pubUser = freshUser ? store.toPublicUser(freshUser) : user;

    // Filter strictly to games owned by this user for personal stats
    const allOwnGames = store
      .listAllHistory()
      .filter((g) => g.owner_id === pubUser.user_id);

    const games = allOwnGames.filter((g) => isInPeriod(g.created_at, period, now));

    let wins = 0;
    let losses = 0;
    let draws = 0;
    let completedGames = 0;
    let totalMoves = 0;
    let totalMistakes = 0;
    let totalBlunders = 0;

    const accuracies: number[] = [];
    const openingAccs: number[] = [];
    const middleAccs: number[] = [];
    const endAccs: number[] = [];

    const byLevel: Record<string, { games: number; wins: number; winrate_pct: number }> = {
      beginner: { games: 0, wins: 0, winrate_pct: 0 },
      intermediate: { games: 0, wins: 0, winrate_pct: 0 },
      advanced: { games: 0, wins: 0, winrate_pct: 0 },
      expert: { games: 0, wins: 0, winrate_pct: 0 },
    };

    const patternBuckets = new Map<MistakeCategory, { count: number; totalCpLoss: number }>();

    for (const g of games) {
      totalMoves += g.moves_count;
      totalMistakes += g.mistakes_count;
      totalBlunders += g.blunders_count;

      const res = resolveResult(g);
      if (res !== 'active') {
        completedGames += 1;
        if (res === 'win') wins += 1;
        else if (res === 'loss') losses += 1;
        else draws += 1;
      }

      if (!byLevel[g.level]) byLevel[g.level] = { games: 0, wins: 0, winrate_pct: 0 };
      byLevel[g.level].games += 1;
      if (res === 'win') byLevel[g.level].wins += 1;

      const job = analysisRepository.getJobByGameId(g.game_id);
      const analysis = job?.status === 'completed' ? job.result : undefined;
      const acc = analysis?.accuracy_pct ?? g.accuracy_pct;
      if (typeof acc === 'number') accuracies.push(acc);

      if (analysis) {
        openingAccs.push(analysis.phase_accuracy.opening);
        middleAccs.push(analysis.phase_accuracy.middlegame);
        endAccs.push(analysis.phase_accuracy.endgame);

        for (const m of analysis.mistakes) {
          const cat: MistakeCategory = m.category ?? 'positional_error';
          const bucket = patternBuckets.get(cat) ?? { count: 0, totalCpLoss: 0 };
          bucket.count += 1;
          bucket.totalCpLoss += m.cp_loss ?? 120;
          patternBuckets.set(cat, bucket);
        }
      } else {
        // Infer basic pattern counts from move records when deep job hasn't run yet
        for (const m of g.moves) {
          if (
            m.color === g.player_color &&
            (m.quality === 'inaccuracy' || m.quality === 'mistake' || m.quality === 'blunder')
          ) {
            const cat: MistakeCategory =
              m.ply <= 12
                ? 'opening_inaccuracy'
                : m.quality === 'blunder'
                  ? 'hanging_piece'
                  : 'missed_tactic';
            const bucket = patternBuckets.get(cat) ?? { count: 0, totalCpLoss: 0 };
            bucket.count += 1;
            bucket.totalCpLoss += m.cp_loss ?? 150;
            patternBuckets.set(cat, bucket);
          }
        }
      }
    }

    for (const lvl of Object.keys(byLevel)) {
      const entry = byLevel[lvl];
      entry.winrate_pct = entry.games > 0 ? Math.round((entry.wins / entry.games) * 100) : 0;
    }

    const avg = (arr: number[], fallback = 0) =>
      arr.length > 0 ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : fallback;

    const eloProgression = [...games]
      .reverse()
      .map((g) => ({
        game_id: g.game_id,
        date: g.created_at,
        elo: g.adaptive_elo_after ?? pubUser.adaptive_elo,
      }));

    const mistakePatterns: MistakePatternSummary[] = Array.from(patternBuckets.entries())
      .map(([cat, stats]) => ({
        category: cat,
        label: PATTERN_META[cat].label,
        occurrences: stats.count,
        avg_cp_loss: Math.round(stats.totalCpLoss / stats.count),
        recommendation: PATTERN_META[cat].recommendation,
      }))
      .sort((a, b) => b.occurrences - a.occurrences);

    const recentGames = games.slice(0, 15).map((g) => {
      const job = analysisRepository.getJobByGameId(g.game_id);
      return {
        game_id: g.game_id,
        created_at: g.created_at,
        level: g.level,
        game_mode: g.game_mode || 'classic',
        result: resolveResult(g),
        moves_count: g.moves_count,
        accuracy_pct: job?.result?.accuracy_pct ?? g.accuracy_pct ?? 100,
        mistakes_count: g.mistakes_count,
        blunders_count: g.blunders_count,
      };
    });

    return {
      period,
      user: {
        user_id: pubUser.user_id,
        username: pubUser.username,
        email: pubUser.email,
        adaptive_elo: pubUser.adaptive_elo,
        recommended_level: pubUser.recommended_level,
        xp: pubUser.xp,
        xp_level: pubUser.xp_level,
        win_streak: pubUser.win_streak,
        best_win_streak: pubUser.best_win_streak,
      },
      summary: {
        total_games: games.length,
        completed_games: completedGames,
        wins,
        losses,
        draws,
        winrate_pct: completedGames > 0 ? Math.round((wins / completedGames) * 100) : 0,
        total_moves: totalMoves,
        avg_accuracy_pct: avg(accuracies, games.length > 0 ? 85 : 0),
        total_mistakes: totalMistakes,
        total_blunders: totalBlunders,
      },
      phase_accuracy: {
        opening: avg(openingAccs, avg(accuracies, 0)),
        middlegame: avg(middleAccs, avg(accuracies, 0)),
        endgame: avg(endAccs, avg(accuracies, 0)),
      },
      by_level: byLevel,
      elo_progression: eloProgression,
      mistake_patterns: mistakePatterns,
      recent_games: recentGames,
    };
  }
}

export const playerStatsService = new PlayerStatsService();
