import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type { GameHistoryItem, PublicUserDTO, StoredAnalysisJob } from '../types.ts';
import type { PlayerStatsDashboard } from './PlayerStatsService.ts';

const REGULAR_FONT_PATHS = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
];
const BOLD_FONT_PATHS = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
];

function findExistingPath(candidates: string[]): string | null {
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function registerFonts(doc: PDFKit.PDFDocument): { regular: string; bold: string } {
  const regPath = findExistingPath(REGULAR_FONT_PATHS);
  const boldPath = findExistingPath(BOLD_FONT_PATHS);
  if (regPath) {
    doc.registerFont('UkrainianRegular', regPath);
  }
  if (boldPath) {
    doc.registerFont('UkrainianBold', boldPath);
  }
  return {
    regular: regPath ? 'UkrainianRegular' : 'Helvetica',
    bold: boldPath ? 'UkrainianBold' : 'Helvetica-Bold',
  };
}

function docToBuffer(buildFn: (doc: PDFKit.PDFDocument, fonts: { regular: string; bold: string }) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fonts = registerFonts(doc);
    buildFn(doc, fonts);
    doc.end();
  });
}

const LEVEL_UK: Record<string, string> = {
  beginner: 'Початківець',
  intermediate: 'Середній',
  advanced: 'Високий',
  expert: 'Експерт',
};

export class PdfExportService {
  public async generateGamePdf(
    game: GameHistoryItem,
    analysis: StoredAnalysisJob | null,
  ): Promise<Buffer> {
    return docToBuffer((doc, fonts) => {
      const res = analysis?.result;
      const resultText =
        game.status === 'active'
          ? 'Триває'
          : game.winner === 'draw'
            ? 'Нічия'
            : game.winner === game.player_color
              ? 'Перемога гравця'
              : 'Перемога суперника';

      // Header
      doc.font(fonts.bold).fontSize(20).fillColor('#111827').text('ChessMind · Розбір шахової партії');
      doc.moveDown(0.3);
      doc
        .font(fonts.regular)
        .fontSize(10)
        .fillColor('#4B5563')
        .text(`Партія: ${game.game_id}  |  Гравець: ${game.username}  |  Дата: ${new Date(game.created_at).toLocaleString('uk-UA')}`);
      doc.moveDown(0.8);

      // Summary Box
      const boxTop = doc.y;
      doc.rect(48, boxTop, 499, 64).fillAndStroke('#F3F4F6', '#D1D5DB');
      doc.fillColor('#111827').font(fonts.bold).fontSize(11);
      doc.text(`Результат: ${resultText}`, 62, boxTop + 12);
      doc.text(`Рівень: ${LEVEL_UK[game.level] || game.level}`, 260, boxTop + 12);
      doc.text(`Точність: ${res?.accuracy_pct ?? game.accuracy_pct ?? 100}%`, 420, boxTop + 12);

      doc.font(fonts.regular).fontSize(10).fillColor('#374151');
      doc.text(`Півходів: ${game.moves_count}`, 62, boxTop + 36);
      doc.text(`Неточності/помилки: ${game.mistakes_count}`, 260, boxTop + 36);
      doc.text(`Грубі зівки: ${game.blunders_count}`, 420, boxTop + 36);

      doc.y = boxTop + 78;

      if (res) {
        doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Точність за фазами гри');
        doc.moveDown(0.3);
        doc
          .font(fonts.regular)
          .fontSize(10)
          .fillColor('#1F2937')
          .text(
            `Дебют: ${res.phase_accuracy.opening}%   |   Мітельшпіль: ${res.phase_accuracy.middlegame}%   |   Ендшпіль: ${res.phase_accuracy.endgame}%`,
          );
        doc.moveDown(0.8);
      }

      // Vector Evaluation Graph
      const evalPoints = game.moves.map((m) =>
        Math.max(-600, Math.min(600, typeof m.eval_cp === 'number' ? m.eval_cp : 0)),
      );
      if (evalPoints.length >= 2) {
        doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Графік оцінки позиції (Stockfish)');
        doc.moveDown(0.3);
        const gx = 48;
        const gy = doc.y;
        const gw = 499;
        const gh = 74;
        doc.rect(gx, gy, gw, gh).fillAndStroke('#0F172A', '#334155');
        doc
          .moveTo(gx, gy + gh / 2)
          .lineTo(gx + gw, gy + gh / 2)
          .strokeColor('#64748B')
          .lineWidth(0.7)
          .stroke();

        doc.strokeColor('#D4A359').lineWidth(1.6);
        evalPoints.forEach((cp, idx) => {
          const px = gx + 10 + (idx / (evalPoints.length - 1)) * (gw - 20);
          const py = gy + gh / 2 - (cp / 600) * (gh / 2 - 8);
          if (idx === 0) doc.moveTo(px, py);
          else doc.lineTo(px, py);
        });
        doc.stroke();
        doc.y = gy + gh + 16;
      }

      // Critical Mistakes
      const mistakes = res?.mistakes ?? [];
      doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Критичні моменти та кращі альтернативи');
      doc.moveDown(0.3);
      if (mistakes.length === 0) {
        doc.font(fonts.regular).fontSize(10).fillColor('#065F46').text('Грубих помилок у цій партії не виявлено.');
      } else {
        for (const m of mistakes.slice(0, 14)) {
          doc
            .font(fonts.regular)
            .fontSize(9.5)
            .fillColor('#1F2937')
            .text(
              `• Хід #${m.ply} (${m.move}) [${m.severity.toUpperCase()}]${m.best_alternative ? ` — Краще: ${m.best_alternative}` : ''}: ${m.note}`,
            );
        }
      }
      doc.moveDown(0.8);

      // Recommendations
      if (res?.recommendations.length) {
        doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Персональні рекомендації');
        doc.moveDown(0.3);
        for (const rec of res.recommendations) {
          doc.font(fonts.regular).fontSize(10).fillColor('#1F2937').text(`• ${rec}`);
        }
        doc.moveDown(0.8);
      }

      // PGN / Moves log
      doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Нотація ходів (PGN)');
      doc.moveDown(0.3);
      doc
        .font(fonts.regular)
        .fontSize(9)
        .fillColor('#374151')
        .text(res?.pgn || game.moves.map((m) => `${m.ply}. ${m.san}`).join(' ') || 'Немає ходів');
    });
  }

