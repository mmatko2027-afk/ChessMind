import type { AiTaskType, ProviderRequest, ProviderResult } from '../types.ts';

export interface AIProvider {
  readonly name: string;
  readonly supportedTasks?: readonly AiTaskType[];
  isConfigured?(): boolean;
  getDefaultModel?(): string;
  explain(request: ProviderRequest, modelOverride?: string): Promise<ProviderResult>;
}

export function isProviderCompatibleWithTask(provider: AIProvider, taskType: AiTaskType): boolean {
  const tasks = provider.supportedTasks ?? ['text', 'analysis'];
  return tasks.includes(taskType);
}

export function buildCoachPrompt(request: ProviderRequest): string {
  const levelTone =
    request.level === 'beginner'
      ? 'Гравець — початківець: пояснюй просто, як ходять і бʼють фігури, без складних термінів.'
      : request.level === 'expert'
        ? 'Гравець — рівень Експерт/Майстер (2300+ Elo): аналізуй глибокі варіанти, ендшпільні нюанси та стратегічні плани стисло.'
        : request.level === 'advanced'
          ? 'Гравець — високий рівень: відповідай лаконічно і точно, на рівні кандидата в майстри.'
          : 'Гравець — середній рівень: пояснюй тактичні ідеї та план гри.';

  const bestMoveLabel = request.bestmove_san
    ? `${request.bestmove_san} (${request.stockfish_eval?.bestmove ?? ''})`
    : request.stockfish_eval?.bestmove ?? null;

  const stockfishLine = request.stockfish_eval
    ? `Оцінка Stockfish (${request.stockfish_eval.source}, depth=${request.stockfish_eval.depth ?? '-'}): eval=${request.stockfish_eval.evaluation ?? '-'} mate=${request.stockfish_eval.mate ?? '-'} bestmove=${bestMoveLabel ?? '-'}`
    : '';

  if (request.mode === 'hint') {
    return [
      'Ти ChessMind — уважний українськомовний шаховий тренер.',
      levelTone,
      request.game_mode ? `Режим гри: ${request.game_mode}` : '',
      request.player_color
        ? `Колір гравця: ${request.player_color === 'white' ? 'білі' : 'чорні'}`
        : '',
      `Поточний FEN: ${request.fen}`,
      stockfishLine,
      bestMoveLabel
        ? `Рушій Stockfish уже автоматично визначив найкращий хід: ${bestMoveLabel}. НЕ шукай інший хід самостійно й НЕ перераховуй історію партії — лише коротко та зрозуміло поясни, у чому ідея та перевага саме цього ходу, і вкажи його в полі suggestion.`
        : 'Коротко підкажи найкращий план у поточній позиції.',
      `Запит гравця: ${request.question}`,
      'Поверни суворий JSON-обʼєкт з полями: answer (string), suggestion (string), has_enough_data (boolean), missing_information (string[]).',
      'Відповідай коротко, чітко, по позиції та українською мовою.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    'Ти ChessMind — уважний українськомовний шаховий тренер.',
    levelTone,
    request.game_mode ? `Режим гри: ${request.game_mode}` : '',
    request.playstyle ? `Стиль гри суперника: ${request.playstyle}` : '',
    `Поточний FEN: ${request.fen}`,
    request.player_color
      ? `Колір гравця: ${request.player_color === 'white' ? 'білі' : 'чорні'}`
      : '',
    request.move_history?.length
      ? `Останні ходи: ${request.move_history.slice(-10).join(' ')}`
      : '',
    stockfishLine,
    bestMoveLabel
      ? 'Спирайся на оцінку та bestmove від Stockfish як на точне джерело, не вигадуй нелегальні ходи.'
      : '',
    request.legal_sample?.length && !bestMoveLabel
      ? `Доступні легальні ходи (частина): ${request.legal_sample.join(', ')}`
      : '',
    `Запитання гравця: ${request.question}`,
    'Поверни суворий JSON-обʼєкт з полями: answer (string), suggestion (string), has_enough_data (boolean), missing_information (string[]).',
    'Відповідай коротко, чітко, по позиції та українською мовою.',
  ]
    .filter(Boolean)
    .join('\n');
}