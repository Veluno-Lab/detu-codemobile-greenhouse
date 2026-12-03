import type { Db } from '../db/index.js';

export interface PauseInfo {
  paused: boolean;
  until?: Date; // undefined with paused=true => manual pause (needs `agent resume`)
  reason?: string;
}

/** Persistent engine pause state (survives restarts). */
export class EngineState {
  constructor(private readonly db: Db) {}

  private get(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM engine_state WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }
  private set(key: string, value: string): void {
    this.db.prepare('INSERT INTO engine_state(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  private del(key: string): void {
    this.db.prepare('DELETE FROM engine_state WHERE key = ?').run(key);
  }

  pauseInfo(now: Date): PauseInfo {
    if (this.get('manual_pause') === '1') return { paused: true, reason: this.get('paused_reason') ?? 'manual' };
    const until = this.get('paused_until');
    if (until && new Date(until).getTime() > now.getTime()) {
      return { paused: true, until: new Date(until), reason: this.get('paused_reason') };
    }
    return { paused: false };
  }

  /** Pause until `until` (never shortens an existing, later pause). */
  pauseUntil(until: Date, reason: string): void {
    const cur = this.get('paused_until');
    if (!cur || new Date(cur).getTime() < until.getTime()) this.set('paused_until', until.toISOString());
    this.set('paused_reason', reason);
    this.set('recovery_pending', reason);
  }

  /** Pause until a human runs `agent resume` (e.g. Claude login expired). */
  pauseManual(reason: string): void {
    this.set('manual_pause', '1');
    this.set('paused_reason', reason);
    this.set('recovery_pending', reason);
  }

  resume(): void {
    this.del('manual_pause');
    this.del('paused_until');
    this.del('paused_reason');
  }

  /** Reason of an earlier engine problem that has not yet been followed by a success. */
  recoveryPending(): string | undefined {
    return this.get('recovery_pending');
  }
  clearRecovery(): void {
    this.del('recovery_pending');
  }
}
