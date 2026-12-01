import { analysisRepository } from '../storage/analysisRepository.ts';
import { store } from '../storage/store.ts';
import type { GameHistoryItem, PublicUserDTO, StoredAnalysisJob } from '../types.ts';

export class GameHistoryService {
  public listForUser(user: PublicUserDTO): Array<
    GameHistoryItem & {
      analysis_status: StoredAnalysisJob['status'] | 'none';
    }
  > {
    const items = store.listHistoryForUser(user);
    return items.map((item) => {
      const job = analysisRepository.getJobByGameId(item.game_id);
      return {
        ...item,
        accuracy_pct: job?.result?.accuracy_pct ?? item.accuracy_pct,
        analysis_status: job?.status ?? 'none',
      };
    });
  }

  public getReview(gameId: string): {
    game: GameHistoryItem | null;
    analysis: StoredAnalysisJob | null;
  } {
    const game = store.getHistoryGame(gameId);
    const analysis = analysisRepository.getJobByGameId(gameId);
    return { game, analysis };
  }
}

export const gameHistoryService = new GameHistoryService();
