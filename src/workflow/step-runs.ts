import type { Db } from '../db/index.js';
import type { JobQueue } from '../queue/queue.js';

/**
 * Run a named workflow step, recording it in `step_runs` and on the job (`jobs.step`).
 * The record is what lets a restarted job show where it stopped.
 */
export async function runStep<T>(db: Db, queue: JobQueue, jobId: number, step: string, fn: () => Promise<T>, now: () => Date = () => new Date()): Promise<T> {
  queue.setStep(jobId, step);
  const id = Number(
    db.prepare('INSERT INTO step_runs(job_id, step, status, started_at) VALUES(?,?,?,?)').run(jobId, step, 'running', now().toISOString()).lastInsertRowid,
  );
  try {
    const out = await fn();
    db.prepare('UPDATE step_runs SET status=?, finished_at=? WHERE id=?').run('ok', now().toISOString(), id);
    return out;
  } catch (e) {
    db.prepare('UPDATE step_runs SET status=?, finished_at=?, detail_json=? WHERE id=?').run('error', now().toISOString(), JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), id);
    throw e;
  }
}
