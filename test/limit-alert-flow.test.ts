import { describe, expect, it } from 'vitest';
import { EngineUnavailableError } from '../src/engine/runner.js';
import { Worker, type JobHandler } from '../src/workflow/worker.js';
import { makeApp, sha } from './helpers.js';

const ev = (n: number) => ({ repo: 'be' as const, ref: 'refs/heads/main', beforeSha: sha(n - 1), headSha: sha(n), kind: 'push' as const });
const rl = (resetAt?: Date) => ({ kind: 'rate_limited' as const, reason: 'usage_limit' as const, message: 'usage limit reached', resetAt, resetSource: resetAt ? ('epoch' as const) : ('none' as const) });

function setup(handler: JobHandler) {
  const a = makeApp();
  const worker = new Worker({ queue: a.queue, state: a.state, alerts: a.alerts, logger: a.logger, handler, workerId: 'w', retryDelaySeconds: 0, now: a.clock.now });
  return { ...a, worker };
}

describe('Claude usage limit before reset -> Telegram + pause + resume', () => {
  it('full episode with a known reset time', async () => {
    let limited = true;
    const resetAt = new Date('2026-12-03T08:00:00Z'); // 15:00 Asia/Ho_Chi_Minh, 6h away
    const s = setup(async (_job, ctx) => {
      ctx.setStep('code-zalo');
      if (limited) throw new EngineUnavailableError(rl(resetAt), 'code-zalo');
      return { status: 'succeeded', engineUsed: true };
    });
    s.queue.enqueueEvent(ev(2));
    s.queue.enqueueEvent({ ...ev(3), repo: 'fe' }); // a second event; will be batched into the same job

    expect(await s.worker.tick()).toBe('ran');

    // 1) one Telegram alert, with the reset time in local time and the remaining wait
    expect(s.notifier.sent).toHaveLength(1);
    const msg = s.notifier.sent[0]!;
    expect(msg).toContain('HẾT HẠN MỨC');
    expect(msg).toContain('15:00 03/12/2026');
    expect(msg).toContain('6 giờ 0 phút');
    expect(msg).toContain('Job #1');
    // 2) the job is back in the queue (not failed), the attempt is not consumed, queue is paused
    const job = s.queue.get(1)!;
    expect(job.status).toBe('queued');
    expect(job.attempts).toBe(0);
    expect(job.last_failure).toBe('engine_rate_limited');
    expect(await s.worker.tick()).toBe('paused');

    // 3) still before reset: nothing runs, no extra alert
    s.clock.advance(3 * 3600_000);
    expect(await s.worker.tick()).toBe('paused');
    expect(s.notifier.sent).toHaveLength(1);

    // 4) after reset: job runs again, succeeds, and Telegram says Claude is back
    limited = false;
    s.clock.advance(3 * 3600_000 + 1000);
    expect(await s.worker.tick()).toBe('ran');
    expect(s.queue.get(1)!.status).toBe('succeeded');
    expect(s.notifier.sent).toHaveLength(2);
    expect(s.notifier.sent[1]).toContain('hoạt động trở lại');
  });

  it('unknown reset time: backs off by the configured minutes and says so', async () => {
    const s = setup(async () => { throw new EngineUnavailableError(rl(undefined), 'analyze'); });
    s.queue.enqueueEvent(ev(2));
    await s.worker.tick();
    expect(s.notifier.sent[0]).toContain('Chưa xác định được giờ reset');
    expect(s.notifier.sent[0]).toContain('30 phút');
    s.clock.advance(29 * 60_000);
    expect(await s.worker.tick()).toBe('paused');
    s.clock.advance(2 * 60_000);
    expect(await s.worker.tick()).toBe('ran'); // tries again after the backoff
  });

  it('does not spam: repeated failures in the same window alert once', async () => {
    const resetAt = new Date('2026-12-03T08:00:00Z');
    const s = setup(async () => { throw new EngineUnavailableError(rl(resetAt), 'analyze'); });
    s.queue.enqueueEvent(ev(2));
    await s.worker.tick();
    // simulate an external actor un-pausing early (e.g. `agent resume`) and the same limit hitting again
    s.state.resume();
    expect(s.queue.releaseEngineDeferred()).toBe(1);
    expect(await s.worker.tick()).toBe('ran'); // it really did run and hit the limit again
    expect(s.notifier.sent).toHaveLength(1);
  });

  it('a failed Telegram send does not lose the pause, and the next attempt can alert again', async () => {
    const resetAt = new Date('2026-12-03T08:00:00Z');
    const s = setup(async () => { throw new EngineUnavailableError(rl(resetAt), 'analyze'); });
    s.queue.enqueueEvent(ev(2));
    s.notifier.failNext = true;
    await s.worker.tick();
    expect(s.notifier.sent).toHaveLength(0);
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(true);
    s.state.resume();
    s.queue.releaseEngineDeferred();
    expect(await s.worker.tick()).toBe('ran');
    expect(s.notifier.sent).toHaveLength(1);
  });

  it('auth failure pauses until a human resumes and alerts', async () => {
    const s = setup(async () => { throw new EngineUnavailableError({ kind: 'auth_failed', message: 'Not logged in' }, 'analyze'); });
    s.queue.enqueueEvent(ev(2));
    await s.worker.tick();
    expect(s.notifier.sent[0]).toContain('CHƯA ĐĂNG NHẬP');
    s.clock.advance(30 * 24 * 3600_000);
    expect(await s.worker.tick()).toBe('paused'); // time does not clear it
    s.state.resume();
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(false);
  });

  it('credit balance exhaustion asks for manual action', async () => {
    const s = setup(async () => { throw new EngineUnavailableError({ kind: 'rate_limited', reason: 'credit_balance', message: 'Credit balance is too low', resetSource: 'none' }, 'analyze'); });
    s.queue.enqueueEvent(ev(2));
    await s.worker.tick();
    expect(s.notifier.sent[0]).toContain('HẾT CREDIT');
    expect(await s.worker.tick()).toBe('paused');
  });

  it('ordinary job errors retry then fail with a failure alert', async () => {
    const s = setup(async () => { throw new Error('typecheck failed'); });
    s.queue.enqueueEvent(ev(2));
    for (let i = 0; i < 3; i++) await s.worker.tick();
    expect(s.queue.get(1)!.status).toBe('failed');
    expect(s.notifier.sent.filter((m) => m.includes('THẤT BẠI'))).toHaveLength(1);
    expect(s.notifier.sent.join('')).not.toContain('HẾT HẠN MỨC');
  });
});
