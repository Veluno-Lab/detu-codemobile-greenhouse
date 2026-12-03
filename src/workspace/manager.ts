import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { Logger } from '../config/logger.js';
import type { RepoHeads } from '../queue/repo-heads.js';
import type { JobRow } from '../queue/queue.js';
import { EMPTY_TREE, assertSha, type GitError, type GitRunner } from './git.js';

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export interface RepoSpec {
  url: string;
  branch: string;
  base_branch?: string;
}
export type WorkspaceRepos = { be: RepoSpec; fe: RepoSpec; mobile: RepoSpec };
export type RepoKey = 'be' | 'fe' | 'mobile';

export interface PreparedWebRepo {
  key: 'be' | 'fe';
  dir: string;
  base: string | null; // null only for a repository's very first commit (diff against the empty tree)
  head: string;
  baseSource: 'last_synced' | 'webhook_before' | 'parent' | 'merge_base' | 'root';
  note?: string;
}

export interface PreparedWorkspace {
  dir: string;
  be?: PreparedWebRepo;
  fe?: PreparedWebRepo;
  mobileDir: string;
  branch: string;
}

export interface WorkspaceDeps {
  root: string;
  repos: WorkspaceRepos;
  git: GitRunner;
  heads: RepoHeads;
  logger: Logger;
}

export class WorkspaceManager {
  constructor(private readonly d: WorkspaceDeps) {}

  private cacheDir(key: RepoKey): string {
    return join(resolve(this.d.root), 'cache', `${key}.git`);
  }
  jobDir(jobId: number): string {
    return join(resolve(this.d.root), 'jobs', `job-${Number(jobId)}`);
  }

  /** Bare cache of the tracked branch: clone once, then fetch. Safe to call repeatedly. */
  async syncCache(key: RepoKey): Promise<string> {
    const spec = this.d.repos[key];
    const branch = key === 'mobile' ? (spec.base_branch ?? spec.branch) : spec.branch;
    const cache = this.cacheDir(key);
    if (!existsSync(cache)) {
      await mkdir(join(resolve(this.d.root), 'cache'), { recursive: true });
      await this.d.git(['clone', '--bare', '--single-branch', '--branch', branch, '--', spec.url, cache]);
    } else {
      await this.d.git(['fetch', '--prune', 'origin', `+refs/heads/${branch}:refs/heads/${branch}`], { gitDir: cache });
    }
    return cache;
  }

  async hasCommit(cache: string, sha: string): Promise<boolean> {
    try {
      await this.d.git(['cat-file', '-e', `${assertSha(sha)}^{commit}`], { gitDir: cache });
      return true;
    } catch {
      return false;
    }
  }

