import { tx, type Db } from '../db/index.js';
import type { EngineState } from '../engine/state.js';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'no_mobile_change';
export type RepoKey = 'be' | 'fe';

export interface JobRow {
  id: number;
  status: JobStatus;
  step: string | null;
  be_base: string | null; be_head: string | null; fe_base: string | null; fe_head: string | null;
  branch: string | null; pr_url: string | null;
  attempts: number;
  worker_id: string | null;
  lease_until: string | null;
  engine_mode: string | null;
  not_before: string;
  last_failure: string | null;
  created_at: string; started_at: string | null; finished_at: string | null;
  error: string | null;
}

export interface IncomingEvent {
  deliveryId?: string;
  repo: RepoKey;
  ref: string;
  beforeSha: string | null;
  headSha: string;
  kind: 'push' | 'pr_merged';
}

export type EnqueueResult =
  | { accepted: true; eventId: number; jobId: number; merged: boolean }
  | { accepted: false; reason: 'duplicate_delivery' | 'duplicate_sha' };

export interface QueueOptions {
  batchWindowSeconds: number;
  leaseSeconds: number;
  maxAttempts: number;
  now?: () => Date;
}

export class JobQueue {
  private readonly now: () => Date;
  constructor(private readonly db: Db, private readonly engine: EngineState, private readonly opts: QueueOptions) {
    this.now = opts.now ?? (() => new Date());
  }

  private iso(offsetSeconds = 0): string {
    return new Date(this.now().getTime() + offsetSeconds * 1000).toISOString();
  }

