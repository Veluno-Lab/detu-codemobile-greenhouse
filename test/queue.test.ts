import { describe, expect, it } from 'vitest';
import { makeApp, sha } from './helpers.js';

const ev = (n: number, repo: 'be' | 'fe' = 'be', delivery?: string) => ({ deliveryId: delivery, repo, ref: 'refs/heads/main', beforeSha: sha(n - 1), headSha: sha(n), kind: 'push' as const });

describe('JobQueue', () => {
  it('creates a job and ignores duplicate deliveries and duplicate shas', () => {
    const { queue } = makeApp();
    const a = queue.enqueueEvent(ev(2, 'be', 'd1'));
    expect(a.accepted).toBe(true);
    expect(queue.enqueueEvent(ev(3, 'be', 'd1'))).toEqual({ accepted: false, reason: 'duplicate_delivery' });
    expect(queue.enqueueEvent(ev(2, 'be', 'd2'))).toEqual({ accepted: false, reason: 'duplicate_sha' });
    expect(queue.stats()).toEqual({ queued: 1 });
  });

  it('batches events into one not-yet-started job and keeps the full range', () => {
    const { queue } = makeApp();
    const a = queue.enqueueEvent(ev(2));
    const b = queue.enqueueEvent(ev(3));
    const c = queue.enqueueEvent(ev(10, 'fe'));
    expect(a.accepted && b.accepted && c.accepted).toBe(true);
    if (!(a.accepted && b.accepted && c.accepted)) return;
    expect(b.jobId).toBe(a.jobId);
    expect(b.merged).toBe(true);
    const job = queue.get(a.jobId)!;
    expect(job.be_base).toBe(sha(1)); // base of the FIRST event
    expect(job.be_head).toBe(sha(3)); // head of the LAST event
    expect(job.fe_head).toBe(sha(10));
  });

  it('does not change the range of a running job: new events create the next job', () => {
    const { queue } = makeApp();
    const a = queue.enqueueEvent(ev(2));
    const claimed = queue.claimNext('w1')!;
    queue.setStep(claimed.id, 'analyze');
    const b = queue.enqueueEvent(ev(3));
    expect(a.accepted && b.accepted && a.jobId !== (b as { jobId: number }).jobId).toBe(true);
  });

  it('respects the batch window', () => {
    const { queue, clock } = makeApp(undefined, { batchWindowSeconds: 120 });
    queue.enqueueEvent(ev(2));
    expect(queue.claimNext('w1')).toBeNull();
    clock.advance(121_000);
    expect(queue.claimNext('w1')?.status).toBe('running');
  });

  it('claims atomically: a second worker gets nothing', () => {
    const { queue } = makeApp();
    queue.enqueueEvent(ev(2));
    expect(queue.claimNext('w1')).not.toBeNull();
    expect(queue.claimNext('w2')).toBeNull();
  });

  it('recovers a job whose lease expired, then fails it after max attempts', () => {
    const { queue, clock } = makeApp(undefined, { maxAttempts: 2 });
    const r = queue.enqueueEvent(ev(2));
    if (!r.accepted) throw new Error();
    queue.claimNext('w1');
    clock.advance(61_000);
    expect(queue.recoverExpired()).toEqual([{ id: r.jobId, outcome: 'requeued' }]);
    queue.claimNext('w1');
    clock.advance(61_000);
    expect(queue.recoverExpired()).toEqual([{ id: r.jobId, outcome: 'failed' }]);
    expect(queue.get(r.jobId)!.status).toBe('failed');
  });

  it('survives a restart: state is in the database', () => {
    const { queue, db, state, clock } = makeApp();
    queue.enqueueEvent(ev(2));
    const queue2 = new (queue.constructor as typeof import('../src/queue/queue.js').JobQueue)(db, state, { batchWindowSeconds: 0, leaseSeconds: 60, maxAttempts: 3, now: clock.now });
    expect(queue2.claimNext('w2')?.id).toBe(1);
  });
});
