import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load.js';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { EngineUnavailableError, type EngineRequest, type EngineResult } from '../src/engine/runner.js';
import { Lessons } from '../src/memory/lessons.js';
import { MemoryStore } from '../src/memory/store.js';
import type { Photo } from '../src/notify/telegram.js';
import type { PublishResult } from '../src/pr/publish.js';
import { RepoHeads } from '../src/queue/repo-heads.js';
import { createGit } from '../src/workspace/git.js';
import { WorkspaceManager } from '../src/workspace/manager.js';
import { createPipeline, JobTimeoutError, type PipelineDeps } from '../src/workflow/pipeline.js';
import type { TestOutcome } from '../src/testing/suite.js';
import { validateJobReport } from '../src/schemas.js';
import { FakeNotifier, makeApp } from './helpers.js';
import { TestRepo, sh } from './gitrepo.js';

const redact = createRedactor([]);
const git = createGit(redact);
const logger = createLogger({ level: 'error', redact, sink: () => {} });
const baseConfig = loadConfig('config/agent.config.example.yaml', {}).config;

class PhotoNotifier extends FakeNotifier {
  photos: Photo[] = [];
  async sendPhotos(p: Photo[]): Promise<void> { this.photos.push(...p); }
}

const ok = (text: string): EngineResult => ({ ok: true, classification: { kind: 'none' }, text, permissionDenials: [], meta: { costUsd: 0.1, turns: 3 }, raw: { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, durationMs: 1 } });
const impactJson = (over: { ui?: boolean; yes?: boolean; unsure?: boolean; native?: boolean } = {}): string => {
  const impacts: unknown[] = [];
  if (over.yes !== false) impacts.push({ module: 'M04', web_change: 'Thêm ghi chú giao hàng', mobile_impact: 'yes', platforms: over.native ? ['zalo', 'native'] : ['zalo'], action: 'Thêm ô ghi chú vào form tạo đơn', ui_change: over.ui ?? true, confidence: 'inferred', evidence: ['web-be: src/modules/orders/dto/order.dto.ts', 'mobile: apps/zalo-mini-app/src/pages/dealer/x.tsx'] });
  if (over.unsure) impacts.push({ module: 'M11', web_change: 'đổi tiêu đề', mobile_impact: 'unsure', platforms: ['zalo'], action: 'chờ xác nhận', confidence: 'needs-human', evidence: ['web-fe: src/lib/format.ts'] });
  return JSON.stringify({ job_id: 1, range: { be: { base: null, head: null }, fe: { base: null, head: null } }, summary: 'Thêm ghi chú giao hàng', mobile_change_required: false, changes: [], impacts, needs_human: over.unsure ? [{ question: 'Có đổi tiêu đề đơn không?', reason: 'chưa rõ' }] : [] });
};
const pass = (name: string, required = true): TestOutcome => ({ name, kind: 'real', result: 'pass', required });
const fail = (name: string): TestOutcome => ({ name, kind: 'real', result: 'fail', required: true, note: 'mã thoát 2', outputTail: 'TS2345: boom' });

let be: TestRepo, fe: TestRepo, mobile: TestRepo, root: string, dataDir: string, c1: string;
beforeEach(() => {
  be = new TestRepo('be'); fe = new TestRepo('fe'); mobile = new TestRepo('mobile');
  root = mkdtempSync(join(tmpdir(), 'ghm-pl-')); dataDir = mkdtempSync(join(tmpdir(), 'ghm-pl-data-'));
  c1 = be.commit({ 'src/modules/orders/dto/order.dto.ts': 'export class OrderDto {\n  id!: string;\n}\n', 'README.md': '# be\n' }, 'initial');
  fe.commit({ 'src/pages/orders/OrderList.tsx': 'x\n' }, 'initial');
  mobile.commit({ 'apps/zalo-mini-app/package.json': '{}\n', 'apps/zalo-mini-app/src/pages/dealer/x.tsx': 'export const X = 1;\n', 'apps/zalo-mini-app/test/x.spec.ts': 'it("x")\n', 'README.md': '# mobile\n' }, 'initial');
});
afterEach(() => { for (const r of [be, fe, mobile]) r.destroy(); rmSync(root, { recursive: true, force: true }); rmSync(dataDir, { recursive: true, force: true }); });