  /**
   * Record a webhook event idempotently and attach it to a job.
   * Events arriving while a job has NOT started yet (step IS NULL) are merged into that job (batching);
   * otherwise a new job is created, so a running job never changes its range under its feet.
   */
  enqueueEvent(ev: IncomingEvent): EnqueueResult {
    return tx(this.db, () => {
      if (ev.deliveryId) {
        const d = this.db.prepare('SELECT 1 AS x FROM events WHERE delivery_id = ?').get(ev.deliveryId);
        if (d) return { accepted: false, reason: 'duplicate_delivery' } as const;
      }
      const s = this.db.prepare('SELECT 1 AS x FROM events WHERE repo = ? AND head_sha = ?').get(ev.repo, ev.headSha);
      if (s) return { accepted: false, reason: 'duplicate_sha' } as const;

      const open = this.db
        .prepare("SELECT * FROM jobs WHERE status = 'queued' AND step IS NULL ORDER BY id DESC LIMIT 1")
        .get() as JobRow | undefined;

      let jobId: number;
      let merged = false;
      const baseCol = `${ev.repo}_base`;
      const headCol = `${ev.repo}_head`;
      if (open) {
        jobId = open.id;
        merged = true;
        const current = (open as unknown as Record<string, string | null>)[baseCol];
        this.db
          .prepare(`UPDATE jobs SET ${baseCol} = COALESCE(${baseCol}, ?), ${headCol} = ? WHERE id = ?`)
          .run(current ?? ev.beforeSha, ev.headSha, jobId);
      } else {
        const res = this.db
          .prepare(
            `INSERT INTO jobs(status, ${baseCol}, ${headCol}, not_before, created_at) VALUES('queued', ?, ?, ?, ?)`,
          )
          .run(ev.beforeSha, ev.headSha, this.iso(this.opts.batchWindowSeconds), this.iso());
        jobId = Number(res.lastInsertRowid);
      }
      const ins = this.db
        .prepare(
          'INSERT INTO events(delivery_id, repo, ref, before_sha, head_sha, kind, received_at, job_id) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(ev.deliveryId ?? null, ev.repo, ev.ref, ev.beforeSha, ev.headSha, ev.kind, this.iso(), jobId);
      return { accepted: true, eventId: Number(ins.lastInsertRowid), jobId, merged } as const;
    });
  }

  /** Atomically take the next ready job. Returns null when idle or when the engine is paused. */
  claimNext(workerId: string): JobRow | null {
    return tx(this.db, () => {
      const now = this.now();
      if (this.engine.pauseInfo(now).paused) return null;
      const row = this.db
        .prepare("SELECT * FROM jobs WHERE status = 'queued' AND not_before <= ? ORDER BY not_before, id LIMIT 1")
        .get(now.toISOString()) as JobRow | undefined;
      if (!row) return null;
      this.db
        .prepare(
          "UPDATE jobs SET status='running', worker_id=?, lease_until=?, started_at=COALESCE(started_at, ?), attempts=attempts+1 WHERE id=?",
        )
        .run(workerId, this.iso(this.opts.leaseSeconds), now.toISOString(), row.id);
      return this.get(row.id)!;
    });
  }

  /** Debug/CLI: claim one specific queued job right now (ignores the batch window and any pause). */
  claimJob(id: number, workerId: string): JobRow | null {
    return tx(this.db, () => {
      const row = this.get(id);
      if (!row || row.status !== 'queued') return null;
      this.db
        .prepare("UPDATE jobs SET status='running', worker_id=?, lease_until=?, started_at=COALESCE(started_at, ?), attempts=attempts+1 WHERE id=?")
        .run(workerId, this.iso(this.opts.leaseSeconds), this.iso(), id);
      return this.get(id)!;
    });
  }

  get(id: number): JobRow | undefined {
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
  }

  heartbeat(id: number): void {
    this.db.prepare("UPDATE jobs SET lease_until = ? WHERE id = ? AND status = 'running'").run(this.iso(this.opts.leaseSeconds), id);
  }

  setStep(id: number, step: string): void {
    this.db.prepare('UPDATE jobs SET step = ? WHERE id = ?').run(step, id);
  }

  complete(id: number, status: Exclude<JobStatus, 'queued' | 'running'>, extra: { error?: string; prUrl?: string } = {}): void {
    this.db
      .prepare('UPDATE jobs SET status=?, finished_at=?, lease_until=NULL, error=?, pr_url=COALESCE(?, pr_url) WHERE id=?')
      .run(status, this.iso(), extra.error ?? null, extra.prUrl ?? null, id);
  }

  /** Put a running job back in the queue because the Claude engine is unavailable; does not count as an attempt. */
  deferForEngine(id: number, resumeAt: Date, failure: string): void {
    this.db
      .prepare(
        "UPDATE jobs SET status='queued', lease_until=NULL, worker_id=NULL, attempts=MAX(attempts-1,0), not_before=?, last_failure=? WHERE id=? AND status='running'",
      )
      .run(resumeAt.toISOString(), failure, id);
  }

  /** Requeue after an ordinary failure, or fail permanently once attempts are exhausted. */
  retryOrFail(id: number, error: string, delaySeconds: number): 'requeued' | 'failed' {
    const job = this.get(id);
    if (!job) throw new Error(`job ${id} not found`);
    if (job.attempts >= this.opts.maxAttempts) {
      this.complete(id, 'failed', { error });
      return 'failed';
    }
    this.db
      .prepare("UPDATE jobs SET status='queued', lease_until=NULL, worker_id=NULL, not_before=?, error=? WHERE id=?")
      .run(this.iso(delaySeconds), error, id);
    return 'requeued';
  }

  /** Jobs whose worker died (lease expired): requeue them or fail them when attempts are used up. */
  recoverExpired(): Array<{ id: number; outcome: 'requeued' | 'failed' }> {
    const dead = this.db
      .prepare("SELECT id FROM jobs WHERE status='running' AND lease_until < ?")
      .all(this.iso()) as Array<{ id: number }>;
    return dead.map(({ id }) => ({ id, outcome: this.retryOrFail(id, 'lease expired (worker stopped)', 0) }));
  }

  /** Manual retry from the CLI. */
  retry(id: number): boolean {
    const r = this.db
      .prepare("UPDATE jobs SET status='queued', attempts=0, not_before=?, error=NULL, finished_at=NULL WHERE id=? AND status IN ('failed','partial','cancelled')")
      .run(this.iso(), id);
    return Number(r.changes) > 0;
  }

  /** `agent resume`: jobs parked because Claude was unavailable become claimable right now. */
  releaseEngineDeferred(): number {
    const r = this.db
      .prepare("UPDATE jobs SET not_before = ? WHERE status = 'queued' AND last_failure LIKE 'engine_%' AND not_before > ?")
      .run(this.iso(), this.iso());
    return Number(r.changes);
  }

  stats(): Record<string, number> {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all() as Array<{ status: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  }

  list(limit = 20): JobRow[] {
    return this.db.prepare('SELECT * FROM jobs ORDER BY id DESC LIMIT ?').all(limit) as unknown as JobRow[];
  }

  /** Jobs that started in the last `hours` hours (a job counts once, even if it was retried or deferred). */
  startedWithin(hours: number): number {
    const since = new Date(this.now().getTime() - hours * 3_600_000).toISOString();
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE started_at IS NOT NULL AND started_at > ?').get(since) as { n: number };
    return Number(r.n);
  }

  waitingCount(): number {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued'").get() as { n: number };
    return Number(r.n);
  }
}
