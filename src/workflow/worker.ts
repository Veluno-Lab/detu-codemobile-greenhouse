import type { Logger } from '../config/logger.js';
import type { EngineAlerts } from '../engine/alerts.js';
import { EngineUnavailableError } from '../engine/runner.js';
import type { EngineState } from '../engine/state.js';
import type { JobQueue, JobRow } from '../queue/queue.js';

export interface HandlerResult {
  status: 'succeeded' | 'partial' | 'failed' | 'no_mobile_change';
  prUrl?: string;
  error?: string;
  /** true when this run actually invoked Claude successfully (used to announce recovery). */
  engineUsed?: boolean;
  /** The pipeline already told Telegram about this outcome (full report): skip the short failure alert. */
  reported?: boolean;
}

export interface HandlerContext {
  heartbeat(): void;
  setStep(step: string): void;
}

export type JobHandler = (job: JobRow, ctx: HandlerContext) => Promise<HandlerResult>;

export interface WorkerDeps {
  queue: JobQueue;
  state: EngineState;
  alerts: EngineAlerts;
  logger: Logger;
  handler: JobHandler;
  workerId: string;
  retryDelaySeconds: number;
  /** Lease renewal period while a handler runs (should be well under lease_seconds). */
  heartbeatMs?: number;
  /** Cap on jobs started per rolling 24 h (protects the Claude quota). */
  maxJobsPerDay?: number;
  now?: () => Date;
}

export type TickResult = 'idle' | 'paused' | 'ran';

export class Worker {
  private readonly now: () => Date;
  constructor(private readonly d: WorkerDeps) {
    this.now = d.now ?? (() => new Date());
  }

  async tick(): Promise<TickResult> {
    for (const r of this.d.queue.recoverExpired()) this.d.logger.warn('recovered expired job', r);
    if (this.d.state.pauseInfo(this.now()).paused) return 'paused';
    const cap = this.d.maxJobsPerDay;
    if (cap !== undefined && this.d.queue.waitingCount() > 0 && this.d.queue.startedWithin(24) >= cap) {
      await this.d.alerts.sendOnce(
        `daily_cap:${this.now().toISOString().slice(0, 13)}`,
        `⏸ Đã đạt giới hạn ${cap} job trong 24 giờ (claude.rate_limit.max_jobs_per_day) để bảo vệ hạn mức Claude. ${this.d.queue.waitingCount()} job đang chờ sẽ chạy khi có chỗ trống, hoặc nâng giới hạn trong cấu hình.`,
      );
      return 'paused';
    }
    const job = this.d.queue.claimNext(this.d.workerId);
    if (!job) return 'idle';
    await this.process(job);
    return 'ran';
  }

  /** Run one already-claimed job (also used by `agent run`). Never throws: outcomes are recorded and alerted. */
  async process(job: JobRow): Promise<void> {
    const log = this.d.logger.child({ jobId: job.id });
    const ctx: HandlerContext = {
      heartbeat: () => this.d.queue.heartbeat(job.id),
      setStep: (s) => this.d.queue.setStep(job.id, s),
    };
    // Claude steps take minutes; without renewal the lease would expire and the job would be re-run while still running.
    const hb = setInterval(() => { try { this.d.queue.heartbeat(job.id); } catch { /* db closed during shutdown */ } }, this.d.heartbeatMs ?? 30_000);
    try {
      const res = await this.d.handler(job, ctx);
      this.d.queue.complete(job.id, res.status, { error: res.error, prUrl: res.prUrl });
      if (res.engineUsed) await this.d.alerts.onEngineSuccess();
      if (res.status === 'failed' && !res.reported) await this.d.alerts.onJobFailed(this.d.queue.get(job.id)!, this.d.queue.get(job.id)!.step, res.error ?? 'unknown');
      log.info('job finished', { status: res.status });
    } catch (e) {
      const step = this.d.queue.get(job.id)?.step ?? '(chưa bắt đầu)';
      if (e instanceof EngineUnavailableError) {
        log.warn('engine unavailable', { kind: e.classification.kind, step: e.step });
        await this.d.alerts.onEngineFailure(this.d.queue.get(job.id)!, e.step, e.classification);
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        log.error('job error', { error: e });
        const outcome = this.d.queue.retryOrFail(job.id, msg, this.d.retryDelaySeconds);
        if (outcome === 'failed') await this.d.alerts.onJobFailed(this.d.queue.get(job.id)!, step, msg);
      }
    } finally {
      clearInterval(hb);
    }
  }
}