interface Scenario {
  headFiles?: Record<string, string | null>;
  impact?: string;
  claudeEdit?: (cwd: string, step: string) => void;
  suite?: (n: number) => TestOutcome[];
  dryRun?: boolean;
  native?: boolean;
  engineError?: { step: string; err: Error };
  publish?: (input: unknown) => PublishResult;
  clockJump?: boolean;
  shots?: 'changed' | 'none';
}

async function run(s: Scenario = {}) {
  const a = makeApp();
  const notifier = new PhotoNotifier();
  const cfg = structuredClone(baseConfig);
  cfg.github.pr.dry_run = s.dryRun ?? false;
  cfg.workflow.platforms.native.enabled = s.native ?? false;
  if (s.clockJump) cfg.workflow.job_timeout_minutes = 1;
  const memory = new MemoryStore({ dir: join(dataDir, 'memory'), seedDir: join(process.cwd(), 'memory'), git, redact });
  const heads = new RepoHeads(a.db, a.clock.now);
  const workspace = new WorkspaceManager({ root, git, heads, logger, repos: { be: { url: be.dir, branch: 'main' }, fe: { url: fe.dir, branch: 'main' }, mobile: { url: mobile.dir, branch: 'main', base_branch: 'main' } } });
  const head = be.commit(s.headFiles ?? { 'src/modules/orders/dto/order.dto.ts': 'export class OrderDto {\n  id!: string;\n  note?: string;\n}\n' }, 'Add note');
  a.queue.enqueueEvent({ repo: 'be', ref: 'refs/heads/main', beforeSha: c1, headSha: head, kind: 'push' });
  const job = a.queue.claimNext('w')!;
  const calls: EngineRequest[] = [];
  let suiteRuns = 0;
  const published: unknown[] = [];
  const snaps: Array<{ log: string; stat: string; readme: string; specExists: boolean }> = [];
  let ticks = 0;
  const deps: PipelineDeps = {
    db: a.db, queue: a.queue, config: cfg, secrets: {}, logger, redact, memory, lessons: new Lessons(a.db), heads, workspace, git, notifier,
    runtimeDir: join(process.cwd(), 'runtime'), schemaDir: join(process.cwd(), 'schemas'), dataDir,
    now: s.clockJump ? () => new Date(a.clock.t.getTime() + 10 * 60_000 * ticks++) : a.clock.now,
    runEngine: async (req) => {
      calls.push(req);
      if (s.engineError?.step === req.step) throw s.engineError.err;
      if (req.step === 'analyze') return ok(s.impact ?? impactJson());
      if (req.step === 'code-zalo' || req.step === 'code-native' || req.step === 'diagnose') {
        (s.claudeEdit ?? ((cwd: string) => writeFileSync(join(cwd, 'apps/zalo-mini-app/src/pages/dealer/x.tsx', ''), 'export const X = 2; // ô ghi chú\n')))(req.cwd, req.step);
        return ok(JSON.stringify({ changed_files: ['apps/zalo-mini-app/src/pages/dealer/x.tsx'], summary: 'Thêm ô ghi chú giao hàng vào form tạo đơn', build: { typecheck: 'pass', build: 'pass' }, open_questions: [] }));
      }
      if (req.step === 'summarize-report') return ok(JSON.stringify({ business_changes: [{ module: 'M04', before: 'Đơn không có ghi chú giao hàng', after: 'Đơn có thể kèm ghi chú giao hàng' }] }));
      throw new Error(`unexpected step ${req.step}`);
    },
    install: async () => ({ ok: true, output: '' }),
    runSuite: async () => (s.suite ? s.suite(suiteRuns++) : [pass('Zalo typecheck'), pass('Zalo build')]),
    screenshots: async (i) => {
      if (s.shots === 'none') return { environment: 'env-label', items: [], note: 'chưa cấu hình routes' };
      const png = join(dataDir, 'compare.png');
      writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      void i;
      return { environment: 'Trình duyệt giả lập di động (không phải Zalo/thiết bị thật)', items: [{ name: 'login', path: '/', status: 'changed', comparison: { name: 'login', width: 1, height: 1, changedPixels: 99, percent: 1, changed: true, compositePath: png, diffPath: png } }] };
    },
    publishFn: async (input) => { published.push(input); { const d = (input as { mobileDir: string }).mobileDir; snaps.push({ log: sh(d, 'log', '-1', '--format=%an|%s'), stat: sh(d, 'show', '--stat', '--format=', 'HEAD'), readme: readFileSync(join(d, 'README.md'), 'utf8'), specExists: existsSync(join(d, 'apps/zalo-mini-app/test/x.spec.ts')) }); } return s.publish ? s.publish(input) : (input as { dryRun: boolean }).dryRun ? { dryRun: true, branch: (input as { branch: string }).branch, content: (input as { content: { title: string; body: string } }).content } : { dryRun: false, branch: (input as { branch: string }).branch, prUrl: 'https://example.invalid/pr/9', prNumber: 9, reused: false }; },
  };
  const handler = createPipeline(deps);
  const ctx = { heartbeat: () => a.queue.heartbeat(job.id), setStep: () => undefined };
  return { a, notifier, deps, job, calls, published, snaps, head, handler: () => handler(job, ctx), get suiteRuns() { return suiteRuns; }, heads, memory, workspace };
}

