import type { Db } from '../db/index.js';

/** Remembers, per web repo, the last commit that was successfully synced to mobile. */
export class RepoHeads {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  get(repo: 'be' | 'fe'): string | undefined {
    const r = this.db.prepare('SELECT sha FROM repo_heads WHERE repo = ?').get(repo) as { sha: string } | undefined;
    return r?.sha;
  }

  set(repo: 'be' | 'fe', sha: string, jobId: number | null): void {
    this.db
      .prepare('INSERT INTO repo_heads(repo, sha, job_id, updated_at) VALUES(?,?,?,?) ON CONFLICT(repo) DO UPDATE SET sha=excluded.sha, job_id=excluded.job_id, updated_at=excluded.updated_at')
      .run(repo, sha, jobId, this.now().toISOString());
  }
}
