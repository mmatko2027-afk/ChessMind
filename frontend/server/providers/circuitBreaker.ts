export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitRecord {
  key: string;
  state: CircuitState;
  failureCount: number;
  lastError: string | null;
  openedAt: number | null;
  nextAttemptAt: number | null;
}

export class CircuitBreaker {
  private readonly records = new Map<string, CircuitRecord>();
  private failureThreshold: number;
  private cooldownMs: number;

  constructor(failureThreshold = 3, cooldownMs = 30_000) {
    this.failureThreshold = Math.max(1, failureThreshold);
    this.cooldownMs = Math.max(1000, cooldownMs);
  }

  public configure(failureThreshold: number, cooldownMs: number) {
    this.failureThreshold = Math.max(1, failureThreshold);
    this.cooldownMs = Math.max(1000, cooldownMs);
  }

  public canExecute(key: string, now = Date.now()): boolean {
    const rec = this.records.get(key);
    if (!rec || rec.state === 'closed') return true;
    if (rec.state === 'open') {
      if (rec.nextAttemptAt !== null && now >= rec.nextAttemptAt) {
        rec.state = 'half-open';
        return true;
      }
      return false;
    }
    return true;
  }

  public recordSuccess(key: string) {
    this.records.set(key, {
      key,
      state: 'closed',
      failureCount: 0,
      lastError: null,
      openedAt: null,
      nextAttemptAt: null,
    });
  }

  public recordFailure(key: string, reason: string, now = Date.now()): CircuitRecord {
    const prev = this.records.get(key);
    const failures = (prev?.failureCount ?? 0) + 1;
    const shouldOpen = prev?.state === 'half-open' || failures >= this.failureThreshold;
    const next: CircuitRecord = {
      key,
      state: shouldOpen ? 'open' : 'closed',
      failureCount: failures,
      lastError: reason,
      openedAt: shouldOpen ? now : null,
      nextAttemptAt: shouldOpen ? now + this.cooldownMs : null,
    };
    this.records.set(key, next);
    return next;
  }

  public reset(key?: string) {
    if (key) {
      this.records.delete(key);
    } else {
      this.records.clear();
    }
  }

  public getStatuses(now = Date.now()): CircuitRecord[] {
    return Array.from(this.records.values()).map((rec) => {
      if (rec.state === 'open' && rec.nextAttemptAt !== null && now >= rec.nextAttemptAt) {
        return { ...rec, state: 'half-open' as const };
      }
      return { ...rec };
    });
  }
}
