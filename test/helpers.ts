import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { openDb } from '../src/db/index.js';
import { EngineAlerts } from '../src/engine/alerts.js';
import { EngineState } from '../src/engine/state.js';
import type { Notifier } from '../src/notify/telegram.js';
import { JobQueue } from '../src/queue/queue.js';

export class Clock {
  constructor(public t: Date) {}
  now = (): Date => new Date(this.t.getTime());
  advance(ms: number): void { this.t = new Date(this.t.getTime() + ms); }
}

export class FakeNotifier implements Notifier {
  sent: string[] = [];
  failNext = false;
  async send(text: string): Promise<void> {
    if (this.failNext) { this.failNext = false; throw new Error('boom'); }
    this.sent.push(text);
  }
}

export function makeApp(clock = new Clock(new Date('2026-12-03T02:00:00Z')), over: { batchWindowSeconds?: number; maxAttempts?: number } = {}) {
  const db = openDb(':memory:');
  const state = new EngineState(db);
  const queue = new JobQueue(db, state, { batchWindowSeconds: over.batchWindowSeconds ?? 0, leaseSeconds: 60, maxAttempts: over.maxAttempts ?? 3, now: clock.now });
  const notifier = new FakeNotifier();
  const redact = createRedactor([]);
  const logs: string[] = [];
  const logger = createLogger({ level: 'debug', redact, sink: (l) => logs.push(l) });
  const alerts = new EngineAlerts({
    db, state, queue, notifier, logger, redact, backoffMinutes: 30, timezone: 'Asia/Ho_Chi_Minh',
    engineAlerts: true, failureAlerts: true, now: clock.now,
  });
  return { db, state, queue, notifier, logger, logs, alerts, clock, redact };
}

export const sha = (n: number): string => n.toString(16).padStart(40, '0');
