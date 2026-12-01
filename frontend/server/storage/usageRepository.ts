import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AI_CONFIG, ROOT_DIR } from '../config/settings.ts';
import type {
  AiTaskType,
  AiUsageDashboardResponse,
  AiUsageEvent,
  UsagePeriod,
  UsageQuotaConfig,
} from '../types.ts';
import { store } from './store.ts';

interface PersistedUsageData {
  quotas: UsageQuotaConfig;
  events: AiUsageEvent[];
}

const DEFAULT_USAGE_PATH = path.join(ROOT_DIR, 'data', 'chessmind_usage.json');

function defaultQuotas(): UsageQuotaConfig {
  return {
    daily_request_limit: AI_CONFIG.dailyRequestLimit,
    daily_budget_usd: AI_CONFIG.dailyMaxCostUsd,
    monthly_request_limit: AI_CONFIG.dailyRequestLimit * 25,
    monthly_budget_usd: Number((AI_CONFIG.dailyMaxCostUsd * 20).toFixed(2)),
    model_token_limit: AI_CONFIG.modelTokenLimit,
  };
}

class UsageRepository {
  private filePath: string = DEFAULT_USAGE_PATH;
  private data: PersistedUsageData = {
    quotas: defaultQuotas(),
    events: [],
  };

  constructor(customPath?: string) {
    if (customPath) this.filePath = customPath;
    this.loadFromDisk();
  }

