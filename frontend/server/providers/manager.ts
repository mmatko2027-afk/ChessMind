import fs from 'node:fs';
import path from 'node:path';
import { AI_CONFIG, ROOT_DIR } from '../config/settings.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type { AiTaskType, ProviderRequest, ProviderResult } from '../types.ts';
import { AnthropicProvider } from './anthropic.ts';
import { type AIProvider, isProviderCompatibleWithTask } from './base.ts';
import { CircuitBreaker, type CircuitRecord } from './circuitBreaker.ts';
import {
  ProviderError,
  ProviderRateLimitError,
  ProviderTimeoutError,
  ProviderUnavailableError,
} from './errors.ts';
import { GeminiNativeProvider } from './gemini.ts';
import { MockAIProvider } from './mock.ts';
import { OpenAIProvider } from './openai.ts';

export interface ModelTarget {
  provider: string;
  model: string;
}

export interface AiRoutingConfig {
  primary_provider: string;
  primary_model: string;
  fallback_provider: string;
  fallback_model: string;
  secondary_fallbacks: ModelTarget[];
  fallback_enabled: boolean;
  allow_local_fallback: boolean;
  max_retries: number;
  timeout_ms: number;
  circuit_breaker_threshold: number;
  circuit_breaker_cooldown_ms: number;
}

const DEFAULT_AI_CONFIG_PATH = path.join(ROOT_DIR, 'data', 'chessmind_ai_config.json');

function defaultRoutingConfig(): AiRoutingConfig {
  const order = AI_CONFIG.fallbackOrder.length ? AI_CONFIG.fallbackOrder : ['gemini', 'openai', 'anthropic'];
  const primaryProvider = AI_CONFIG.primaryProvider || order[0] || 'gemini';
  const primaryModel =
    primaryProvider === 'openai'
      ? AI_CONFIG.openaiModel || 'gpt-4o-mini'
      : primaryProvider === 'anthropic'
        ? AI_CONFIG.anthropicModel || 'claude-3-5-haiku-latest'
        : AI_CONFIG.geminiModel;

  const secondary: ModelTarget[] = [];
  if (primaryProvider === 'gemini') {
    secondary.push({
      provider: 'openai',
      model: AI_CONFIG.openaiModel || 'gpt-4o-mini',
    });
    secondary.push({
      provider: 'anthropic',
      model: AI_CONFIG.anthropicModel || 'claude-3-5-haiku-latest',
    });
  } else if (primaryProvider === 'openai') {
    secondary.push({
      provider: 'anthropic',
      model: AI_CONFIG.anthropicModel || 'claude-3-5-haiku-latest',
    });
    secondary.push({ provider: 'gemini', model: AI_CONFIG.geminiModel });
  } else {
    secondary.push({ provider: 'gemini', model: AI_CONFIG.geminiModel });
    secondary.push({
      provider: 'openai',
      model: AI_CONFIG.openaiModel || 'gpt-4o-mini',
    });
  }

  return {
    primary_provider: primaryProvider,
    primary_model: primaryModel,
    fallback_provider: 'gemini',
    fallback_model: AI_CONFIG.geminiFallbackModel,
    secondary_fallbacks: secondary,
    fallback_enabled: AI_CONFIG.fallbackEnabled,
    allow_local_fallback: true,
    max_retries: Math.max(0, Math.min(4, AI_CONFIG.maxRetries)),
    timeout_ms: Math.max(1000, AI_CONFIG.timeoutMs),
    circuit_breaker_threshold: Number(process.env.AI_CIRCUIT_BREAKER_THRESHOLD) || 3,
    circuit_breaker_cooldown_ms: Number(process.env.AI_CIRCUIT_BREAKER_COOLDOWN_MS) || 30_000,
  };
}

export class AIProviderManager {
  private configPath: string = DEFAULT_AI_CONFIG_PATH;
  private config: AiRoutingConfig = defaultRoutingConfig();
  private readonly providers = new Map<string, AIProvider>();
  private readonly circuitBreaker = new CircuitBreaker(
    this.config.circuit_breaker_threshold,
    this.config.circuit_breaker_cooldown_ms,
  );

  constructor(customPath?: string) {
    if (customPath) this.configPath = customPath;
    this.registerDefaults();
    this.loadConfigFromDisk();
  }

  private registerDefaults() {
    this.registerProvider(new GeminiNativeProvider());
    this.registerProvider(new OpenAIProvider());
    this.registerProvider(new AnthropicProvider());
    this.registerProvider(new MockAIProvider());
  }

