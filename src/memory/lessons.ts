import type { Db } from '../db/index.js';
import type { MemoryStore } from './store.js';

export interface LessonInput {
  jobId: number;
  module: string | null;
  kind: 'error' | 'fix' | 'pattern';
  summary: string;
}

/** Execution Memory: structured lessons in SQLite (cheap to query, never sent unfiltered to the model). */
export class Lessons {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  add(l: LessonInput): void {
    this.db.prepare('INSERT INTO lessons(job_id, module, kind, summary, created_at) VALUES(?,?,?,?,?)').run(l.jobId, l.module, l.kind, l.summary.slice(0, 500), this.now().toISOString());
  }

  recent(modules: string[], limit = 5): string[] {
    const mods = modules.filter((m) => /^M\d\d$/.test(m));
    const rows = (mods.length
      ? this.db.prepare(`SELECT kind, summary, module FROM lessons WHERE module IN (${mods.map(() => '?').join(',')}) OR module IS NULL ORDER BY id DESC LIMIT ?`).all(...mods, limit)
      : this.db.prepare('SELECT kind, summary, module FROM lessons ORDER BY id DESC LIMIT ?').all(limit)) as Array<{ kind: string; summary: string; module: string | null }>;
    return rows.map((r) => `[${r.kind}${r.module ? ` ${r.module}` : ''}] ${r.summary}`);
  }
}

/** What a finished job leaves behind in Markdown memory: a short, factual, `inferred` note. */
export async function writeJobNote(store: MemoryStore, p: { jobId: number; date: string; modules: string[]; summary: string; shas: string[]; outcome: string }): Promise<void> {
  const slug = `job-${p.jobId}`;
  await store.propose(
    {
      path: `lessons/${p.date}-${slug}.md`,
      status: 'inferred',
      source: `job ${p.jobId} (${p.shas.map((s) => s.slice(0, 7)).join(', ')})`,
      modules: p.modules,
      body: `Kết quả: ${p.outcome}\n\n${p.summary}`,
    },
    `Record lesson from job ${p.jobId}`,
  );
}
