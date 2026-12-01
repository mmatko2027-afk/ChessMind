import { AI_CONFIG } from '../config/settings.ts';
import type { AiTaskType, ProviderRequest, ProviderResult } from '../types.ts';
import { type AIProvider, buildCoachPrompt } from './base.ts';
import {
  ProviderAuthenticationError,
  ProviderInvalidResponseError,
  ProviderRateLimitError,
  ProviderTimeoutError,
  ProviderUnavailableError,
} from './errors.ts';

export class AnthropicProvider implements AIProvider {
  public readonly name = 'anthropic';
  public readonly supportedTasks: readonly AiTaskType[] = ['text', 'analysis'];
  private readonly defaultModel: string;

  constructor(modelOverride?: string) {
    this.defaultModel = (modelOverride || AI_CONFIG.anthropicModel || 'claude-3-5-haiku-latest').trim();
  }

  public isConfigured(): boolean {
    const key = (process.env.ANTHROPIC_API_KEY || AI_CONFIG.anthropicApiKey || '').trim();
    return Boolean(key);
  }

  public getDefaultModel(): string {
    return (process.env.ANTHROPIC_MODEL || '').trim() || this.defaultModel;
  }

  public async explain(request: ProviderRequest, modelOverride?: string): Promise<ProviderResult> {
    const apiKey = (process.env.ANTHROPIC_API_KEY || AI_CONFIG.anthropicApiKey || '').trim();
    if (!apiKey) {
      throw new ProviderUnavailableError('ANTHROPIC_API_KEY не налаштований на сервері.');
    }

    const targetModel = (modelOverride || this.getDefaultModel()).trim();
    const prompt = buildCoachPrompt(request);

    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: targetModel,
          max_tokens: 600,
          system:
            'Ти ChessMind — професійний українськомовний шаховий тренер. Поверни лише валідний JSON-обʼєкт без markdown-обгорток.',
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(AI_CONFIG.timeoutMs),
      });

      if (res.status === 401 || res.status === 403) {
        throw new ProviderAuthenticationError('Anthropic authentication failed.');
      }
      if (res.status === 429 || res.status === 529) {
        throw new ProviderRateLimitError('Перевищено ліміт запитів Anthropic (429).');
      }
      if (!res.ok) {
        throw new ProviderUnavailableError(`Anthropic HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const rawText = data.content?.find((c) => c.type === 'text')?.text || '{}';
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned) as {
        answer?: string;
        suggestion?: string;
        has_enough_data?: boolean;
        missing_information?: string[];
      };

      if (!parsed.answer || !parsed.suggestion) {
        throw new ProviderInvalidResponseError('Anthropic повернув неповний JSON.');
      }

      const inputTokens = data.usage?.input_tokens ?? 85;
      const outputTokens = data.usage?.output_tokens ?? 85;
      const cost = Number((inputTokens * 0.0000008 + outputTokens * 0.000004).toFixed(6));

      return {
        output: {
          answer: String(parsed.answer),
          suggestion: String(parsed.suggestion),
          has_enough_data: Boolean(parsed.has_enough_data ?? true),
          missing_information: Array.isArray(parsed.missing_information)
            ? parsed.missing_information.map(String)
            : [],
        },
        provider: this.name,
        model: targetModel,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
        cost,
      };
    } catch (err) {
      if (
        err instanceof ProviderAuthenticationError ||
        err instanceof ProviderRateLimitError ||
        err instanceof ProviderInvalidResponseError ||
        err instanceof ProviderUnavailableError
      ) {
        throw err;
      }
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new ProviderTimeoutError(`Anthropic upstream timeout after ${AI_CONFIG.timeoutMs}ms`);
      }
      throw new ProviderUnavailableError(
        `Anthropic тимчасово недоступний: ${err instanceof Error ? err.message : 'error'}`,
      );
    }
  }
}