  private async isAncestor(cache: string, a: string, b: string): Promise<boolean> {
    try {
      await this.d.git(['merge-base', '--is-ancestor', a, b], { gitDir: cache });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The diff base. Preference: last commit we really synced (robust when webhooks are batched, lost or
   * reordered) > the webhook's `before` > the head's parent. A base that is not an ancestor of head
   * (force-push) is replaced by the merge-base, and the note says so.
   */
  async resolveBase(key: 'be' | 'fe', cache: string, head: string, webhookBase: string | null): Promise<Pick<PreparedWebRepo, 'base' | 'baseSource' | 'note'>> {
    const candidates: Array<{ sha: string | null | undefined; source: PreparedWebRepo['baseSource'] }> = [
      { sha: this.d.heads.get(key), source: 'last_synced' },
      { sha: webhookBase, source: 'webhook_before' },
    ];
    for (const c of candidates) {
      if (!c.sha || !(await this.hasCommit(cache, c.sha))) continue;
      if (await this.isAncestor(cache, c.sha, head)) return { base: c.sha, baseSource: c.source };
      const mb = (await this.d.git(['merge-base', c.sha, head], { gitDir: cache, allowFail: true })).trim();
      if (mb) return { base: mb, baseSource: 'merge_base', note: `history rewritten: ${c.sha.slice(0, 7)} is not an ancestor of ${head.slice(0, 7)}; using merge-base` };
    }
    const parent = (await this.d.git(['rev-parse', '--verify', '--quiet', `${head}^`], { gitDir: cache, allowFail: true })).trim();
    if (parent) {
      return { base: parent, baseSource: 'parent', note: 'no previous synced commit known: only the latest commit is analysed (initial full sync is out of scope)' };
    }
    return { base: null, baseSource: 'root', note: 'repository root commit' };
  }

  /**
   * Fresh per-job directory: read-only checkouts of the web repos at their head SHAs and a clone of the
   * mobile repo on a new `agent/<job>-sync-<sha>` branch. The caller must hold the workspace lock.
   */
  async prepare(job: JobRow): Promise<PreparedWorkspace> {
    const dir = this.jobDir(job.id);
    await this.cleanup(job.id);
    await mkdir(dir, { recursive: true });
    const out: PreparedWorkspace = { dir, mobileDir: join(dir, 'mobile'), branch: '' };

    for (const key of ['be', 'fe'] as const) {
      const head = job[`${key}_head`];
      if (!head) continue;
      assertSha(head);
      const cache = await this.syncCache(key);
      if (!(await this.hasCommit(cache, head))) {
        throw new WorkspaceError(`commit ${head.slice(0, 12)} not found in ${key} after fetch (force-push or wrong branch?)`);
      }
      const resolved = await this.resolveBase(key, cache, head, job[`${key}_base`]);
      const wd = join(dir, `web-${key}`);
      await this.d.git(['clone', '--no-checkout', '--', cache, wd]);
      await this.d.git(['checkout', '--detach', head], { cwd: wd });
      out[key] = { key, dir: wd, head, ...resolved };
    }
    if (!out.be && !out.fe) throw new WorkspaceError(`job ${job.id} has no web commit to sync`);

    const mobile = this.d.repos.mobile;
    const mobileBranch = mobile.base_branch ?? mobile.branch;
    const mcache = await this.syncCache('mobile');
    await this.d.git(['clone', '--branch', mobileBranch, '--', mcache, out.mobileDir]);
    // Push target is the real remote, never the local cache (the engine, not Claude, pushes - M6).
    await this.d.git(['remote', 'set-url', 'origin', mobile.url], { cwd: out.mobileDir });
    const tag = (out.be?.head ?? out.fe!.head).slice(0, 7);
    out.branch = `agent/${job.id}-sync-${tag}`;
    await this.d.git(['checkout', '-b', out.branch], { cwd: out.mobileDir });
    this.d.logger.info('workspace prepared', { jobId: job.id, branch: out.branch, be: out.be?.baseSource, fe: out.fe?.baseSource });
    return out;
  }

  /** Fresh read-only checkouts of the tracked branch heads (memory bootstrap, no job needed). */
  async checkoutHeads(dest: string): Promise<{ be: string; fe: string; mobile: string }> {
    const root = resolve(dest);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    const out = { be: join(root, 'web-be'), fe: join(root, 'web-fe'), mobile: join(root, 'mobile') };
    for (const key of ['be', 'fe', 'mobile'] as const) {
      const spec = this.d.repos[key];
      const cache = await this.syncCache(key);
      await this.d.git(['clone', '--branch', key === 'mobile' ? (spec.base_branch ?? spec.branch) : spec.branch, '--', cache, out[key]]);
    }
    return out;
  }

  /** Remove a job directory. Refuses anything outside <root>/jobs. */
  async cleanup(jobId: number): Promise<void> {
    const dir = this.jobDir(jobId);
    const jobsRoot = join(resolve(this.d.root), 'jobs') + sep;
    if (!dir.startsWith(jobsRoot)) throw new WorkspaceError(`refusing to remove ${dir}`);
    await rm(dir, { recursive: true, force: true });
  }
}

export type { GitError };
export { EMPTY_TREE };
