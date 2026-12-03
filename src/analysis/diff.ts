import { assertSha, type GitRunner } from '../workspace/git.js';

export interface ChangedFile {
  status: 'A' | 'M' | 'D' | 'T';
  path: string;
  additions: number | null; // null = binary
  deletions: number | null;
}

/** Files changed between two commits (renames are reported as delete + add so paths stay simple). */
export async function changedFiles(git: GitRunner, dir: string, base: string, head: string): Promise<ChangedFile[]> {
  assertSha(base);
  assertSha(head);
  const names = await git(['diff', '--name-status', '--no-renames', '-z', base, head], { cwd: dir });
  const nums = await git(['diff', '--numstat', '--no-renames', '-z', base, head], { cwd: dir });

  const counts = new Map<string, { a: number | null; d: number | null }>();
  for (const rec of nums.split('\0').filter(Boolean)) {
    const [a, d, ...rest] = rec.split('\t');
    const path = rest.join('\t');
    counts.set(path, { a: a === '-' ? null : Number(a), d: d === '-' ? null : Number(d) });
  }

  const tokens = names.split('\0').filter((t) => t !== '');
  const out: ChangedFile[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i]!.charAt(0) as ChangedFile['status'];
    const path = tokens[i + 1]!;
    const c = counts.get(path);
    out.push({ status, path, additions: c?.a ?? null, deletions: c?.d ?? null });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

export interface CommitInfo {
  sha: string;
  author: string;
  subject: string;
}

export async function commitLog(git: GitRunner, dir: string, base: string, head: string, max = 50): Promise<CommitInfo[]> {
  assertSha(base);
  assertSha(head);
  const out = await git(['log', `--max-count=${max}`, '--format=%H%x1f%an%x1f%s%x1e', `${base}..${head}`], { cwd: dir });
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', author = '', subject = ''] = r.split('\x1f');
      return { sha, author, subject };
    });
}

export interface DiffTextOptions {
  paths: string[]; // in priority order
  maxChars: number; // total budget
  perFileMaxChars: number;
}

/**
 * Patch text for prompts, most important files first, with explicit truncation markers.
 * The caller must present this to the model as DATA (see runtime/prompts/01-analyze.md).
 */
export async function diffText(git: GitRunner, dir: string, base: string, head: string, o: DiffTextOptions): Promise<{ text: string; truncatedFiles: string[]; omittedFiles: string[] }> {
  assertSha(base);
  assertSha(head);
  let used = 0;
  const parts: string[] = [];
  const truncatedFiles: string[] = [];
  const omittedFiles: string[] = [];
  for (const path of o.paths) {
    if (used >= o.maxChars) { omittedFiles.push(path); continue; }
    let patch = await git(['diff', '--unified=3', '--no-renames', base, head, '--', path], { cwd: dir });
    const budget = Math.min(o.perFileMaxChars, o.maxChars - used);
    if (patch.length > budget) {
      patch = patch.slice(0, budget) + `\n[... truncated: ${patch.length - budget} more characters of this file's diff ...]\n`;
      truncatedFiles.push(path);
    }
    parts.push(`### ${path}\n${patch}`);
    used += patch.length;
  }
  return { text: parts.join('\n'), truncatedFiles, omittedFiles };
}
