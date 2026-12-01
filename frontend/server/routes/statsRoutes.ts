import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../auth/rbac.ts';
import { gameAnalysisService } from '../services/GameAnalysisService.ts';
import { pdfExportService } from '../services/PdfExportService.ts';
import { playerStatsService } from '../services/PlayerStatsService.ts';
import { store } from '../storage/store.ts';
import type { UsagePeriod } from '../types.ts';

function parsePeriod(raw: unknown): UsagePeriod {
  if (typeof raw === 'string' && ['today', 'week', 'month', 'all'].includes(raw)) {
    return raw as UsagePeriod;
  }
  return 'all';
}

export function createStatsRouter(): Router {
  const router = Router();

  router.get('/api/stats/me', requireAuth, (req: Request, res: Response) => {
    const period = parsePeriod(req.query.period);
    const dashboard = playerStatsService.getDashboard(req.authUser!, period);
    res.json(dashboard);
  });

  router.get('/api/stats/mistake-patterns', requireAuth, (req: Request, res: Response) => {
    const period = parsePeriod(req.query.period);
    const dashboard = playerStatsService.getDashboard(req.authUser!, period);
    res.json({
      period,
      mistake_patterns: dashboard.mistake_patterns,
    });
  });

  router.get('/api/stats/export/pdf', requireAuth, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    try {
      const period = parsePeriod(req.query.period);
      const dashboard = playerStatsService.getDashboard(req.authUser!, period);
      const pdfBuffer = await pdfExportService.generatePlayerStatsPdf(req.authUser!, dashboard);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="chessmind-stats-${period}.pdf"`,
      );
      res.send(pdfBuffer);
    } catch (err) {
      res.status(500).json({
        error: {
          kind: 'pdf_export_failed',
          message: `Не вдалося сформувати PDF-звіт: ${err instanceof Error ? err.message : 'error'}`,
          retryable: true,
          request_id: requestId,
        },
      });
    }
  });

  router.get('/api/games/:gameId/export/pdf', requireAuth, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const gameId = String(req.params.gameId);
    const game = store.getHistoryGame(gameId);
    if (!game) {
      res.status(404).json({
        error: {
          kind: 'game_not_found',
          message: 'Партію для PDF-експорту не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (req.authUser!.role !== 'admin' && req.authUser!.user_id !== game.owner_id) {
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Доступ до експорту чужої партії заборонено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    try {
      const analysis = gameAnalysisService.getGameAnalysis(gameId);
      const pdfBuffer = await pdfExportService.generateGamePdf(game, analysis);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="chessmind-game-${gameId}.pdf"`,
      );
      res.send(pdfBuffer);
    } catch (err) {
      res.status(500).json({
        error: {
          kind: 'pdf_export_failed',
          message: `Не вдалося сформувати PDF партії: ${err instanceof Error ? err.message : 'error'}`,
          retryable: true,
          request_id: requestId,
        },
      });
    }
  });

  return router;
}