  public configurePathForTest(customPath: string) {
    this.filePath = customPath;
    this.data = {
      quotas: defaultQuotas(),
      events: [],
    };
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedUsageData>;
        this.data = {
          quotas: { ...defaultQuotas(), ...(raw.quotas ?? {}) },
          events: Array.isArray(raw.events) ? raw.events : [],
        };
      }
    } catch {
      this.data = { quotas: defaultQuotas(), events: [] };
    }
  }

  private saveToDisk() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {
      // Ignore write failures in read-only environments
    }
  }

  public getQuotas(): UsageQuotaConfig {
    return { ...this.data.quotas };
  }

  public updateQuotas(patch: Partial<UsageQuotaConfig>): UsageQuotaConfig {
    const next = { ...this.data.quotas };
    if (typeof patch.daily_request_limit === 'number' && patch.daily_request_limit >= 1) {
      next.daily_request_limit = Math.round(patch.daily_request_limit);
    }
    if (typeof patch.daily_budget_usd === 'number' && patch.daily_budget_usd >= 0.01) {
      next.daily_budget_usd = Number(patch.daily_budget_usd.toFixed(4));
    }
    if (typeof patch.monthly_request_limit === 'number' && patch.monthly_request_limit >= 1) {
      next.monthly_request_limit = Math.round(patch.monthly_request_limit);
    }
    if (typeof patch.monthly_budget_usd === 'number' && patch.monthly_budget_usd >= 0.01) {
      next.monthly_budget_usd = Number(patch.monthly_budget_usd.toFixed(4));
    }
    if (typeof patch.model_token_limit === 'number' && patch.model_token_limit >= 100) {
      next.model_token_limit = Math.round(patch.model_token_limit);
    }
    this.data.quotas = next;
    this.saveToDisk();
    return { ...next };
  }

  public recordEvent(input: {
    timestamp?: string;
    user_id?: string;
    provider: string;
    model: string;
    task_type: AiTaskType;
    input_tokens: number;
    output_tokens: number;
    cost: number;
    latency_ms: number;
    success: boolean;
    error_kind?: string | null;
    retry_count?: number;
    switched_from_model?: string | null;
    fallback_used?: boolean;
    request_id: string;
  }): AiUsageEvent {
    const userId = input.user_id || 'system';
    const user = userId !== 'system' ? store.findUserById(userId) : null;
    const event: AiUsageEvent = {
      id: `usg-${crypto.randomUUID().slice(0, 12)}`,
      timestamp: input.timestamp || new Date().toISOString(),
      user_id: userId,
      user_email: user?.email,
      username: user?.username,
      provider: input.provider,
      model: input.model,
      task_type: input.task_type,
      input_tokens: Math.max(0, Math.round(input.input_tokens)),
      output_tokens: Math.max(0, Math.round(input.output_tokens)),
      total_tokens: Math.max(0, Math.round(input.input_tokens + input.output_tokens)),
      cost: Number(Math.max(0, input.cost).toFixed(6)),
      latency_ms: Math.max(0, Math.round(input.latency_ms)),
      success: input.success,
      error_kind: input.error_kind ?? null,
      retry_count: Math.max(0, Math.round(input.retry_count ?? 0)),
      switched_from_model: input.switched_from_model ?? null,
      fallback_used: Boolean(input.fallback_used),
      request_id: input.request_id,
    };

    this.data.events.unshift(event);
    if (this.data.events.length > 5000) {
      this.data.events.length = 5000;
    }
    this.saveToDisk();
    return event;
  }

  private getCutoffDate(period: UsagePeriod, now = new Date()): Date | null {
    if (period === 'all') return null;
    if (period === 'today') {
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
    }
    if (period === 'week') {
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }
    // 'month' -> start of current UTC month
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  }

  public getQuotaStatus(now = new Date()) {
    const todayPrefix = now.toISOString().slice(0, 10);
    const monthPrefix = now.toISOString().slice(0, 7);

    let dailyRequests = 0;
    let dailyCost = 0;
    let monthlyRequests = 0;
    let monthlyCost = 0;

    for (const ev of this.data.events) {
      if (ev.timestamp.startsWith(monthPrefix)) {
        monthlyRequests += 1;
        monthlyCost += ev.cost;
        if (ev.timestamp.startsWith(todayPrefix)) {
          dailyRequests += 1;
          dailyCost += ev.cost;
        }
      }
    }

    const q = this.data.quotas;
    return {
      daily_requests_used: dailyRequests,
      daily_requests_remaining: Math.max(0, q.daily_request_limit - dailyRequests),
      daily_cost_used: Number(dailyCost.toFixed(6)),
      daily_budget_remaining: Number(Math.max(0, q.daily_budget_usd - dailyCost).toFixed(6)),
      monthly_requests_used: monthlyRequests,
      monthly_requests_remaining: Math.max(0, q.monthly_request_limit - monthlyRequests),
      monthly_cost_used: Number(monthlyCost.toFixed(6)),
      monthly_budget_remaining: Number(Math.max(0, q.monthly_budget_usd - monthlyCost).toFixed(6)),
    };
  }

  public getModelTokensToday(modelName: string, now = new Date()): number {
    const todayPrefix = now.toISOString().slice(0, 10);
    let total = 0;
    for (const ev of this.data.events) {
      if (ev.model === modelName && ev.timestamp.startsWith(todayPrefix)) {
        total += ev.total_tokens;
      }
    }
    return total;
  }

  public getDashboard(params: {
    period?: UsagePeriod;
    userId?: string | null;
    provider?: string | null;
    now?: Date;
  } = {}): AiUsageDashboardResponse {
    const period: UsagePeriod = params.period ?? 'today';
    const userIdFilter = params.userId?.trim() || null;
    const providerFilter = params.provider?.trim().toLowerCase() || null;
    const now = params.now ?? new Date();
    const cutoff = this.getCutoffDate(period, now);

    const availableProviders = Array.from(
      new Set(this.data.events.map((e) => e.provider)),
    ).sort();

    const filtered = this.data.events.filter((ev) => {
      if (cutoff && new Date(ev.timestamp).getTime() < cutoff.getTime()) return false;
      if (userIdFilter && ev.user_id !== userIdFilter) return false;
      if (providerFilter && ev.provider.toLowerCase() !== providerFilter) return false;
      return true;
    });

    let inputTokens = 0;
    let outputTokens = 0;
    let totalCost = 0;
    let errorCount = 0;
    let successCount = 0;
    let totalLatency = 0;
    let retryCount = 0;
    let switchCount = 0;

    const modelMap = new Map<
      string,
      {
        model: string;
        provider: string;
        requests: number;
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
        cost: number;
        errors: number;
        retries: number;
        switches_to_model: number;
        total_latency: number;
      }
    >();

    const providerMap = new Map<
      string,
      {
        provider: string;
        requests: number;
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
        cost: number;
        errors: number;
        total_latency: number;
      }
    >();

    const userMap = new Map<
      string,
      {
        user_id: string;
        username: string;
        email: string;
        requests: number;
        total_tokens: number;
        cost: number;
        errors: number;
      }
    >();

    for (const ev of filtered) {
      inputTokens += ev.input_tokens;
      outputTokens += ev.output_tokens;
      totalCost += ev.cost;
      totalLatency += ev.latency_ms;
      retryCount += ev.retry_count;
      if (ev.switched_from_model || ev.fallback_used) switchCount += 1;
      if (ev.success) successCount += 1;
      else errorCount += 1;

      const mEntry = modelMap.get(ev.model) ?? {
        model: ev.model,
        provider: ev.provider,
        requests: 0,
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        cost: 0,
        errors: 0,
        retries: 0,
        switches_to_model: 0,
        total_latency: 0,
      };
      mEntry.requests += 1;
      mEntry.input_tokens += ev.input_tokens;
      mEntry.output_tokens += ev.output_tokens;
      mEntry.total_tokens += ev.total_tokens;
      mEntry.cost += ev.cost;
      mEntry.retries += ev.retry_count;
      mEntry.total_latency += ev.latency_ms;
      if (!ev.success) mEntry.errors += 1;
      if (ev.switched_from_model || ev.fallback_used) mEntry.switches_to_model += 1;
      modelMap.set(ev.model, mEntry);

      const pEntry = providerMap.get(ev.provider) ?? {
        provider: ev.provider,
        requests: 0,
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        cost: 0,
        errors: 0,
        total_latency: 0,
      };
      pEntry.requests += 1;
      pEntry.input_tokens += ev.input_tokens;
      pEntry.output_tokens += ev.output_tokens;
      pEntry.total_tokens += ev.total_tokens;
      pEntry.cost += ev.cost;
      pEntry.total_latency += ev.latency_ms;
      if (!ev.success) pEntry.errors += 1;
      providerMap.set(ev.provider, pEntry);

      const uRecord = ev.user_id !== 'system' ? store.findUserById(ev.user_id) : null;
      const uEntry = userMap.get(ev.user_id) ?? {
        user_id: ev.user_id,
        username: ev.username || uRecord?.username || (ev.user_id === 'system' ? 'Система' : ev.user_id),
        email: ev.user_email || uRecord?.email || '—',
        requests: 0,
        total_tokens: 0,
        cost: 0,
        errors: 0,
      };
      uEntry.requests += 1;
      uEntry.total_tokens += ev.total_tokens;
      uEntry.cost += ev.cost;
      if (!ev.success) uEntry.errors += 1;
      userMap.set(ev.user_id, uEntry);
    }

    return {
      period,
      filters: {
        user_id: userIdFilter,
        provider: providerFilter,
      },
      quotas: this.getQuotas(),
      quota_status: this.getQuotaStatus(now),
      summary: {
        requests: filtered.length,
        successful_requests: successCount,
        error_count: errorCount,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
        total_cost: Number(totalCost.toFixed(6)),
        avg_latency_ms: filtered.length > 0 ? Math.round(totalLatency / filtered.length) : 0,
        retry_count: retryCount,
        switch_count: switchCount,
      },
      by_model: Array.from(modelMap.values())
        .map((m) => ({
          model: m.model,
          provider: m.provider,
          requests: m.requests,
          input_tokens: m.input_tokens,
          output_tokens: m.output_tokens,
          total_tokens: m.total_tokens,
          cost: Number(m.cost.toFixed(6)),
          errors: m.errors,
          retries: m.retries,
          switches_to_model: m.switches_to_model,
          avg_latency_ms: m.requests > 0 ? Math.round(m.total_latency / m.requests) : 0,
        }))
        .sort((a, b) => b.requests - a.requests),
      by_provider: Array.from(providerMap.values())
        .map((p) => ({
          provider: p.provider,
          requests: p.requests,
          input_tokens: p.input_tokens,
          output_tokens: p.output_tokens,
          total_tokens: p.total_tokens,
          cost: Number(p.cost.toFixed(6)),
          errors: p.errors,
          avg_latency_ms: p.requests > 0 ? Math.round(p.total_latency / p.requests) : 0,
        }))
        .sort((a, b) => b.requests - a.requests),
      by_user: Array.from(userMap.values())
        .map((u) => ({
          ...u,
          cost: Number(u.cost.toFixed(6)),
        }))
        .sort((a, b) => b.requests - a.requests),
      available_providers: availableProviders,
      recent_events: filtered.slice(0, 50),
    };
  }
}

export const usageRepository = new UsageRepository();
