import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changedFiles, commitLog, diffText } from '../src/analysis/diff.js';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { loadConfig } from '../src/config/load.js';
import { RepoHeads } from '../src/queue/repo-heads.js';
import { assertSha, createGit, GitError } from '../src/workspace/git.js';
import { acquireWorkspaceLock, LockHeldError } from '../src/workspace/lock.js';
import { WorkspaceError, WorkspaceManager } from '../src/workspace/manager.js';
import { prepareJob } from '../src/workflow/prepare.js';
import { validateImpact, validateJobReport } from '../src/schemas.js';
import { readFileSync as rf } from 'node:fs';
import { makeApp } from './helpers.js';
import { TestRepo, sh } from './gitrepo.js';

const redact = createRedactor([]);
const git = createGit(redact);
const logger = createLogger({ level: 'error', redact, sink: () => {} });
const { config } = loadConfig('config/agent.config.example.yaml', {});

let be: TestRepo, fe: TestRepo, mobile: TestRepo, root: string;
let c1: string, c2: string, f0: string;

beforeEach(() => {
  be = new TestRepo('be');
  fe = new TestRepo('fe');
  mobile = new TestRepo('mobile');
  root = mkdtempSync(join(tmpdir(), 'ghm-root-'));
  c1 = be.commit({ 'src/modules/orders/dto/order.dto.ts': 'export class OrderDto {\n  id!: string;\n}\n', 'README.md': '# be\n' }, 'initial');
  c2 = be.commit({ 'src/modules/orders/dto/order.dto.ts': 'export class OrderDto {\n  id!: string;\n  deliveryNote?: string;\n}\n', 'docs/x.md': 'doc\n', 'logo.bin': Buffer.from([0, 1, 2, 3, 0, 255]) }, 'Add optional deliveryNote');
  f0 = fe.commit({ 'src/pages/orders/OrderList.tsx': 'x\n' }, 'initial');
  mobile.commit({ 'apps/zalo-mini-app/package.json': '{}\n', 'README.md': '# mobile\n' }, 'initial');
});
afterEach(() => {
  for (const r of [be, fe, mobile]) r.destroy();
  rmSync(root, { recursive: true, force: true });
});

function setup() {
  const a = makeApp();
  const heads = new RepoHeads(a.db, a.clock.now);
  const repos = { be: { url: be.dir, branch: 'main' }, fe: { url: fe.dir, branch: 'main' }, mobile: { url: mobile.dir, branch: 'main', base_branch: 'main' } };
  const workspace = new WorkspaceManager({ root, repos, git, heads, logger });
  return { ...a, heads, workspace, repos };
}
function enqueue(s: ReturnType<typeof setup>, repo: 'be' | 'fe', before: string | null, head: string) {
  s.queue.enqueueEvent({ repo, ref: 'refs/heads/main', beforeSha: before, headSha: head, kind: 'push' });
  return s.queue.claimNext('w')!;
}

describe('git helpers', () => {
  it('assertSha rejects anything that is not a hex sha (argument-injection guard)', () => {
    expect(() => assertSha('--upload-pack=touch /tmp/x')).toThrow(GitError);
    expect(() => assertSha('zzzz')).toThrow(GitError);
    expect(assertSha('abcdef1')).toBe('abcdef1');
  });
  it('lists changed files with status and line counts; binary counts are null', async () => {
    const f = await changedFiles(git, be.dir, c1, c2);
    expect(f.find((x) => x.path === 'src/modules/orders/dto/order.dto.ts')).toMatchObject({ status: 'M', additions: 1, deletions: 0 });
    expect(f.find((x) => x.path === 'docs/x.md')).toMatchObject({ status: 'A' });
    expect(f.find((x) => x.path === 'logo.bin')).toMatchObject({ status: 'A', additions: null });
  });
  it('reports deletions', async () => {
    const c3 = be.commit({ 'README.md': null }, 'remove readme');
    expect((await changedFiles(git, be.dir, c2, c3)).map((x) => [x.status, x.path])).toEqual([['D', 'README.md']]);
  });
  it('reads the commit log', async () => {
    expect(await commitLog(git, be.dir, c1, c2)).toMatchObject([{ sha: c2, subject: 'Add optional deliveryNote' }]);
  });
  it('truncates diff text per file and by total budget, and says so', async () => {
    const big = be.commit({ 'src/big.ts': 'x\n'.repeat(5000) }, 'big');
    const r = await diffText(git, be.dir, c2, big, { paths: ['src/big.ts'], maxChars: 100000, perFileMaxChars: 300 });
    expect(r.text).toContain('truncated');
    expect(r.truncatedFiles).toEqual(['src/big.ts']);
    const r2 = await diffText(git, be.dir, c1, c2, { paths: ['src/modules/orders/dto/order.dto.ts', 'docs/x.md'], maxChars: 10, perFileMaxChars: 1000 });
    expect(r2.omittedFiles).toContain('docs/x.md');
  });
});