  public configurePathForTest(customPath: string) {
    this.configPath = customPath;
    this.config = defaultRoutingConfig();
    this.circuitBreaker.reset();
    this.circuitBreaker.configure(
      this.config.circuit_breaker_threshold,
      this.config.circuit_breaker_cooldown_ms,
    );
    this.loadConfigFromDisk();
  }

  private loadConfigFromDisk() {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<AiRoutingConfig>;
        this.config = { ...defaultRoutingConfig(), ...parsed };
        this.circuitBreaker.configure(
          this.config.circuit_breaker_threshold,
          this.config.circuit_breaker_cooldown_ms,
        );
      }
    } catch {
      this.config = defaultRoutingConfig();
    }
  }

  private saveConfigToDisk() {
    try {
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch {
      // Ignore write failures
    }
  }

  public registerProvider(provider: AIProvider) {
    this.providers.set(provider.name.toLowerCase(), provider);
  }

  public getProvider(name: string): AIProvider | undefined {
    return this.providers.get(name.toLowerCase());
  }

  public getConfig(): AiRoutingConfig {
    return {
      ...this.config,
      secondary_fallbacks: this.config.secondary_fallbacks.map((s) => ({ ...s })),
    };
  }

  public updateConfig(patch: Partial<AiRoutingConfig>): AiRoutingConfig {
    const next = { ...this.config };
    if (typeof patch.primary_provider === 'string' && patch.primary_provider.trim()) {
      next.primary_provider = patch.primary_provider.trim().toLowerCase();
    }
    if (typeof patch.primary_model === 'string' && patch.primary_model.trim()) {
      next.primary_model = patch.primary_model.trim();
    }
    if (typeof patch.fallback_provider === 'string' && patch.fallback_provider.trim()) {
      next.fallback_provider = patch.fallback_provider.trim().toLowerCase();
    }
    if (typeof patch.fallback_model === 'string' && patch.fallback_model.trim()) {
      next.fallback_model = patch.fallback_model.trim();
    }
    if (Array.isArray(patch.secondary_fallbacks)) {
      next.secondary_fallbacks = patch.secondary_fallbacks
        .filter((s) => s && typeof s.provider === 'string' && typeof s.model === 'string')
        .map((s) => ({ provider: s.provider.trim().toLowerCase(), model: s.model.trim() }))
        .filter((s) => s.provider && s.model);
    }
    if (typeof patch.fallback_enabled === 'boolean') {
      next.fallback_enabled = patch.fallback_enabled;
    }
    if (typeof patch.allow_local_fallback === 'boolean') {
      next.allow_local_fallback = patch.allow_local_fallback;
    }
    if (typeof patch.max_retries === 'number' && patch.max_retries >= 0 && patch.max_retries <= 5) {
      next.max_retries = Math.round(patch.max_retries);
    }
    if (typeof patch.timeout_ms === 'number' && patch.timeout_ms >= 1000 && patch.timeout_ms <= 60000) {
      next.timeout_ms = Math.round(patch.timeout_ms);
    }
    if (
      typeof patch.circuit_breaker_threshold === 'number' &&
      patch.circuit_breaker_threshold >= 1
    ) {
      next.circuit_breaker_threshold = Math.round(patch.circuit_breaker_threshold);
    }
    if (
      typeof patch.circuit_breaker_cooldown_ms === 'number' &&
      patch.circuit_breaker_cooldown_ms >= 1000
    ) {
      next.circuit_breaker_cooldown_ms = Math.round(patch.circuit_breaker_cooldown_ms);
    }

    this.config = next;
    this.circuitBreaker.configure(
      this.config.circuit_breaker_threshold,
      this.config.circuit_breaker_cooldown_ms,
    );
    this.saveConfigToDisk();
    return this.getConfig();
  }

  public getCircuitStatuses(): CircuitRecord[] {
    return this.circuitBreaker.getStatuses();
  }

  public resetCircuits(key?: string) {
    this.circuitBreaker.reset(key);
  }

  public listProviderCapabilities() {
    return Array.from(this.providers.values()).map((p) => ({
      name: p.name,
      configured: p.isConfigured ? p.isConfigured() : true,
      default_model: p.getDefaultModel ? p.getDefaultModel() : p.name,
      supported_tasks: [...(p.supportedTasks ?? ['text', 'analysis'])],
    }));
  }

  public buildCandidateChain(
    taskType: AiTaskType,
    allowFallback = true,
    skipPrimaryDueToTokenLimit = false,
  ): ModelTarget[] {
    const rawTargets: ModelTarget[] = [];
    if (!skipPrimaryDueToTokenLimit) {
      rawTargets.push({
        provider: this.config.primary_provider,
        model: this.config.primary_model,
      });
    }

    if (allowFallback && this.config.fallback_enabled) {
      rawTargets.push({
        provider: this.config.fallback_provider,
        model: this.config.fallback_model,
      });
      for (const sec of this.config.secondary_fallbacks) {
        rawTargets.push(sec);
      }
      if (this.config.allow_local_fallback) {
        rawTargets.push({ provider: 'mock', model: 'chessmind-mock' });
      }
    }

    const seen = new Set<string>();
    const compatible: ModelTarget[] = [];
    for (const target of rawTargets) {
      const key = `${target.provider}:${target.model}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const provider = this.providers.get(target.provider.toLowerCase());
      if (!provider) continue;
      if (!isProviderCompatibleWithTask(provider, taskType)) continue;
      if (provider.isConfigured && !provider.isConfigured()) continue;
      if (!this.circuitBreaker.canExecute(key)) continue;

      compatible.push(target);
    }

    // Ensure emergency local fallback if all external providers are unconfigured or open-circuited
    if (compatible.length === 0 && allowFallback && this.config.allow_local_fallback) {
      const mock = this.providers.get('mock');
      if (mock && isProviderCompatibleWithTask(mock, taskType)) {
        compatible.push({ provider: 'mock', model: 'chessmind-mock' });
      }
    }

    return compatible;
  }

  public async executeWithFailover(
    request: ProviderRequest,
    taskType: AiTaskType = 'text',
    options: { skipPrimaryDueToTokenLimit?: boolean } = {},
  ): Promise<ProviderResult> {
    const allowFallback = request.auto_fallback !== false;
    const candidates = this.buildCandidateChain(
      taskType,
      allowFallback,
      Boolean(options.skipPrimaryDueToTokenLimit),
    );

    if (candidates.length === 0) {
      throw new ProviderUnavailableError(
        `Немає доступних провайдерів ШІ для задачі "${taskType}".`,
      );
    }

    let retryCount = 0;
    let lastError: Error | null = null;
    const primaryTargetKey = `${this.config.primary_provider}:${this.config.primary_model}`;
    const firstCandidateModel = candidates[0].model;

    for (let idx = 0; idx < candidates.length; idx++) {
      const target = candidates[idx];
      const provider = this.providers.get(target.provider.toLowerCase())!;
      const circuitKey = `${target.provider}:${target.model}`;

      const maxAttemptsForTarget = target.provider === 'mock' ? 1 : 1 + this.config.max_retries;
      for (let attempt = 1; attempt <= maxAttemptsForTarget; attempt++) {
        try {
          const res = await provider.explain(request, target.model);
          this.circuitBreaker.recordSuccess(circuitKey);

          const switchedFromPrimary =
            options.skipPrimaryDueToTokenLimit
              ? this.config.primary_model
              : idx > 0
                ? firstCandidateModel
                : null;

          return {
            ...res,
            retry_count: retryCount,
            fallback_used: Boolean(switchedFromPrimary || res.fallback_used || circuitKey !== primaryTargetKey && idx > 0),
            switched_from_model: switchedFromPrimary,
            fallback_reason:
              res.fallback_reason ||
              (switchedFromPrimary
                ? `Переключено на ${target.provider}/${res.model} (з ${switchedFromPrimary}).`
                : null),
          };
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          const isRetryable =
            err instanceof ProviderRateLimitError ||
            err instanceof ProviderTimeoutError ||
            err instanceof ProviderUnavailableError ||
            (err instanceof ProviderError && err.retryable);

          this.circuitBreaker.recordFailure(circuitKey, lastError.message);

          if (isRetryable && attempt < maxAttemptsForTarget && !(err instanceof ProviderRateLimitError)) {
            retryCount += 1;
            emitTelemetry(
              'WARNING',
              `Retrying ${circuitKey} (attempt ${attempt + 1}/${maxAttemptsForTarget}): ${lastError.message}`,
              request.request_id,
              { component: 'orchestration' },
            );
            continue;
          }

          if (idx < candidates.length - 1) {
            retryCount += 1;
            emitTelemetry(
              'WARNING',
              `Failover from ${circuitKey} to next model: ${lastError.message}`,
              request.request_id,
              { component: 'orchestration' },
            );
          }
          break;
        }
      }
    }

    throw lastError ?? new ProviderUnavailableError('Усі провайдери ШІ недоступні.');
  }
}

export const aiProviderManager = new AIProviderManager();