  public async generatePlayerStatsPdf(
    user: PublicUserDTO,
    stats: PlayerStatsDashboard,
  ): Promise<Buffer> {
    return docToBuffer((doc, fonts) => {
      doc.font(fonts.bold).fontSize(20).fillColor('#111827').text('ChessMind · Персональна статистика гравця');
      doc.moveDown(0.3);
      doc
        .font(fonts.regular)
        .fontSize(10)
        .fillColor('#4B5563')
        .text(
          `Гравець: ${user.username} (${user.email})  |  Період: ${stats.period}  |  Сформовано: ${new Date().toLocaleString('uk-UA')}`,
        );
      doc.moveDown(0.8);

      // Summary card
      const top = doc.y;
      doc.rect(48, top, 499, 76).fillAndStroke('#F3F4F6', '#D1D5DB');
      doc.font(fonts.bold).fontSize(11).fillColor('#111827');
      doc.text(`Рейтинг Elo: ${stats.user.adaptive_elo}`, 62, top + 12);
      doc.text(`Рівень XP: ${stats.user.xp_level} (${stats.user.xp} XP)`, 230, top + 12);
      doc.text(`Серія перемог: ${stats.user.win_streak} (макс. ${stats.user.best_win_streak})`, 400, top + 12);

      doc.font(fonts.regular).fontSize(10).fillColor('#1F2937');
      doc.text(
        `Партій: ${stats.summary.total_games}  |  Перемог: ${stats.summary.wins}  |  Нічиїх: ${stats.summary.draws}  |  Поразок: ${stats.summary.losses}`,
        62,
        top + 34,
      );
      doc.text(
        `Вінрейт: ${stats.summary.winrate_pct}%  |  Середня точність: ${stats.summary.avg_accuracy_pct}%  |  Дебют: ${stats.phase_accuracy.opening}%  |  Мітельшпіль: ${stats.phase_accuracy.middlegame}%  |  Ендшпіль: ${stats.phase_accuracy.endgame}%`,
        62,
        top + 52,
      );
      doc.y = top + 92;

      // ELO Progression chart
      if (stats.elo_progression.length >= 2) {
        doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Динаміка рейтингу Elo');
        doc.moveDown(0.3);
        const gx = 48;
        const gy = doc.y;
        const gw = 499;
        const gh = 74;
        doc.rect(gx, gy, gw, gh).fillAndStroke('#0F172A', '#334155');
        const elos = stats.elo_progression.map((p) => p.elo);
        const minElo = Math.min(...elos) - 40;
        const maxElo = Math.max(...elos) + 40;
        const span = Math.max(80, maxElo - minElo);

        doc.strokeColor('#34D399').lineWidth(1.8);
        stats.elo_progression.forEach((p, idx) => {
          const px = gx + 12 + (idx / (stats.elo_progression.length - 1)) * (gw - 24);
          const py = gy + gh - 10 - ((p.elo - minElo) / span) * (gh - 20);
          if (idx === 0) doc.moveTo(px, py);
          else doc.lineTo(px, py);
        });
        doc.stroke();
        doc.y = gy + gh + 16;
      }

      // Mistake Patterns & Recommendations
      doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Типові помилки (Mistake Patterns) та план тренувань');
      doc.moveDown(0.3);
      if (stats.mistake_patterns.length === 0) {
        doc
          .font(fonts.regular)
          .fontSize(10)
          .fillColor('#065F46')
          .text('Недостатньо помилок для виявлення проблемного патерну — зіграйте більше партій!');
      } else {
        for (const p of stats.mistake_patterns) {
          doc
            .font(fonts.bold)
            .fontSize(10)
            .fillColor('#111827')
            .text(`• ${p.label}: ${p.occurrences} раз(ів) (середня втрата ${p.avg_cp_loss} с.п.)`);
          doc.font(fonts.regular).fontSize(9.5).fillColor('#374151').text(`  Порада: ${p.recommendation}`);
          doc.moveDown(0.25);
        }
      }
      doc.moveDown(0.6);

      // Recent Games Table
      doc.font(fonts.bold).fontSize(12).fillColor('#111827').text('Останні партії');
      doc.moveDown(0.3);
      for (const g of stats.recent_games.slice(0, 10)) {
        const resUk =
          g.result === 'win'
            ? 'Перемога'
            : g.result === 'loss'
              ? 'Поразка'
              : g.result === 'draw'
                ? 'Нічия'
                : 'Активна';
        doc
          .font(fonts.regular)
          .fontSize(9.5)
          .fillColor('#1F2937')
          .text(
            `${g.game_id}  |  ${LEVEL_UK[g.level] || g.level} (${g.game_mode})  |  ${resUk}  |  Точність: ${g.accuracy_pct}%  |  Ходів: ${g.moves_count}`,
          );
      }
    });
  }
}

export const pdfExportService = new PdfExportService();
