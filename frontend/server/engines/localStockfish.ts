import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import { emitTelemetry } from '../telemetry/telemetryService.ts';

const require = createRequire(import.meta.url);

export interface StockfishPvLine {
  multipv: number;
  uci: string;
  pv: string[];
  cp: number | null; // White's perspective centipawns
  mate: number | null; // White's perspective mate-in-N
  depth: number;
}

export interface LocalStockfishResult {
  bestmove: string | null;
  evaluation: number | null; // pawns from White's perspective
  mate: number | null; // from White's perspective
  depth: number;
  lines: StockfishPvLine[];
  source: string;
}

class LocalStockfishEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private disabled = false;
  private queue: Promise<void> = Promise.resolve();
  private buffer = '';
  private lineListeners: Array<(line: string) => void> = [];

  private resolveEnginePath(): string | null {
    try {
      const sf = require('stockfish') as { findEngine?: (flavor?: string) => string };
      if (typeof sf?.findEngine === 'function') {
        return sf.findEngine('lite-single');
      }
    } catch {
      // Ignore missing engine
    }
    return null;
  }

  private ensureProcess(): Promise<void> {
    if (this.disabled) {
      return Promise.reject(new Error('Local Stockfish disabled after failure'));
    }
    if (this.child && !this.child.killed && this.ready) {
      return Promise.resolve();
    }

    const enginePath = this.resolveEnginePath();
    if (!enginePath) {
      this.disabled = true;
      return Promise.reject(new Error('Stockfish binary/WASM not found'));
    }

    return new Promise((resolve, reject) => {
      try {
        this.ready = false;
        this.buffer = '';
        const proc = spawn(process.execPath, [enginePath], { stdio: ['pipe', 'pipe', 'pipe'] });
        this.child = proc;

        const bootTimeout = setTimeout(() => {
          this.killProcess();
          reject(new Error('Stockfish UCI boot timeout'));
        }, 5000);

        const onBootLine = (line: string) => {
          if (line.trim() === 'uciok') {
            proc.stdin.write('isready\n');
          } else if (line.trim() === 'readyok') {
            clearTimeout(bootTimeout);
            this.removeListener(onBootLine);
            this.ready = true;
            resolve();
          }
        };

        this.addListener(onBootLine);

        proc.stdout.on('data', (chunk: Buffer) => {
          this.buffer += chunk.toString('utf-8');
          const lines = this.buffer.split(/\r?\n/);
          this.buffer = lines.pop() ?? '';
          for (const l of lines) {
            const trimmed = l.trim();
            if (!trimmed) continue;
            for (const fn of [...this.lineListeners]) {
              fn(trimmed);
            }
          }
        });

        proc.on('error', (err) => {
          clearTimeout(bootTimeout);
          this.killProcess();
          reject(err);
        });

        proc.on('exit', () => {
          this.child = null;
          this.ready = false;
        });

        proc.stdin.write('uci\n');
      } catch (err) {
        this.killProcess();
        reject(err);
      }
    });
  }

  private addListener(fn: (line: string) => void) {
    this.lineListeners.push(fn);
  }

  private removeListener(fn: (line: string) => void) {
    this.lineListeners = this.lineListeners.filter((item) => item !== fn);
  }

  private killProcess() {
    this.ready = false;
    this.lineListeners = [];
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // Ignore
      }
    }
    this.child = null;
  }

  public analyze(params: {
    fen: string;
    depth?: number;
    multiPv?: number;
    limitStrengthElo?: number | null;
    timeoutMs?: number;
  }): Promise<LocalStockfishResult> {
    const task = this.queue.then(() => this.runAnalyze(params));
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async runAnalyze(params: {
    fen: string;
    depth?: number;
    multiPv?: number;
    limitStrengthElo?: number | null;
    timeoutMs?: number;
  }): Promise<LocalStockfishResult> {
    await this.ensureProcess();
    const proc = this.child;
    if (!proc || proc.killed) {
      throw new Error('Local Stockfish process not available');
    }

    const depth = Math.max(1, Math.min(20, Math.round(params.depth ?? 10)));
    const multiPv = Math.max(1, Math.min(6, Math.round(params.multiPv ?? 1)));
    const timeoutMs = Math.max(800, params.timeoutMs ?? 6000);
    const sideToMove = params.fen.split(' ')[1] === 'b' ? 'b' : 'w';
    const sign = sideToMove === 'w' ? 1 : -1;

    return new Promise<LocalStockfishResult>((resolve, reject) => {
      const pvByIdx = new Map<number, StockfishPvLine>();
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.removeListener(onLine);
        try {
          proc.stdin.write('stop\n');
        } catch {
          this.killProcess();
        }
        const lines = Array.from(pvByIdx.values()).sort((a, b) => a.multipv - b.multipv);
        if (lines.length > 0) {
          const top = lines[0];
          resolve({
            bestmove: top.uci,
            evaluation: top.cp !== null ? Number((top.cp / 100).toFixed(2)) : null,
            mate: top.mate,
            depth: top.depth,
            lines,
            source: 'local-stockfish-19',
          });
        } else {
          reject(new Error(`Local Stockfish timeout after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      const onLine = (line: string) => {
        if (line.startsWith('info ') && line.includes(' pv ')) {
          const depthMatch = line.match(/\bdepth\s+(\d+)/);
          const pvIdxMatch = line.match(/\bmultipv\s+(\d+)/);
          const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
          const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
          const pvMovesMatch = line.match(/\bpv\s+(.+)$/);

          if (pvMovesMatch) {
            const parsedDepth = depthMatch ? Number(depthMatch[1]) : depth;
            const pvIdx = pvIdxMatch ? Number(pvIdxMatch[1]) : 1;
            const pvMoves = pvMovesMatch[1].trim().split(/\s+/);
            const uci = pvMoves[0] || '';
            const cp = cpMatch ? Number(cpMatch[1]) * sign : null;
            const mate = mateMatch ? Number(mateMatch[1]) * sign : null;
            if (uci) {
              pvByIdx.set(pvIdx, {
                multipv: pvIdx,
                uci,
                pv: pvMoves,
                cp,
                mate,
                depth: parsedDepth,
              });
            }
          }
        } else if (line.startsWith('bestmove ')) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.removeListener(onLine);

          const match = line.match(/^bestmove\s+([a-h][1-8][a-h][1-8][qrbn]?)/i);
          const bestmove = match ? match[1].toLowerCase() : null;
          const lines = Array.from(pvByIdx.values()).sort((a, b) => a.multipv - b.multipv);
          const top = lines[0];
          resolve({
            bestmove: bestmove ?? top?.uci ?? null,
            evaluation: top && top.cp !== null ? Number((top.cp / 100).toFixed(2)) : null,
            mate: top ? top.mate : null,
            depth: top?.depth ?? depth,
            lines,
            source: 'local-stockfish-19',
          });
        }
      };

      this.addListener(onLine);

      try {
        proc.stdin.write(`setoption name MultiPV value ${multiPv}\n`);
        if (typeof params.limitStrengthElo === 'number' && params.limitStrengthElo > 0) {
          const clampedElo = Math.max(1320, Math.min(3190, Math.round(params.limitStrengthElo)));
          proc.stdin.write('setoption name UCI_LimitStrength value true\n');
          proc.stdin.write(`setoption name UCI_Elo value ${clampedElo}\n`);
        } else {
          proc.stdin.write('setoption name UCI_LimitStrength value false\n');
        }
        proc.stdin.write(`position fen ${params.fen}\n`);
        proc.stdin.write(`go depth ${depth}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.removeListener(onLine);
        this.killProcess();
        reject(err);
      }
    });
  }

  public shutdown() {
    this.killProcess();
  }
}

export const localStockfish = new LocalStockfishEngine();

export function logLocalEngineAvailability() {
  emitTelemetry('INFO', 'Local Stockfish 19 WASM UCI engine initialized', '-', {
    component: 'stockfish',
  });
}