describe('pipeline: mobile change required', () => {
  it('happy path with UI change: commits, opens a draft PR, sends the report and the screenshot, updates memory and the sync pointer', async () => {
    const t = await run();
    const res = await t.handler();
    expect(res).toMatchObject({ status: 'partial', prUrl: 'https://example.invalid/pr/9', reported: true }); // UI change => manual test on real Zalo => PARTIAL, never SUCCESS
    // the commit really exists on the agent branch, made by the engine
    expect(t.snaps[0]!.log).toContain('GreenHouse Mobile Agent|Sync with web BE');
    expect(t.snaps[0]!.stat).toContain('apps/zalo-mini-app/src/pages/dealer/x.tsx');
    // analysis → coding → test → commit → screenshots → publish, each recorded
    const steps = (t.a.db.prepare('SELECT step FROM step_runs WHERE job_id = ? ORDER BY id').all(t.job.id) as Array<{ step: string }>).map((r) => r.step);
    expect(steps).toEqual(['workspace', 'diff', 'analyze', 'install-zalo', 'code-zalo', 'test', 'commit', 'screenshots', 'publish']);
    expect(t.a.queue.get(t.job.id)).toMatchObject({ pr_url: 'https://example.invalid/pr/9' });
    // report: text + photo, schema-valid JSON on disk, status computed by code
    expect(t.notifier.sent[0]).toContain('PARTIAL SUCCESS');
    expect(t.notifier.sent[0]).toContain('Đơn có thể kèm ghi chú giao hàng'); // report-writer wording was applied
    expect(t.notifier.sent[0]).toContain('CẦN KIỂM THỬ THỦ CÔNG');
    expect(t.notifier.photos).toHaveLength(1);
    expect(t.notifier.photos[0]!.caption).toContain('không phải Zalo');
    const saved = JSON.parse(readFileSync(join(dataDir, 'reports', String(t.job.id), 'report.json'), 'utf8')) as { report: unknown };
    expect(validateJobReport(saved.report).ok).toBe(true);
    // memory + sync pointer + cleanup after a real PR
    expect(t.memory.list().some((n) => n.path.includes(`job-${t.job.id}`))).toBe(true);
    expect(t.heads.get('be')).toBe(t.head);
    expect(existsSync(t.workspace.jobDir(t.job.id))).toBe(false);
    // Claude was used for: analyze, code, summarize only (no test repair needed)
    expect(t.calls.map((c) => c.step)).toEqual(['analyze', 'code-zalo', 'summarize-report']);
    expect(t.calls.find((c) => c.step === 'code-zalo')!.permissionMode).toBe('acceptEdits');
  });

  it('SUCCESS is possible only when nothing is left for a human (no UI, green required checks, PR opened)', async () => {
    const t = await run({ impact: impactJson({ ui: false }) });
    expect((await t.handler()).status).toBe('succeeded');
    expect(t.notifier.sent[0]).toContain('SUCCESS');
    expect(t.notifier.photos).toHaveLength(0); // no UI change => no screenshots
  });

  it('dry_run: nothing is pushed or recorded as synced, the workspace is kept for inspection, the report says so', async () => {
    const t = await run({ dryRun: true });
    const res = await t.handler();
    expect(res.status).toBe('partial');
    expect((t.published[0] as { dryRun: boolean }).dryRun).toBe(true);
    expect(t.notifier.sent[0]).toContain('dry_run');
    expect(t.heads.get('be')).toBeUndefined(); // the next real run must still see these web commits
    expect(existsSync(t.workspace.jobDir(t.job.id))).toBe(true);
  });

  it('a red required check: up to 3 repair rounds, then FAILED - but the draft PR is still opened for a human, clearly marked', async () => {
    const t = await run({ suite: () => [fail('Zalo typecheck'), pass('Zalo build')] });
    const res = await t.handler();
    expect(res).toMatchObject({ status: 'failed', reported: true });
    expect(t.calls.filter((c) => c.step === 'diagnose')).toHaveLength(3);
    expect(t.suiteRuns).toBe(4); // initial + 3 re-runs
    const pub = t.published[0] as { content: { title: string }; labels: string[] };
    expect(pub.content.title).toContain('[CẦN XỬ LÝ]');
    expect(pub.labels).toContain('checks-failed');
    expect(t.notifier.sent[0]).toContain('FAILED');
    expect(t.a.db.prepare("SELECT COUNT(*) AS n FROM lessons WHERE kind = 'error'").get()).toEqual({ n: 1 });
  });

  it('a check that turns green after one repair round is not a failure', async () => {
    const t = await run({ impact: impactJson({ ui: false }), suite: (n) => (n === 0 ? [fail('Zalo typecheck')] : [pass('Zalo typecheck')]) });
    const res = await t.handler();
    expect(t.calls.filter((c) => c.step === 'diagnose')).toHaveLength(1);
    expect(res.status).toBe('partial'); // still noted: repaired automatically, worth a look
    expect(t.notifier.sent[0]).toContain('vòng tự sửa');
  });

  it('edits outside the allowed paths and deleted tests are reverted and reported', async () => {
    const t = await run({
      impact: impactJson({ ui: false }),
      claudeEdit: (cwd) => {
        writeFileSync(join(cwd, 'apps/zalo-mini-app/src/pages/dealer/x.tsx'), 'export const X = 3;\n');
        writeFileSync(join(cwd, 'README.md'), 'hacked\n');
        rmSync(join(cwd, 'apps/zalo-mini-app/test/x.spec.ts'));
      },
    });
    const res = await t.handler();
    expect(res.status).toBe('partial');
    expect(t.snaps[0]!.readme).toBe('# mobile\n');
    expect(t.snaps[0]!.specExists).toBe(true);
    expect(t.notifier.sent[0]).toContain('Đã hoàn tác sửa ngoài phạm vi: README.md');
    expect(t.notifier.sent[0]).toContain('Đã khôi phục test bị xóa');
  });

  it('modifying an existing test is kept but makes the result PARTIAL with a review flag (tests must not be bent to pass)', async () => {
    const t = await run({
      impact: impactJson({ ui: false }),
      claudeEdit: (cwd) => {
        writeFileSync(join(cwd, 'apps/zalo-mini-app/src/pages/dealer/x.tsx'), 'export const X = 4;\n');
        writeFileSync(join(cwd, 'apps/zalo-mini-app/test/x.spec.ts'), 'it("weakened")\n');
      },
    });
    const res = await t.handler();
    expect(res.status).toBe('partial');
    expect(t.notifier.sent[0]).toContain('Có sửa nội dung test hiện có: apps/zalo-mini-app/test/x.spec.ts');
  });

  it('a secret in the diff blocks the commit and the PR', async () => {
    const t = await run({ claudeEdit: (cwd) => writeFileSync(join(cwd, 'apps/zalo-mini-app/src/pages/dealer/x.tsx'), 'export const T = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\n') });
    const res = await t.handler();
    expect(res.status).toBe('failed');
    expect(t.published).toHaveLength(0);
    expect(t.notifier.sent[0]).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('native needed but not initialised: the step is skipped with a note, the job does not fail', async () => {
    const t = await run({ native: true, impact: impactJson({ ui: false, native: true }) });
    const res = await t.handler();
    expect(res.status).not.toBe('failed');
    expect(t.calls.some((c) => c.step === 'code-native')).toBe(false);
    expect(t.notifier.sent[0]).toContain('apps/mobile chưa khởi tạo');
  });

  it('"Claude unavailable" propagates untouched so the worker can pause and alert', async () => {
    const t = await run({ engineError: { step: 'code-zalo', err: new EngineUnavailableError({ kind: 'rate_limited', reason: 'usage_limit', message: 'x', resetSource: 'none' }, 'code-zalo') } });
    await expect(t.handler()).rejects.toBeInstanceOf(EngineUnavailableError);
    expect(t.notifier.sent).toHaveLength(0); // no report for a job that will be retried
  });

  it('a job that exceeds its time budget stops with JobTimeoutError', async () => {
    const t = await run({ clockJump: true });
    await expect(t.handler()).rejects.toBeInstanceOf(JobTimeoutError);
  });

  it('a Telegram outage never changes the job result; the report stays on disk', async () => {
    const t = await run({ impact: impactJson({ ui: false }) });
    t.notifier.failNext = true;
    const res = await t.handler();
    expect(res.status).toBe('succeeded');
    expect(existsSync(join(dataDir, 'reports', String(t.job.id), 'report.txt'))).toBe(true);
  });
});

describe('pipeline: no mobile change', () => {
  it('docs/test-only change: no Claude call at all, NO MOBILE CHANGE report, sync pointer moves', async () => {
    const t = await run({ headFiles: { 'README.md': '# be 2\n', 'test/unit/a.spec.ts': 'it()\n' } });
    const res = await t.handler();
    expect(res.status).toBe('no_mobile_change');
    expect(t.calls).toHaveLength(0);
    expect(t.notifier.sent[0]).toContain('NO MOBILE CHANGE');
    expect(t.published).toHaveLength(0);
    expect(t.heads.get('be')).toBe(t.head);
    expect(existsSync(t.workspace.jobDir(t.job.id))).toBe(false);
  });

  it('only "unsure" items: PARTIAL, questions are asked, and the sync pointer does NOT move', async () => {
    const t = await run({ impact: impactJson({ yes: false, unsure: true }) });
    const res = await t.handler();
    expect(res.status).toBe('partial');
    expect(t.calls.map((c) => c.step)).toEqual(['analyze', 'summarize-report']);
    expect(t.notifier.sent[0]).toContain('Có đổi tiêu đề đơn không?');
    expect(t.heads.get('be')).toBeUndefined();
  });
});
