import { Router, type Request, type Response } from 'express';
import { requireAuth, requireRole } from '../auth/rbac.ts';
import { PRIMARY_ADMIN_EMAIL } from '../config/settings.ts';
import { aiProviderManager } from '../providers/manager.ts';
import { store } from '../storage/store.ts';
import { usageRepository } from '../storage/usageRepository.ts';
import {
  aiUsage,
  clearTelemetryLogs,
  emitTelemetry,
  getTelemetryLogs,
  getUsageSnapshot,
  PRIMARY_TEXT_MODEL,
  registerSseClient,
  unregisterSseClient,
} from '../telemetry/telemetryService.ts';
import type { UsagePeriod, UserRole } from '../types.ts';

export function createAdminRouter(): Router {
  const router = Router();
  const adminGuard = [requireAuth, requireRole('admin')];

  router.get('/api/telemetry/logs', ...adminGuard, (_req: Request, res: Response) => {
    res.json({
      logs: getTelemetryLogs(),
      usage: getUsageSnapshot(),
    });
  });

  router.delete('/api/telemetry/logs', ...adminGuard, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    clearTelemetryLogs();
    emitTelemetry('INFO', 'Telemetry log buffer cleared by admin', requestId, {
      component: 'storage',
    });
    store.addAuditLog({
      actor_id: req.authUser!.user_id,
      actor_email: req.authUser!.email,
      actor_name: req.authUser!.username,
      action: 'CLEAR_TELEMETRY_LOGS',
      details: 'Admin cleared telemetry log buffer',
      request_id: requestId,
    });
    res.json({ cleared: true, logs: getTelemetryLogs(), usage: getUsageSnapshot() });
  });

  router.post('/api/admin/settings', ...adminGuard, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const newLimit = Number(req.body?.model_token_limit);
    if (Number.isFinite(newLimit) && newLimit >= 100) {
      aiUsage.model_token_limit = Math.round(newLimit);
      usageRepository.updateQuotas({ model_token_limit: Math.round(newLimit) });
    }
    if (req.body?.reset_active_model) {
      aiUsage.active_model = aiProviderManager.getConfig().primary_model || PRIMARY_TEXT_MODEL;
    }
    store.addAuditLog({
      actor_id: req.authUser!.user_id,
      actor_email: req.authUser!.email,
      actor_name: req.authUser!.username,
      action: 'UPDATE_AI_SETTINGS',
      details: `model_token_limit=${aiUsage.model_token_limit}, active_model=${aiUsage.active_model}`,
      request_id: requestId,
    });
    res.json({ usage: getUsageSnapshot(), quotas: usageRepository.getQuotas() });
  });

  router.get('/api/admin/ai-config', ...adminGuard, (_req: Request, res: Response) => {
    res.json({
      config: aiProviderManager.getConfig(),
      providers: aiProviderManager.listProviderCapabilities(),
      circuits: aiProviderManager.getCircuitStatuses(),
    });
  });

  router.patch('/api/admin/ai-config', ...adminGuard, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const updated = aiProviderManager.updateConfig(req.body ?? {});
    aiUsage.primary_model = updated.primary_model;
    aiUsage.fallback_model = updated.fallback_model;
    aiUsage.active_model = updated.primary_model;

    store.addAuditLog({
      actor_id: req.authUser!.user_id,
      actor_email: req.authUser!.email,
      actor_name: req.authUser!.username,
      action: 'UPDATE_AI_ROUTING_CONFIG',
      details: `primary=${updated.primary_provider}/${updated.primary_model}, fallback=${updated.fallback_provider}/${updated.fallback_model}, fallback_enabled=${updated.fallback_enabled}`,
      request_id: requestId,
    });

    emitTelemetry(
      'INFO',
      `Live AI config updated: ${updated.primary_provider}/${updated.primary_model} -> ${updated.fallback_provider}/${updated.fallback_model}`,
      requestId,
      { component: 'orchestration' },
    );

    res.json({
      config: updated,
      providers: aiProviderManager.listProviderCapabilities(),
      circuits: aiProviderManager.getCircuitStatuses(),
    });
  });

  router.post('/api/admin/ai-config/reset-circuits', ...adminGuard, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const key = typeof req.body?.key === 'string' && req.body.key.trim() ? req.body.key.trim() : undefined;
    aiProviderManager.resetCircuits(key);
    store.addAuditLog({
      actor_id: req.authUser!.user_id,
      actor_email: req.authUser!.email,
      actor_name: req.authUser!.username,
      action: 'RESET_CIRCUIT_BREAKER',
      details: key ? `Reset circuit ${key}` : 'Reset all AI provider circuits',
      request_id: requestId,
    });
    res.json({ circuits: aiProviderManager.getCircuitStatuses() });
  });

  router.get('/api/admin/usage/dashboard', ...adminGuard, (req: Request, res: Response) => {
    const rawPeriod = typeof req.query.period === 'string' ? req.query.period : 'today';
    const period: UsagePeriod = ['today', 'week', 'month', 'all'].includes(rawPeriod)
      ? (rawPeriod as UsagePeriod)
      : 'today';
    const userId = typeof req.query.user_id === 'string' && req.query.user_id.trim()
      ? req.query.user_id.trim()
      : null;
    const provider = typeof req.query.provider === 'string' && req.query.provider.trim()
      ? req.query.provider.trim()
      : null;

    res.json(usageRepository.getDashboard({ period, userId, provider }));
  });

  router.patch('/api/admin/usage/limits', ...adminGuard, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const body = req.body ?? {};
    const updated = usageRepository.updateQuotas({
      daily_request_limit:
        body.daily_request_limit !== undefined ? Number(body.daily_request_limit) : undefined,
      daily_budget_usd:
        body.daily_budget_usd !== undefined ? Number(body.daily_budget_usd) : undefined,
      monthly_request_limit:
        body.monthly_request_limit !== undefined ? Number(body.monthly_request_limit) : undefined,
      monthly_budget_usd:
        body.monthly_budget_usd !== undefined ? Number(body.monthly_budget_usd) : undefined,
      model_token_limit:
        body.model_token_limit !== undefined ? Number(body.model_token_limit) : undefined,
    });

    aiUsage.daily_ai_request_limit = updated.daily_request_limit;
    aiUsage.daily_ai_budget = updated.daily_budget_usd;
    aiUsage.model_token_limit = updated.model_token_limit;

    store.addAuditLog({
      actor_id: req.authUser!.user_id,
      actor_email: req.authUser!.email,
      actor_name: req.authUser!.username,
      action: 'UPDATE_USAGE_QUOTAS',
      details: `daily_req=${updated.daily_request_limit}, daily_usd=${updated.daily_budget_usd}, monthly_req=${updated.monthly_request_limit}, monthly_usd=${updated.monthly_budget_usd}`,
      request_id: requestId,
    });

    res.json({ quotas: updated, quota_status: usageRepository.getQuotaStatus() });
  });

  router.get('/api/telemetry/stream', ...adminGuard, (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    registerSseClient(res);
    req.on('close', () => {
      unregisterSseClient(res);
    });
  });

  // ---- RBAC: Users & Roles Management ----
  router.get('/api/admin/users', ...adminGuard, (_req: Request, res: Response) => {
    res.json({
      users: store.listUsers(),
      primary_admin_email: PRIMARY_ADMIN_EMAIL,
    });
  });

  router.patch('/api/admin/users/:userId/role', ...adminGuard, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const targetId = String(req.params.userId || '');
    const nextRole = req.body?.role as UserRole;

    if (nextRole !== 'admin' && nextRole !== 'player') {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Допустимі ролі: admin або player.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const target = store.findUserById(targetId);
    if (!target) {
      res.status(404).json({
        error: {
          kind: 'user_not_found',
          message: 'Користувача не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    if (target.email.toLowerCase() === PRIMARY_ADMIN_EMAIL && nextRole !== 'admin') {
      res.status(403).json({
        error: {
          kind: 'protected_admin',
          message: 'Неможливо знизити роль головного адміністратора системи.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    if (target.user_id === req.authUser!.user_id && nextRole !== 'admin') {
      res.status(400).json({
        error: {
          kind: 'self_demotion_blocked',
          message: 'Неможливо зняти роль адміністратора з власного активного акаунту.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const updated = store.updateUserRole(targetId, nextRole);
    store.addAuditLog({
      actor_id: req.authUser!.user_id,
      actor_email: req.authUser!.email,
      actor_name: req.authUser!.username,
      action: 'CHANGE_USER_ROLE',
      target_id: targetId,
      details: `Updated role for ${target.email} from ${target.role} -> ${nextRole}`,
      request_id: requestId,
    });

    emitTelemetry(
      'INFO',
      `Admin ${req.authUser!.email} changed role of ${target.email} to ${nextRole}`,
      requestId,
      { component: 'rbac' },
    );

    res.json({ user: updated ? store.toPublicUser(updated) : null });
  });

  router.get('/api/admin/audit-logs', ...adminGuard, (_req: Request, res: Response) => {
    res.json({ logs: store.listAuditLogs(200) });
  });

  router.get('/api/admin/activity', ...adminGuard, (_req: Request, res: Response) => {
    const allHistory = store.listAllHistory();
    const totalGames = allHistory.length;
    const completedGames = allHistory.filter((g) => g.status !== 'active').length;
    const totalMoves = allHistory.reduce((sum, g) => sum + g.moves_count, 0);
    const byLevel: Record<string, number> = {
      beginner: 0,
      intermediate: 0,
      advanced: 0,
      expert: 0,
    };
    for (const g of allHistory) {
      byLevel[g.level] = (byLevel[g.level] ?? 0) + 1;
    }
    res.json({
      total_users: store.listUsers().length,
      total_games: totalGames,
      completed_games: completedGames,
      active_games: totalGames - completedGames,
      total_moves: totalMoves,
      by_level: byLevel,
      recent_games: allHistory.slice(0, 20),
    });
  });

  return router;
}