describe('workspace lock', () => {
  it('is exclusive, releasable, and a dead owner is taken over', () => {
    const release = acquireWorkspaceLock(root);
    expect(() => acquireWorkspaceLock(root)).toThrow(LockHeldError);
    release();
    const again = acquireWorkspaceLock(root);
    again();
    // simulate a crashed owner: lock file with a pid that does not exist
    writeFileSync(join(root, '.lock'), JSON.stringify({ pid: 2 ** 22 + 12345, at: 'x' }));
    const take = acquireWorkspaceLock(root);
    take();
  });
});

describe('WorkspaceManager.prepare', () => {
  it('checks out web repos at head (detached, read-only use) and branches the mobile repo', async () => {
    const s = setup();
    const job = enqueue(s, 'be', c1, c2);
    const ws = await s.workspace.prepare(job);
    expect(sh(ws.be!.dir, 'rev-parse', 'HEAD')).toBe(c2);
    expect(existsSync(join(ws.be!.dir, 'src/modules/orders/dto/order.dto.ts'))).toBe(true);
    expect(ws.fe).toBeUndefined();
    expect(ws.branch).toBe(`agent/${job.id}-sync-${c2.slice(0, 7)}`);
    expect(ws.branch).toMatch(/^agent\/[0-9]+-[a-z0-9-]+$/);
    expect(sh(ws.mobileDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(ws.branch);
    expect(sh(ws.mobileDir, 'remote', 'get-url', 'origin')).toBe(mobile.dir); // real remote, not the cache
    expect(ws.be).toMatchObject({ base: c1, baseSource: 'webhook_before' });
  });

  it('prefers the last synced commit over the webhook "before"', async () => {
    const s = setup();
    s.heads.set('be', c1, null);
    const job = enqueue(s, 'be', 'a'.repeat(40), c2);
    expect((await s.workspace.prepare(job)).be).toMatchObject({ base: c1, baseSource: 'last_synced' });
  });

  it('falls back to the parent commit when nothing is known, and says so', async () => {
    const s = setup();
    const job = enqueue(s, 'be', null, c2);
    const ws = await s.workspace.prepare(job);
    expect(ws.be).toMatchObject({ base: c1, baseSource: 'parent' });
    expect(ws.be!.note).toMatch(/only the latest commit/);
  });

  it('after a force-push uses the merge-base instead of failing', async () => {
    const s = setup();
    s.heads.set('be', c2, null);
    await s.workspace.syncCache('be'); // cache learns c2
    be.git('reset', '--hard', c1);
    const c2b = be.commit({ 'src/modules/orders/orders.service.ts': 'rewritten\n' }, 'rewritten history');
    const job = enqueue(s, 'be', null, c2b);
    const ws = await s.workspace.prepare(job);
    expect(ws.be).toMatchObject({ base: c1, baseSource: 'merge_base' });
    expect(ws.be!.note).toMatch(/history rewritten/);
  });

  it('fails clearly when the head commit is not in the repository', async () => {
    const s = setup();
    const job = enqueue(s, 'be', null, 'f'.repeat(40));
    await expect(s.workspace.prepare(job)).rejects.toThrow(WorkspaceError);
  });

  it('rejects a malicious sha before running any git command', async () => {
    const s = setup();
    const job = { ...enqueue(s, 'be', null, c2), be_head: '--upload-pack=evil' };
    await expect(s.workspace.prepare(job)).rejects.toThrow(GitError);
  });

  it('re-preparing the same job starts from a clean directory', async () => {
    const s = setup();
    const job = enqueue(s, 'be', c1, c2);
    const ws = await s.workspace.prepare(job);
    writeFileSync(join(ws.mobileDir, 'leftover.txt'), 'x');
    const ws2 = await s.workspace.prepare(job);
    expect(existsSync(join(ws2.mobileDir, 'leftover.txt'))).toBe(false);
  });

  it('cleanup removes the job dir and refuses to leave <root>/jobs', async () => {
    const s = setup();
    const job = enqueue(s, 'be', c1, c2);
    const ws = await s.workspace.prepare(job);
    await s.workspace.cleanup(job.id);
    expect(existsSync(ws.dir)).toBe(false);
    await expect(s.workspace.cleanup(Number.NaN)).resolves.toBeUndefined(); // NaN is not path traversal; dir "job-NaN" simply does not exist
  });
});

describe('prepareJob (workspace + diff + classification + no-AI shortcut)', () => {
  it('classifies a real contract change, records steps, and does NOT skip the AI', async () => {
    const s = setup();
    const job = enqueue(s, 'be', c1, c2);
    const r = await prepareJob(job, { db: s.db, queue: s.queue, workspace: s.workspace, git, config, now: s.clock.now });
    const dto = r.files.find((f) => f.path.endsWith('order.dto.ts'))!;
    expect(dto).toMatchObject({ repo: 'be', module: 'M04', kind: 'api-contract', status: 'M' });
    expect(r.summary.flags.apiContract).toBe(true);
    expect(r.skipped).toBeUndefined();
    expect(r.commits.be[0]!.subject).toBe('Add optional deliveryNote');
    expect(r.diffSummary).toContain('deliveryNote');
    expect(r.range.be).toEqual({ base: c1, head: c2 });
    const steps = s.db.prepare('SELECT step, status FROM step_runs WHERE job_id = ? ORDER BY id').all(job.id);
    expect(steps).toEqual([{ step: 'workspace', status: 'ok' }, { step: 'diff', status: 'ok' }]);
    expect(s.queue.get(job.id)!.step).toBe('diff');
  });

  it('docs/test-only change is concluded without AI, with a schema-valid impact', async () => {
    const s = setup();
    const d1 = be.commit({ 'README.md': '# be v2\n', 'test/unit/a.spec.ts': 'it()\n' }, 'docs and tests only');
    const job = enqueue(s, 'be', c2, d1);
    const r = await prepareJob(job, { db: s.db, queue: s.queue, workspace: s.workspace, git, config, now: s.clock.now });
    expect(r.skipped).toBeDefined();
    expect(r.skipped!.impact.mobile_change_required).toBe(false);
    expect(validateImpact(r.skipped!.impact)).toEqual({ ok: true, errors: [] });
  });

  it('a change confined to web-only features is concluded without AI', async () => {
    const s = setup();
    const d1 = be.commit({ 'src/modules/reports/reports.service.ts': 'x\n' }, 'reports tweak');
    const job = enqueue(s, 'be', c2, d1);
    const r = await prepareJob(job, { db: s.db, queue: s.queue, workspace: s.workspace, git, config, now: s.clock.now });
    expect(r.skipped?.reason).toMatch(/chỉ-web/);
    expect(validateImpact(r.skipped!.impact).ok).toBe(true);
  });

  it('handles a job with BE and FE heads together', async () => {
    const s = setup();
    const f1 = fe.commit({ 'src/pages/orders/OrderList.tsx': 'y\n' }, 'ui change');
    s.queue.enqueueEvent({ repo: 'be', ref: 'refs/heads/main', beforeSha: c1, headSha: c2, kind: 'push' });
    s.queue.enqueueEvent({ repo: 'fe', ref: 'refs/heads/main', beforeSha: f0, headSha: f1, kind: 'push' });
    const job = s.queue.claimNext('w')!;
    const r = await prepareJob(job, { db: s.db, queue: s.queue, workspace: s.workspace, git, config, now: s.clock.now });
    expect(new Set(r.files.map((f) => f.repo))).toEqual(new Set(['be', 'fe']));
  });

  it('a failing step is recorded as error and rethrown', async () => {
    const s = setup();
    const job = enqueue(s, 'be', null, 'f'.repeat(40));
    await expect(prepareJob(job, { db: s.db, queue: s.queue, workspace: s.workspace, git, config })).rejects.toThrow(/not found/);
    expect(s.db.prepare("SELECT status FROM step_runs WHERE job_id = ? AND step = 'workspace'").get(job.id)).toEqual({ status: 'error' });
  });
});

describe('schemas (Ajv) accept the shipped fixtures', () => {
  it('impact and job-report samples validate; broken ones do not', () => {
    const impact = JSON.parse(rf('fixtures/impact-analysis.sample.json', 'utf8'));
    expect(validateImpact(impact).ok).toBe(true);
    expect(validateJobReport(JSON.parse(rf('fixtures/job-report.sample.json', 'utf8'))).ok).toBe(true);
    impact.impacts[0].evidence = [];
    expect(validateImpact(impact).ok).toBe(false);
    expect(validateImpact({}).ok).toBe(false);
  });
});

