import type { Logger } from '../config/logger.js';
import type { Db } from '../db/index.js';
import type { JobQueue, RepoKey } from '../queue/queue.js';
import type { RepoHeads } from '../queue/repo-heads.js';
import { GitError, type GitRunner } from '../workspace/git.js';

export interface PollRepo {
  key: Extract<RepoKey, 'be' | 'fe'>;
  url: string;
  branch: string;
}

export interface PollResult {
  repo: string;
  action: 'baseline' | 'unchanged' | 'queued' | 'duplicate' | 'error';
  from?: string;
  to?: string;
  error?: string;
}

/**
 * Poll mode: `git ls-remote` the tracked branch of each web repo and queue an event when it moved.
 * The first poll only records the current head as the baseline (history is never replayed).
 * After a restart it resumes from the last commit it saw, so nothing pushed in between is lost.
 */
export class RepoPoller {
  constructor(private readonly d: { git: GitRunner; db: Db; queue: JobQueue; heads: RepoHeads; repos: PollRepo[]; logger: Logger }) {}

  private seen(key: string): string | undefined {
    return (this.d.db.prepare('SELECT value FROM engine_state WHERE key = ?').get(`poll_head_${key}`) as { value: string } | undefined)?.value;
  }
  private remember(key: string, sha: string): void {
    this.d.db.prepare('INSERT INTO engine_state(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`poll_head_${key}`, sha);
  }

  async pollOnce(): Promise<PollResult[]> {
    const out: PollResult[] = [];
    for (const r of this.d.repos) {
      try {
        const line = (await this.d.git(['ls-remote', '--exit-code', r.url, `refs/heads/${r.branch}`], { timeoutMs: 30_000 })).trim().split('\n')[0] ?? '';
        const head = line.split(/\s+/)[0] ?? '';
        if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`unexpected ls-remote output for ${r.key}`);
        const last = this.seen(r.key) ?? this.d.heads.get(r.key);
        if (!last) {
          this.remember(r.key, head);
          this.d.logger.info('poll baseline', { repo: r.key, head });
          out.push({ repo: r.key, action: 'baseline', to: head });
          continue;
        }
        if (last === head) { out.push({ repo: r.key, action: 'unchanged' }); continue; }
        const res = this.d.queue.enqueueEvent({ deliveryId: `poll:${r.key}:${head}`, repo: r.key, ref: `refs/heads/${r.branch}`, beforeSha: last, headSha: head, kind: 'push' });
        this.remember(r.key, head);
        this.d.logger.info('poll detected new commits', { repo: r.key, from: last.slice(0, 7), to: head.slice(0, 7), result: res.accepted ? 'queued' : res.reason });
        out.push({ repo: r.key, action: res.accepted ? 'queued' : 'duplicate', from: last, to: head });
      } catch (e) {
        const msg = e instanceof GitError ? e.message : (e as Error).message;
        this.d.logger.warn('poll failed', { repo: r.key, error: msg });
        out.push({ repo: r.key, action: 'error', error: msg });
      }
    }
    return out;
  }
}
