import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load.js';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { EngineUnavailableError, type EngineRequest, type EngineResult } from '../src/engine/runner.js';
import { assertPushable, GitHubApi, publish, PublishError } from '../src/pr/publish.js';
import { createGit } from '../src/workspace/git.js';
import { CodingError, guardAndCommit, installDeps, platformState, runCoder, type CodingDeps } from '../src/workflow/coding.js';
import type { PrepareResult } from '../src/workflow/prepare.js';
import { TestRepo, sh } from './gitrepo.js';

const redact = createRedactor([]);
const git = createGit(redact);
const logger = createLogger({ level: 'error', redact, sink: () => {} });
const { config } = loadConfig('config/agent.config.example.yaml', {});
const ALLOWED = config.github.pr.allowed_paths;
const AUTHOR = config.github.pr.commit_author;

let remote: TestRepo, clone: string, root: string;
beforeEach(() => {
  remote = new TestRepo('mobile');
  remote.commit({ 'apps/zalo-mini-app/src/a.ts': 'export const a = 1;\n', 'apps/zalo-mini-app/test/a.spec.ts': 'it("x")\n', 'apps/zalo-mini-app/package.json': '{}\n', 'README.md': '# m\n' }, 'initial');
  root = mkdtempSync(join(tmpdir(), 'ghm-cd-'));
  clone = join(root, 'mobile');
  execFileSync('git', ['clone', '-q', remote.dir, clone]);
  sh(clone, 'checkout', '-q', '-b', 'agent/1-sync-abc1234');
});
afterEach(() => { remote.destroy(); rmSync(root, { recursive: true, force: true }); });
const guard = (msg = 'Sync zalo') => guardAndCommit({ git, mobileDir: clone, allowedPaths: ALLOWED, message: msg, author: AUTHOR });

describe('platformState', () => {
  it('zalo is always ready; native follows the config and the repo', () => {
    expect(platformState(config, clone, 'zalo')).toMatchObject({ state: 'ready' });
    expect(platformState(config, clone, 'native').state).toBe('disabled');
    const on = { workflow: { ...config.workflow, platforms: { ...config.workflow.platforms, native: { enabled: true, path: 'apps/mobile' } } } };
    expect(platformState(on, clone, 'native').state).toBe('not_initialized');
    mkdirSync(join(clone, 'apps/mobile'), { recursive: true });
    writeFileSync(join(clone, 'apps/mobile/package.json'), '{}');
    expect(platformState(on, clone, 'native').state).toBe('ready');
  });
});

