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

  return [
    'Ти ChessMind — уважний українськомовний шаховий тренер.',
    levelTone,
    request.game_mode ? `Режим гри: ${request.game_mode}` : '',
    request.playstyle ? `Стиль гри суперника: ${request.playstyle}` : '',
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
    'Поверни суворий JSON-обʼєкт з полями: answer (string), suggestion (string), has_enough_data (boolean), missing_information (string[]).',
    'Відповідай коротко, чітко, по позиції та українською мовою.',
  ]
    .filter(Boolean)
    .join('\n');
}
