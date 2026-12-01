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

export class OpenAIProvider implements AIProvider {
  public readonly name = 'openai';
  public readonly supportedTasks: readonly AiTaskType[] = ['text', 'analysis'];
  private readonly defaultModel: string;
  private readonly baseUrl: string;

  constructor(modelOverride?: string, baseUrlOverride?: string) {
    this.defaultModel = (modelOverride || AI_CONFIG.openaiModel || 'gpt-4o-mini').trim();
    this.baseUrl = (baseUrlOverride || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1')
      .trim()
      .replace(/\/+$/, '');
  }

  public isConfigured(): boolean {
    const key = (process.env.OPENAI_API_KEY || AI_CONFIG.openaiApiKey || '').trim();
    return Boolean(key);
  }

  public getDefaultModel(): string {
    return (process.env.OPENAI_MODEL || '').trim() || this.defaultModel;
  }

  public async explain(request: ProviderRequest, modelOverride?: string): Promise<ProviderResult> {
    const apiKey = (process.env.OPENAI_API_KEY || AI_CONFIG.openaiApiKey || '').trim();
    if (!apiKey) {
      throw new ProviderUnavailableError('OPENAI_API_KEY не налаштований на сервері.');
    }

    const targetModel = (modelOverride || this.getDefaultModel()).trim();
    const prompt = buildCoachPrompt(request);

    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: targetModel,
          response_format: { type: 'json_object' },
          temperature: 0.3,
          messages: [
            {
              role: 'system',
              content:
                'Ти ChessMind — професійний українськомовний шаховий тренер. Завжди відповідай лише валідним JSON.',
            },
            { role: 'user', content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(AI_CONFIG.timeoutMs),
      });

      if (res.status === 401 || res.status === 403) {
        throw new ProviderAuthenticationError('OpenAI authentication failed.');
      }
      if (res.status === 429) {
        throw new ProviderRateLimitError('Перевищено ліміт запитів OpenAI (429).');
      }
      if (!res.ok) {
        throw new ProviderUnavailableError(`OpenAI HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawText = data.choices?.[0]?.message?.content || '{}';
      const parsed = JSON.parse(rawText) as {
        answer?: string;
        suggestion?: string;
        has_enough_data?: boolean;
        missing_information?: string[];
      };

      if (!parsed.answer || !parsed.suggestion) {
        throw new ProviderInvalidResponseError('OpenAI повернув неповний JSON.');
      }

      const inputTokens = data.usage?.prompt_tokens ?? 80;
      const outputTokens = data.usage?.completion_tokens ?? 80;
      const cost = Number((inputTokens * 0.00000015 + outputTokens * 0.0000006).toFixed(6));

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
        throw new ProviderTimeoutError(`OpenAI upstream timeout after ${AI_CONFIG.timeoutMs}ms`);
      }
      throw new ProviderUnavailableError(
        `OpenAI тимчасово недоступний: ${err instanceof Error ? err.message : 'error'}`,
      );
    }
  }
}