describe('guardAndCommit', () => {
  it('commits in-scope edits with the agent identity', async () => {
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/a.ts'), 'export const a = 2;\n');
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/new.ts'), 'export const n = 1;\n');
    const r = await guard('Sync zalo-mini-app');
    expect(r.committed).toBe(true);
    expect(r.files.sort()).toEqual(['apps/zalo-mini-app/src/a.ts', 'apps/zalo-mini-app/src/new.ts']);
    expect(sh(clone, 'log', '-1', '--format=%an|%s')).toBe('GreenHouse Mobile Agent|Sync zalo-mini-app');
    expect(sh(clone, 'status', '--porcelain')).toBe('');
  });

  it('reverts edits outside the allowed paths and says which', async () => {
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/a.ts'), 'export const a = 3;\n');
    writeFileSync(join(clone, 'README.md'), 'hacked\n');
    writeFileSync(join(clone, 'evil.sh'), 'rm -rf /\n');
    const r = await guard();
    expect(r.outOfScope.sort()).toEqual(['README.md', 'evil.sh']);
    expect(readFileSync(join(clone, 'README.md'), 'utf8')).toBe('# m\n');
    expect(existsSync(join(clone, 'evil.sh'))).toBe(false);
    expect(r.files).toEqual(['apps/zalo-mini-app/src/a.ts']);
  });

  it('restores a deleted test instead of letting the job go green by removing it', async () => {
    rmSync(join(clone, 'apps/zalo-mini-app/test/a.spec.ts'));
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/a.ts'), 'export const a = 4;\n');
    const r = await guard();
    expect(r.deletedTests).toEqual(['apps/zalo-mini-app/test/a.spec.ts']);
    expect(existsSync(join(clone, 'apps/zalo-mini-app/test/a.spec.ts'))).toBe(true);
  });

  it('never commits a .env file, even inside an allowed directory', async () => {
    writeFileSync(join(clone, 'apps/zalo-mini-app/.env'), 'X=1\n');
    writeFileSync(join(clone, 'apps/zalo-mini-app/.env.example'), 'X=\n');
    const r = await guard();
    expect(r.outOfScope).toEqual(['apps/zalo-mini-app/.env']);
    expect(r.files).toEqual(['apps/zalo-mini-app/.env.example']);
  });

  it('blocks the whole commit when the diff contains something that looks like a secret', async () => {
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/a.ts'), 'export const t = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\n');
    const r = await guard();
    expect(r.committed).toBe(false);
    expect(r.secretHits).toHaveLength(1);
    expect(sh(clone, 'log', '--oneline').split('\n')).toHaveLength(1); // still just the initial commit
    expect(sh(clone, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('build-generated files are restored, not committed, and are not reported as violations', async () => {
    mkdirSync(join(clone, 'apps/zalo-mini-app'), { recursive: true });
    writeFileSync(join(clone, 'apps/zalo-mini-app/app-config.json'), '{"v":1}\n');
    sh(clone, 'add', '-A'); sh(clone, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'add generated');
    writeFileSync(join(clone, 'apps/zalo-mini-app/app-config.json'), '{"v":2}\n'); // what `npm run build` does
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/a.ts'), 'export const a = 7;\n');
    const r = await guardAndCommit({ git, mobileDir: clone, allowedPaths: ALLOWED, generatedPaths: ['apps/zalo-mini-app/app-config.json'], message: 'm', author: AUTHOR });
    expect(r.files).toEqual(['apps/zalo-mini-app/src/a.ts']);
    expect(r.generatedRestored).toEqual(['apps/zalo-mini-app/app-config.json']);
    expect(r.outOfScope).toEqual([]);
    expect(readFileSync(join(clone, 'apps/zalo-mini-app/app-config.json'), 'utf8')).toBe('{"v":1}\n');
  });

  it('flags dependency file changes; no changes means no commit', async () => {
    expect((await guard()).committed).toBe(false);
    writeFileSync(join(clone, 'apps/zalo-mini-app/package.json'), '{"dependencies":{"x":"1"}}\n');
    const r = await guard();
    expect(r.dependencyFilesChanged).toEqual(['apps/zalo-mini-app/package.json']);
  });
});

const ok = (text: string): EngineResult => ({ ok: true, classification: { kind: 'none' }, text, permissionDenials: [], meta: { costUsd: 0.2, turns: 7 }, raw: { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, durationMs: 1 } });
const mkPrep = () => ({ workspace: { mobileDir: clone, be: { dir: '/b' }, fe: undefined }, range: { be: { base: 'a'.repeat(40), head: 'b'.repeat(40) }, fe: { base: null, head: null } } }) as unknown as PrepareResult;
const job = { id: 5 } as never;
const cdeps = (run: CodingDeps['runEngine']): CodingDeps => ({ runEngine: run, git, config, runtimeDir: join(process.cwd(), 'runtime'), jobDataDir: join(root, 'jd'), logger, redact, memoryNotes: '(none)', secrets: {} });

describe('runCoder', () => {
  const reqs: EngineRequest[] = [];
  it('runs zalo-coder with edit permission but no git write/push tools', async () => {
    const reply = JSON.stringify({ changed_files: ['apps/zalo-mini-app/src/a.ts'], summary: 'Thêm ô ghi chú', build: { typecheck: 'pass', build: 'pass' }, open_questions: [] });
    const r = await runCoder('zalo', job, mkPrep(), { impacts: [] }, cdeps(async (q) => { reqs.push(q); return ok(reply); }));
    expect(r.reply.summary).toBe('Thêm ô ghi chú');
    expect(reqs[0]).toMatchObject({ agent: 'zalo-coder', permissionMode: 'acceptEdits', step: 'code-zalo' });
    expect(reqs[0]!.disallowedTools).toEqual(expect.arrayContaining(['Bash(git push*)', 'Bash(git commit*)']));
    expect(reqs[0]!.allowedTools).not.toContain('Bash');
    expect(reqs[0]!.prompt).toContain('apps/zalo-mini-app');
  });
  it('keeps the on-disk edits when only the closing JSON is missing', async () => {
    let calls = 0;
    const r = await runCoder('zalo', job, mkPrep(), {}, cdeps(async () => { calls++; return ok('xong rồi'); }));
    expect(calls).toBe(1 + config.claude.retry.bad_output);
    expect(r.reply.summary).toMatch(/theo diff thực tế/);
  });
  it('turns an engine failure into CodingError and lets "Claude unavailable" through', async () => {
    const failing = async (): Promise<EngineResult> => ({ ...ok(''), ok: false, failure: 'max_turns', classification: { kind: 'max_turns', message: 'quá số lượt' } });
    await expect(runCoder('zalo', job, mkPrep(), {}, cdeps(failing))).rejects.toThrow(CodingError);
    const boom = async (): Promise<EngineResult> => { throw new EngineUnavailableError({ kind: 'auth_failed', message: 'x' }, 'code-zalo'); };
    await expect(runCoder('zalo', job, mkPrep(), {}, cdeps(boom))).rejects.toBeInstanceOf(EngineUnavailableError);
  });
});

describe('installDeps', () => {
  it('runs npm ci in the app directory (real npm, empty lockfile)', async () => {
    const app = join(root, 'app');
    mkdirSync(app);
    writeFileSync(join(app, 'package.json'), '{"name":"x","version":"1.0.0","lockfileVersion":3}');
    writeFileSync(join(app, 'package-lock.json'), '{"name":"x","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"x","version":"1.0.0"}}}');
    expect((await installDeps(app, { secrets: {}, logger })).ok).toBe(true);
    expect((await installDeps(join(root, 'missing'), { secrets: {}, logger })).ok).toBe(false);
  });
});

// ---- publishing: a local bare repository stands in for GitHub's git side, a local HTTP server for its REST API ----
describe('publish', () => {
  let bare: string, api: GitHubApi, server: Server, calls: Array<{ method: string; url: string; body: unknown }>, openPrs: Array<{ number: number; html_url: string }>, base: string;
  beforeEach(async () => {
    calls = []; openPrs = [];
    bare = join(root, 'owner', 'mobile.git');
    mkdirSync(join(root, 'owner'), { recursive: true });
    execFileSync('git', ['clone', '-q', '--bare', remote.dir, bare]);
    sh(clone, 'remote', 'set-url', 'origin', bare);
    writeFileSync(join(clone, 'apps/zalo-mini-app/src/a.ts'), 'export const a = 9;\n');
    await guard('Sync');
    server = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        calls.push({ method: req.method!, url: req.url!, body: b ? JSON.parse(b) : undefined });
        res.setHeader('content-type', 'application/json');
        if (req.method === 'GET') return res.end(JSON.stringify(openPrs));
        if (req.url!.endsWith('/pulls')) { res.statusCode = 201; return res.end(JSON.stringify({ number: 42, html_url: 'https://example.invalid/pr/42' })); }
        res.end('[]');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    api = new GitHubApi({ token: 'test-token-value', baseUrl: base, redact });
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));
  const input = (over: Partial<Parameters<typeof publish>[0]> = {}) => ({ git, mobileDir: clone, remoteUrl: bare, branch: 'agent/1-sync-abc1234', baseBranch: 'main', prefix: 'agent/', dryRun: false, draft: true, labels: ['agent-generated'], content: { title: 'T', body: 'B' }, api, logger, ...over });

  it('assertPushable allows only agent/<job>-<slug>', () => {
    expect(() => assertPushable('agent/1-sync-abc', 'main', 'agent/')).not.toThrow();
    for (const b of ['main', 'master', 'feature/x', 'agent/x', 'agent/1-sync-abc;rm', 'agent/../main', 'AGENT/1-x']) expect(() => assertPushable(b, 'main', 'agent/')).toThrow(PublishError);
  });

  it('dry run pushes nothing and calls no API', async () => {
    const r = await publish(input({ dryRun: true, api: undefined }));
    expect(r).toMatchObject({ dryRun: true });
    expect(calls).toHaveLength(0);
    expect(sh(bare, 'branch', '--list', 'agent/*')).toBe('');
  });

  it('pushes the branch (not main) and opens a DRAFT PR with labels', async () => {
    const r = await publish(input());
    expect(r).toMatchObject({ dryRun: false, prUrl: 'https://example.invalid/pr/42', reused: false });
    expect(sh(bare, 'branch', '--list', 'agent/*')).toContain('agent/1-sync-abc1234');
    expect(sh(bare, 'rev-parse', 'main')).toBe(remote.git('rev-parse', 'HEAD')); // main untouched
    const create = calls.find((c) => c.method === 'POST' && c.url.endsWith('/pulls'))!;
    expect(create.body).toMatchObject({ head: 'agent/1-sync-abc1234', base: 'main', draft: true, title: 'T' });
    expect(calls.some((c) => c.url.includes('/labels'))).toBe(true);
  });

  it('is idempotent: an open PR for the branch is reused and nothing is pushed again', async () => {
    openPrs = [{ number: 7, html_url: 'https://example.invalid/pr/7' }];
    const r = await publish(input());
    expect(r).toMatchObject({ prUrl: 'https://example.invalid/pr/7', reused: true });
    expect(sh(bare, 'branch', '--list', 'agent/*')).toBe('');
  });

  it('never overwrites an existing remote branch: renames to -r2', async () => {
    sh(bare, 'branch', 'agent/1-sync-abc1234', 'main');
    const r = await publish(input());
    expect(r).toMatchObject({ dryRun: false, branch: 'agent/1-sync-abc1234-r2' });
    expect(sh(bare, 'rev-parse', 'agent/1-sync-abc1234')).toBe(remote.git('rev-parse', 'HEAD')); // the old one is untouched
  });

  it('refuses when origin is not the configured repository, or the branch is main', async () => {
    await expect(publish(input({ remoteUrl: '/somewhere/else.git' }))).rejects.toThrow(/does not match/);
    await expect(publish(input({ branch: 'main' }))).rejects.toThrow(PublishError);
    await expect(publish(input({ api: undefined }))).rejects.toThrow(/GITHUB_TOKEN/);
  });

  it('API errors never contain the token', async () => {
    const bad = new GitHubApi({ token: 'test-token-value', baseUrl: base, redact: createRedactor(['test-token-value']), fetchFn: (async () => new Response(JSON.stringify({ message: 'Bad credentials test-token-value' }), { status: 401 })) as typeof fetch });
    await expect(bad.findOpenPr('o/r', 'agent/1-x')).rejects.toThrow(/401/);
    await bad.findOpenPr('o/r', 'agent/1-x').catch((e: Error) => expect(e.message).not.toContain('test-token-value'));
  });
});
