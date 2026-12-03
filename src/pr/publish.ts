import type { Logger } from '../config/logger.js';
import type { Redactor } from '../config/redact.js';
import type { GitRunner } from '../workspace/git.js';
import { repoFullName } from '../webhook/github.js';

export class PublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishError';
  }
}

const BRANCH_RE = /^agent\/[0-9]+-[a-z0-9-]+$/;

/** Hard rule enforced in code (not by prompt): only agent/* branches, never the base branch. */
export function assertPushable(branch: string, base: string, prefix: string): void {
  if (!BRANCH_RE.test(branch) || !branch.startsWith(prefix) || branch === base || ['main', 'master'].includes(branch)) {
    throw new PublishError(`refusing to push branch "${branch}": only ${prefix}<job>-<slug> branches may be pushed`);
  }
}

export interface PrContent {
  title: string;
  body: string;
}

export interface GitHubApiOptions {
  token: string;
  baseUrl?: string; // tests point this at a local server
  redact: Redactor;
  fetchFn?: typeof fetch;
}

export class GitHubApi {
  private readonly base: string;
  private readonly f: typeof fetch;
  constructor(private readonly o: GitHubApiOptions) {
    this.base = o.baseUrl ?? 'https://api.github.com';
    this.f = o.fetchFn ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const res = await this.f(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.o.token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28', 'user-agent': 'greenhouse-mobile-agent' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as T;
    if (res.status >= 400) {
      const msg = (json as { message?: string }).message ?? 'error';
      throw new PublishError(this.o.redact(`GitHub ${method} ${path} -> ${res.status}: ${msg}`));
    }
    return { status: res.status, json };
  }

  async findOpenPr(repo: string, head: string): Promise<{ number: number; html_url: string } | undefined> {
    const owner = repo.split('/')[0]!;
    const { json } = await this.call<Array<{ number: number; html_url: string }>>('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`);
    return json[0];
  }

  async createPr(repo: string, p: { head: string; base: string; title: string; body: string; draft: boolean }): Promise<{ number: number; html_url: string }> {
    return (await this.call<{ number: number; html_url: string }>('POST', `/repos/${repo}/pulls`, p)).json;
  }

  async addLabels(repo: string, number: number, labels: string[]): Promise<void> {
    if (labels.length) await this.call('POST', `/repos/${repo}/issues/${number}/labels`, { labels });
  }
}

export interface PublishInput {
  git: GitRunner;
  mobileDir: string;
  remoteUrl: string;
  branch: string;
  baseBranch: string;
  prefix: string;
  dryRun: boolean;
  draft: boolean;
  labels: string[];
  content: PrContent;
  api?: GitHubApi; // required when dryRun is false
  logger: Logger;
}

export type PublishResult = { dryRun: true; branch: string; content: PrContent } | { dryRun: false; branch: string; prUrl: string; prNumber: number; reused: boolean };

/**
 * Push the agent branch (never forced) and open a DRAFT pull request. Idempotent: an already open PR for the
 * branch is reused, and a branch name already taken on the remote gets a -rN suffix instead of being overwritten.
 */
export async function publish(i: PublishInput): Promise<PublishResult> {
  assertPushable(i.branch, i.baseBranch, i.prefix);
  if (i.dryRun) return { dryRun: true, branch: i.branch, content: i.content };
  if (!i.api) throw new PublishError('GITHUB_TOKEN is required to open a pull request (dry_run is false)');

  const remote = (await i.git(['remote', 'get-url', 'origin'], { cwd: i.mobileDir })).trim();
  if (remote !== i.remoteUrl) throw new PublishError('origin of the job clone does not match the configured mobile repository; refusing to push');

  const repo = repoFullName(i.remoteUrl);
  let branch = i.branch;
  const existing = await i.api.findOpenPr(repo, branch);
  if (existing) return { dryRun: false, branch, prUrl: existing.html_url, prNumber: existing.number, reused: true };

  for (let n = 2; (await i.git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { cwd: i.mobileDir })).trim() !== ''; n++) {
    if (n > 9) throw new PublishError('too many existing remote branches with this name');
    const next = `${i.branch}-r${n}`;
    assertPushable(next, i.baseBranch, i.prefix);
    await i.git(['branch', '-m', branch, next], { cwd: i.mobileDir });
    branch = next;
  }
  await i.git(['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], { cwd: i.mobileDir }); // no --force, ever
  const pr = await i.api.createPr(repo, { head: branch, base: i.baseBranch, title: i.content.title, body: i.content.body, draft: i.draft });
  await i.api.addLabels(repo, pr.number, i.labels).catch((e) => i.logger.warn('could not add labels', { error: (e as Error).message }));
  return { dryRun: false, branch, prUrl: pr.html_url, prNumber: pr.number, reused: false };
}
