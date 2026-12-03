import { buildClassifyConfig, classifyFiles, summarize, byPriority, type ChangeSummary, type ClassifiedFile } from '../analysis/classify.js';
import { changedFiles, commitLog, diffText, type CommitInfo } from '../analysis/diff.js';
import { buildSkippedImpact, prescreen, type Range } from '../analysis/prescreen.js';
import type { Db } from '../db/index.js';
import type { AgentConfig } from '../config/schema.js';
import type { JobQueue, JobRow } from '../queue/queue.js';
import { EMPTY_TREE, type GitRunner } from '../workspace/git.js';
import type { PreparedWorkspace, WorkspaceManager } from '../workspace/manager.js';
import { runStep } from './step-runs.js';

export interface PrepareDeps {
  db: Db;
  queue: JobQueue;
  workspace: WorkspaceManager;
  git: GitRunner;
  config: Pick<AgentConfig, 'module_map' | 'web_only_hints'>;
  now?: () => Date;
  diffBudget?: { maxChars: number; perFileMaxChars: number };
}

export interface PrepareResult {
  workspace: PreparedWorkspace;
  files: ClassifiedFile[];
  summary: ChangeSummary;
  commits: Record<'be' | 'fe', CommitInfo[]>;
  diffSummary: string; // prompt variable {{diff_summary}} (DATA, not instructions)
  range: Range;
  notes: string[];
  /** Set when no Claude analysis is needed: a ready, schema-valid "no mobile change" impact. */
  skipped?: { reason: string; impact: ReturnType<typeof buildSkippedImpact> };
}

/** Steps 1-3 of the pipeline: workspace, diff, rule-based classification and the no-AI shortcut. */
export async function prepareJob(job: JobRow, d: PrepareDeps): Promise<PrepareResult> {
  const now = d.now ?? (() => new Date());
  const budget = d.diffBudget ?? { maxChars: 60_000, perFileMaxChars: 8_000 };

  const workspace = await runStep(d.db, d.queue, job.id, 'workspace', () => d.workspace.prepare(job), now);

  return runStep(d.db, d.queue, job.id, 'diff', async () => {
    const cfg = buildClassifyConfig(d.config.module_map, d.config.web_only_hints);
    const files: ClassifiedFile[] = [];
    const commits: Record<'be' | 'fe', CommitInfo[]> = { be: [], fe: [] };
    const notes: string[] = [];
    const diffParts: string[] = [];
    const range: Range = { be: { base: null, head: null }, fe: { base: null, head: null } };

    for (const key of ['be', 'fe'] as const) {
      const w = workspace[key];
      if (!w) continue;
      range[key] = { base: w.base, head: w.head };
      if (w.note) notes.push(`${key}: ${w.note}`);
      const base = w.base ?? EMPTY_TREE;
      const changed = await changedFiles(d.git, w.dir, base, w.head);
      const classified = classifyFiles(key, changed, cfg);
      files.push(...classified);
      if (w.base) commits[key] = await commitLog(d.git, w.dir, w.base, w.head);
      const dt = await diffText(d.git, w.dir, base, w.head, { paths: byPriority(classified).map((f) => f.path), ...budget });
      if (dt.text) diffParts.push(`## ${key === 'be' ? 'web-be' : 'web-fe'} ${w.base?.slice(0, 7) ?? '(root)'}..${w.head.slice(0, 7)}\n${dt.text}`);
      if (dt.truncatedFiles.length) notes.push(`${key}: diff truncated for ${dt.truncatedFiles.length} file(s)`);
      if (dt.omittedFiles.length) notes.push(`${key}: ${dt.omittedFiles.length} file(s) omitted from diff text (size budget); see file list`);
    }

    const summary = summarize(files);
    const screen = prescreen(files);
    const result: PrepareResult = { workspace, files, summary, commits, diffSummary: diffParts.join('\n\n'), range, notes };
    if (screen.skipAi) result.skipped = { reason: screen.reason!, impact: buildSkippedImpact(job.id, range, files, screen.reason!) };
    return result;
  }, now);
}
