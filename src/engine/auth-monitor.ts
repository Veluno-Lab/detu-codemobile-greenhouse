import type { Logger } from '../config/logger.js';
import type { EngineAlerts } from './alerts.js';
import type { AuthProbe } from './auth-status.js';
import type { EngineState } from './state.js';
import type { JobQueue } from '../queue/queue.js';

export interface MonitorDeps {
  probe: () => Promise<AuthProbe>;
  alerts: EngineAlerts;
  state: EngineState;
  queue: JobQueue;
  logger: Logger;
  warnDays: number;
  now?: () => Date;
}

/**
 * One check of the Claude login (`claude auth status`; costs no model usage):
 * logged out -> pause + alert; logged in again after an auth pause -> resume automatically;
 * login expiring within `warnDays` -> one reminder per day.
 */
export async function monitorOnce(d: MonitorDeps): Promise<AuthProbe> {
  const now = (d.now ?? (() => new Date()))();
  const p = await d.probe();
  if (!p.ok) {
    d.logger.warn('auth probe failed', { error: p.error });
    await d.alerts.onProbeFailed(p.error);
    return p;
  }
  const s = p.status;
  const expired = s.loginExpiresAt !== undefined && s.loginExpiresAt.getTime() <= now.getTime();
  if (!s.loggedIn || expired) {
    await d.alerts.onLoginLost();
    return p;
  }
  const pause = d.state.pauseInfo(now);
  if (pause.paused && pause.reason === 'auth_failed') {
    d.state.resume();
    const released = d.queue.releaseEngineDeferred();
    d.logger.info('claude login restored: resumed', { released });
  }
  if (s.loginExpiresAt && s.loginExpiresAt.getTime() - now.getTime() <= d.warnDays * 86_400_000) {
    await d.alerts.onLoginExpiring(s.loginExpiresAt);
  }
  return p;
}
