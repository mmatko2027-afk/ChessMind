import { GoogleGenAI, Type } from '@google/genai';
import { AI_CONFIG, getGeminiApiKey } from '../config/settings.ts';
import type { AiTaskType, ProviderRequest, ProviderResult } from '../types.ts';
import type { AIProvider } from './base.ts';
import {
  ProviderAuthenticationError,
  ProviderInvalidResponseError,
  ProviderRateLimitError,
  ProviderTimeoutError,
  ProviderUnavailableError,
} from './errors.ts';

export class GeminiNativeProvider implements AIProvider {
  public readonly name = 'gemini';
  public readonly supportedTasks: readonly AiTaskType[] = ['text', 'voice', 'stt', 'tts', 'analysis'];
  private readonly model: string;

  constructor(modelOverride?: string) {
    this.model = modelOverride || AI_CONFIG.geminiModel;
  }

  public isConfigured(): boolean {
    return Boolean(getGeminiApiKey());
  }

  public getDefaultModel(): string {
    return (process.env.GEMINI_MODEL || '').trim() || this.model;
  }

  private getClient(): GoogleGenAI | null {
    const key = getGeminiApiKey();
    if (!key) return null;
    return new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  public async explain(request: ProviderRequest, modelOverride?: string): Promise<ProviderResult> {
    const client = this.getClient();
    if (!client) {
      throw new ProviderUnavailableError('GEMINI_API_KEY не налаштований на сервері.');
    }

    const targetModel = modelOverride || this.model;
    const levelTone =
      request.level === 'beginner'
        ? 'Гравець — початківець: пояснюй просто, як ходять і бʼють фігури, без складних термінів.'
        : request.level === 'advanced'
          ? 'Гравець — високий рівень: відповідай лаконічно і точно, на рівні майстра.'
          : 'Гравець — середній рівень: пояснюй тактичні ідеї та план гри.';

    const prompt = [
      'Ти ChessMind — уважний українськомовний шаховий тренер.',
      levelTone,
      `Поточний FEN: ${request.fen}`,
      request.player_color
        ? `Колір гравця: ${request.player_color === 'white' ? 'білі' : 'чорні'}`
        : '',
      `Історія ходів: ${request.move_history?.length ? request.move_history.join(' ') : 'початкова позиція'}`,
      request.stockfish_eval
        ? `Оцінка Stockfish (${request.stockfish_eval.source}): eval=${request.stockfish_eval.evaluation ?? '-'} mate=${request.stockfish_eval.mate ?? '-'} bestmove=${request.stockfish_eval.bestmove ?? '-'}`
        : '',
      request.legal_sample?.length
        ? `Доступні легальні ходи (частина): ${request.legal_sample.join(', ')}`
        : '',
      `Запитання гравця: ${request.question}`,
      'Відповідай коротко, чітко, по позиції та українською мовою.',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const aiPromise = client.models.generateContent({
        model: targetModel,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              answer: { type: Type.STRING },
              suggestion: { type: Type.STRING },
              has_enough_data: { type: Type.BOOLEAN },
              missing_information: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['answer', 'suggestion', 'has_enough_data', 'missing_information'],
          },
        },
      });

      const aiRes = await Promise.race([
        aiPromise,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new ProviderTimeoutError(`Gemini upstream timeout after ${AI_CONFIG.timeoutMs}ms`)),
            AI_CONFIG.timeoutMs,
          ),
        ),
      ]);

      const parsed = JSON.parse(aiRes.text || '{}') as {
        answer?: string;
        suggestion?: string;
        has_enough_data?: boolean;
        missing_information?: string[];
      };

      if (!parsed.answer || !parsed.suggestion) {
        throw new ProviderInvalidResponseError('Gemini повернув неповний JSON.');
      }

      const inputTokens = aiRes.usageMetadata?.promptTokenCount ?? 64;
      const outputTokens = aiRes.usageMetadata?.candidatesTokenCount ?? 64;
      const cost = Number((inputTokens * 0.0000001 + outputTokens * 0.0000004).toFixed(6));

      return {
        output: {
          answer: String(parsed.answer),
          suggestion: String(parsed.suggestion),
          has_enough_data: Boolean(parsed.has_enough_data ?? true),
          missing_information: Array.isArray(parsed.missing_information)
            ? parsed.missing_information.map(String)
            : [],
        },
        provider: 'gemini',
        model: targetModel,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
        cost,
      };
    } catch (err) {
      if (err instanceof ProviderTimeoutError || err instanceof ProviderInvalidResponseError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('401') || msg.includes('403') || msg.includes('api_key') || msg.includes('permission')) {
        throw new ProviderAuthenticationError('Gemini authentication failed.');
      }
      if (msg.includes('429') || msg.includes('quota') || msg.includes('resource_exhausted') || msg.includes('rate')) {
        throw new ProviderRateLimitError('Перевищено квоту або ліміт запитів Gemini.');
      }
      throw new ProviderUnavailableError(
        `Gemini тимчасово недоступний: ${err instanceof Error ? err.message : 'error'}`,
      );
    }
  }
}
