import { Chess } from 'chess.js';
import type { AiTaskType, EngineEvalSnapshot, ProviderRequest, ProviderResult } from '../types.ts';
import type { AIProvider } from './base.ts';
import {
  ProviderRateLimitError,
  ProviderTimeoutError,
  ProviderUnavailableError,
} from './errors.ts';

const PIECE_VALUES: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
};

function evaluateBoardMaterial(chess: Chess): number {
  let score = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      const val = PIECE_VALUES[sq.type] ?? 0;
      score += sq.color === 'w' ? val : -val;
    }
  }
  return score;
}

export function buildLocalCoachFallback(
  question: string,
  chess: Chess,
  stockfishHint?: EngineEvalSnapshot | null,
) {
  const turnLabel = chess.turn() === 'w' ? 'білих' : 'чорних';
  const legalMoves = chess.moves({ verbose: true });
  const material = evaluateBoardMaterial(chess);
  const materialText =
    Math.abs(material) < 50
      ? 'Матеріальний баланс приблизно рівний'
      : material > 0
        ? `Білі мають перевагу приблизно у ${(material / 100).toFixed(1)} пішака`
        : `Чорні мають перевагу приблизно у ${(Math.abs(material) / 100).toFixed(1)} пішака`;

  const checks = legalMoves.filter((m) => m.san.includes('+'));
  const captures = legalMoves.filter((m) => Boolean(m.captured));
  const centerMoves = legalMoves.filter((m) =>
    ['e4', 'd4', 'e5', 'd5', 'c4', 'c5', 'f3', 'c3', 'f6', 'c6'].includes(m.to),
  );

  const recommended = checks[0] ?? captures[0] ?? centerMoves[0] ?? legalMoves[0];
  const sfNote = stockfishHint?.bestmove
    ? ` Stockfish пропонує ${stockfishHint.bestmove} (оцінка: ${
        stockfishHint.mate !== null
          ? `мат у ${stockfishHint.mate}`
          : stockfishHint.evaluation !== null
            ? `${stockfishHint.evaluation > 0 ? '+' : ''}${stockfishHint.evaluation}`
            : '0.0'
      }).`
    : '';

  const lowerQ = question.toLowerCase();

  if (chess.isCheckmate()) {
    return {
      answer: `Партію завершено: на дошці мат. Сторона на ході (${turnLabel}) не має жодного легального захисту короля.`,
      suggestion: 'Розпочніть нову партію або запустіть повний аналіз помилок.',
      has_enough_data: true,
      missing_information: [],
    };
  }

  if (lowerQ.includes('не можу') || lowerQ.includes('правил') || lowerQ.includes('чому')) {
    return {
      answer: `Зараз черга ${turnLabel}, доступно ${legalMoves.length} легальних ходів.${
        chess.isCheck() ? ' Король перебуває під шахом — дозволені лише ходи, що знімають шах.' : ''
      } Фігура не може залишати свого короля під боєм.${sfNote}`,
      suggestion: recommended
        ? `Перевірте підсвічені поля на 3D-дошці або розгляньте хід ${recommended.san} (${recommended.from}→${recommended.to}).`
        : 'Оберіть іншу фігуру з підсвіченими легальними полями.',
      has_enough_data: true,
      missing_information: [],
    };
  }

  return {
    answer: `Зараз хід ${turnLabel}. ${materialText}. У позиції є ${legalMoves.length} легальних продовжень${
      captures.length > 0 ? `, серед них ${captures.length} взяттів` : ''
    }${checks.length > 0 ? ` та ${checks.length} шахів` : ''}.${sfNote}`,
    suggestion: stockfishHint?.bestmove
      ? `Найсильніший хід за оцінкою рушія — ${stockfishHint.bestmove}.`
      : recommended
        ? `Зверніть увагу на хід ${recommended.san} (${recommended.from}→${recommended.to}) для контролю центру.`
        : 'Розвивайте легкі фігури ближче до центру та подбайте про рокіровку.',
    has_enough_data: true,
    missing_information: [],
  };
}

export class MockAIProvider implements AIProvider {
  public readonly name = 'mock';
  public readonly supportedTasks: readonly AiTaskType[] = ['text', 'analysis', 'stt', 'tts'];

  public isConfigured(): boolean {
    return true;
  }

  public getDefaultModel(): string {
    return 'chessmind-mock';
  }

  public async explain(request: ProviderRequest): Promise<ProviderResult> {
    if (request.simulate_error === 'timeout') {
      throw new ProviderTimeoutError('The AI provider timed out.');
    }
    if (request.simulate_error === 'rate_limit') {
      throw new ProviderRateLimitError('Too many requests.');
    }
    if (request.simulate_error === 'unavailable') {
      throw new ProviderUnavailableError('The AI provider is unavailable.');
    }

    const chess = new Chess();
    try {
      if (request.fen) chess.load(request.fen);
    } catch {
      // Keep starting FEN
    }

    const output = buildLocalCoachFallback(request.question, chess, request.stockfish_eval);
    const inputTokens = Math.max(42, Math.round((request.question.length + chess.fen().length) / 3));
    const outputTokens = Math.max(48, Math.round((output.answer.length + output.suggestion.length) / 3));

    return {
      output,
      provider: 'mock',
      model: 'chessmind-mock',
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      cost: 0,
    };
  }
}
