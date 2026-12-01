import type { AIProvider } from '../providers/base.ts';
import { ProviderBudgetExceededError, ProviderError } from '../providers/errors.ts';
import { aiProviderManager } from '../providers/manager.ts';
import { MockAIProvider } from '../providers/mock.ts';
import { usageRepository } from '../storage/usageRepository.ts';
import {
  aiUsage,
  emitTelemetry,
  PRIMARY_TEXT_MODEL,
  recordModelUsage,
} from '../telemetry/telemetryService.ts';
import type { AiTaskType, ProviderRequest, ProviderResult } from '../types.ts';

export class AIGateway {
  private readonly customPrimaryProvider: AIProvider | null;
  private readonly customFallbackProvider: AIProvider | null;

  constructor(primaryProvider?: AIProvider, fallbackProvider?: AIProvider) {
    this.customPrimaryProvider = primaryProvider ?? null;
    this.customFallbackProvider = fallbackProvider ?? null;
  }

  public async explain(request: ProviderRequest, taskType: AiTaskType = 'text'): Promise<ProviderResult> {
    const start = Date.now();
    emitTelemetry('INFO', 'AI gateway started', request.request_id, {
      component: 'orchestration',
    });

    const quotas = usageRepository.getQuotas();
    const quotaStatus = usageRepository.getQuotaStatus();

    if (
      quotaStatus.daily_requests_used >= quotas.daily_request_limit ||
      aiUsage.request_count >= aiUsage.daily_ai_request_limit
    ) {
      aiUsage.error_count += 1;
      usageRepository.recordEvent({
        user_id: request.user_id,
        provider: 'gateway',
        model: aiUsage.active_model,
        task_type: taskType,
        input_tokens: 0,
        output_tokens: 0,
        cost: 0,
        latency_ms: Date.now() - start,
        success: false,
        error_kind: 'daily_request_limit_exceeded',
        retry_count: 0,
        request_id: request.request_id,
      });
      throw new ProviderBudgetExceededError('Перевищено денний ліміт AI-запитів.');
    }

    if (
      quotaStatus.monthly_requests_used >= quotas.monthly_request_limit ||
      quotaStatus.monthly_cost_used >= quotas.monthly_budget_usd
    ) {
      aiUsage.error_count += 1;
      usageRepository.recordEvent({
        user_id: request.user_id,
        provider: 'gateway',
        model: aiUsage.active_model,
        task_type: taskType,
        input_tokens: 0,
        output_tokens: 0,
        cost: 0,
        latency_ms: Date.now() - start,
        success: false,
        error_kind: 'monthly_quota_exceeded',
        retry_count: 0,
        request_id: request.request_id,
      });
      throw new ProviderBudgetExceededError('Вичерпано місячний ліміт або бюджет AI.');
    }

    if (
      quotaStatus.daily_cost_used >= quotas.daily_budget_usd ||
      aiUsage.total_cost >= aiUsage.daily_ai_budget
    ) {
      aiUsage.error_count += 1;
      usageRepository.recordEvent({
        user_id: request.user_id,
        provider: 'gateway',
        model: aiUsage.active_model,
        task_type: taskType,
        input_tokens: 0,
        output_tokens: 0,
        cost: 0,
        latency_ms: Date.now() - start,
        success: false,
        error_kind: 'daily_budget_exceeded',
        retry_count: 0,
        request_id: request.request_id,
      });
      throw new ProviderBudgetExceededError('Вичерпано денний бюджет AI.');
    }

    aiUsage.request_count += 1;

    // Explicit failure simulation propagates cleanly if requested
    if (request.simulate_error && request.simulate_error !== 'none') {
      aiUsage.error_count += 1;
      const fallback = this.customFallbackProvider ?? new MockAIProvider();
      try {
        return await fallback.explain(request);
      } catch (simErr) {
        usageRepository.recordEvent({
          user_id: request.user_id,
          provider: fallback.name,
          model: aiUsage.active_model,
          task_type: taskType,
          input_tokens: 0,
          output_tokens: 0,
          cost: 0,
          latency_ms: Date.now() - start,
          success: false,
          error_kind: simErr instanceof ProviderError ? simErr.kind : request.simulate_error,
          retry_count: 0,
          request_id: request.request_id,
        });
        throw simErr;
      }
    }

    const routingCfg = aiProviderManager.getConfig();
    const activePrimaryModel = routingCfg.primary_model || PRIMARY_TEXT_MODEL;
    const primaryStats = aiUsage.by_model[activePrimaryModel];
    const primaryTokensUsed =
      (primaryStats ? primaryStats.input_tokens + primaryStats.output_tokens : 0) ||
      usageRepository.getModelTokensToday(activePrimaryModel);

    const effectiveModelLimit = quotas.model_token_limit || aiUsage.model_token_limit;
    const autoFallback = request.auto_fallback !== false;
    const skipPrimaryDueToTokenLimit = autoFallback && primaryTokensUsed >= effectiveModelLimit;

    if (skipPrimaryDueToTokenLimit) {
      aiUsage.active_model = routingCfg.fallback_model;
      aiUsage.fallback_triggered_count += 1;
      emitTelemetry(
        'WARNING',
        `Ліміт токенів основної моделі (${effectiveModelLimit}) вичерпано — переключено на ${routingCfg.fallback_model}.`,
        request.request_id,
        { component: 'orchestration' },
      );
    }

    let result: ProviderResult;
    try {
      if (this.customPrimaryProvider) {
        try {
          result = await this.customPrimaryProvider.explain(request);
        } catch (err) {
          if (autoFallback && this.customFallbackProvider) {
            result = await this.customFallbackProvider.explain(request);
            result.fallback_used = true;
            result.switched_from_model = activePrimaryModel;
            result.retry_count = (result.retry_count ?? 0) + 1;
          } else {
            throw err;
          }
        }
      } else {
        result = await aiProviderManager.executeWithFailover(request, taskType, {
          skipPrimaryDueToTokenLimit,
        });
      }
    } catch (err) {
      aiUsage.error_count += 1;
      usageRepository.recordEvent({
        user_id: request.user_id,
        provider: routingCfg.primary_provider,
        model: activePrimaryModel,
        task_type: taskType,
        input_tokens: 0,
        output_tokens: 0,
        cost: 0,
        latency_ms: Date.now() - start,
        success: false,
        error_kind: err instanceof ProviderError ? err.kind : 'provider_unavailable',
        retry_count: routingCfg.max_retries,
        request_id: request.request_id,
      });
      throw err;
    }

    if (result.fallback_used) {
      aiUsage.active_model = result.model;
      aiUsage.fallback_triggered_count += 1;
    }

    aiUsage.input_tokens += result.input_tokens;
    aiUsage.output_tokens += result.output_tokens;
    aiUsage.total_cost += result.cost;
    recordModelUsage(result.model, result.input_tokens, result.output_tokens, result.cost);

    const latencyMs = Date.now() - start;
    usageRepository.recordEvent({
      user_id: request.user_id,
      provider: result.provider,
      model: result.model,
      task_type: taskType,
      input_tokens: result.input_tokens,
      output_tokens: result.output_tokens,
      cost: result.cost,
      latency_ms: latencyMs,
      success: true,
      retry_count: result.retry_count ?? 0,
      switched_from_model: result.switched_from_model ?? null,
      fallback_used: Boolean(result.fallback_used),
      request_id: request.request_id,
    });

    emitTelemetry(
      'INFO',
      `AI gateway completed (provider=${result.provider}, model=${result.model}, tokens=${result.total_tokens})`,
      request.request_id,
      { component: 'orchestration' },
    );

    return result;
  }
}
