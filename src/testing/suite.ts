import { join } from 'node:path';
import type { Db } from '../db/index.js';
import type { Redactor } from '../config/redact.js';
import type { AgentConfig, Secrets } from '../config/schema.js';
import { buildEnv, spawnCapture } from '../engine/runner.js';
import { checkContract } from './contract.js';

export type TestKind = 'real' | 'mock' | 'simulated' | 'not_run';
export type TestResult = 'pass' | 'fail' | 'skipped' | 'blocked' | 'not_run';

export interface TestOutcome {
  name: string;
  kind: TestKind;
  result: TestResult;
  required: boolean;
  note?: string;
  outputTail?: string; // failing output, redacted, for the diagnose step (not stored in the report)
}

export interface SuiteInput {
  mobileDir: string;
  zaloPath: string;
  beDir?: string; // BE checkout at the target commit (absent when the job has no BE change)
  testing: AgentConfig['testing'];
  nativeEnabled: boolean;
  nativeReady: boolean;
  nativePath: string;
  secrets: Secrets;
  redact: Redactor;
  baseEnv?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

async function runCommand(name: string, line: string, cwd: string, timeoutSeconds: number, required: boolean, i: SuiteInput): Promise<TestOutcome> {
  const [cmd, ...args] = line.trim().split(/\s+/);
  if (!cmd) return { name, kind: 'not_run', result: 'skipped', required, note: 'lệnh rỗng' };
  const r = await spawnCapture({ cmd, args, cwd, env: { ...buildEnv(i.baseEnv ?? process.env, 'subscription_login', i.secrets), npm_config_loglevel: 'error', CI: '1' }, timeoutMs: timeoutSeconds * 1000 });
  if (r.spawnError) return { name, kind: 'not_run', result: 'blocked', required, note: `không chạy được lệnh: ${r.spawnError}` };
  if (r.timedOut) return { name, kind: 'real', result: 'fail', required, note: `quá thời gian ${timeoutSeconds}s`, outputTail: i.redact(`${r.stdout}\n${r.stderr}`.slice(-3000)) };
  if (r.exitCode === 0) return { name, kind: 'real', result: 'pass', required };
  return { name, kind: 'real', result: 'fail', required, note: `mã thoát ${r.exitCode}`, outputTail: i.redact(`${r.stdout}\n${r.stderr}`.slice(-3000)) };
}

/**
 * Run everything that is configured. Labels are honest: commands are really executed (`real`), the API contract
 * check is a static comparison with the real Backend source, and anything we cannot run is `not_run`/`blocked`
 * with the reason - never silently skipped, never reported as passed.
 */
export async function runSuite(i: SuiteInput): Promise<TestOutcome[]> {
  const out: TestOutcome[] = [];
  const appDir = join(i.mobileDir, i.zaloPath);
  for (const c of i.testing.zalo.commands) out.push(await runCommand(c.name, c.run, appDir, c.timeout_seconds, c.required, i));

  if (i.testing.contract_check.enabled) {
    if (!i.beDir) {
      out.push({ name: 'Hợp đồng API Mini App ↔ BE', kind: 'not_run', result: 'skipped', required: false, note: 'Job không có thay đổi BE nên hợp đồng không đổi so với lần đồng bộ trước' });
    } else {
      const r = checkContract(join(appDir, 'src'), join(i.beDir, 'src'));
      const tail = `Đối chiếu tĩnh ${r.checked} lời gọi API với ${r.backendRoutes} route BE (bỏ qua ${r.skippedDynamic} đường dẫn động).`;
      out.push(
        r.missing.length
          ? { name: 'Hợp đồng API Mini App ↔ BE', kind: 'real', result: 'fail', required: true, note: `${r.missing.length} endpoint Mini App gọi không còn ở BE: ${r.missing.slice(0, 8).map((m) => `${m.method} ${m.path} (${m.file}:${m.line})`).join('; ')}. ${tail}`, outputTail: r.missing.map((m) => `${m.method} ${m.path} ${m.file}:${m.line}`).join('\n') }
          : { name: 'Hợp đồng API Mini App ↔ BE', kind: 'real', result: 'pass', required: true, note: `Kiểm tra tĩnh mã BE thật (không gọi API). ${tail}` },
      );
    }
  }

  const env = i.testing.real_env;
  if (env.mode === 'none') {
    out.push({ name: 'Test API với BE chạy thật (E2E)', kind: 'not_run', result: 'blocked', required: false, note: 'Chưa cấu hình môi trường test (testing.real_env.mode=none). Các kiểm tra trên KHÔNG thay thế E2E.' });
  } else {
    try {
      const res = await (i.fetchFn ?? fetch)(env.external_base_url, { method: 'GET', signal: AbortSignal.timeout(15_000) });
      out.push({ name: 'BE môi trường test truy cập được', kind: 'real', result: res.status < 500 ? 'pass' : 'fail', required: false, note: `HTTP ${res.status}. Chỉ kiểm tra kết nối; E2E nghiệp vụ chưa được tự động hóa.` });
    } catch (e) {
      out.push({ name: 'BE môi trường test truy cập được', kind: 'not_run', result: 'blocked', required: false, note: `Không kết nối được: ${i.redact((e as Error).message)}` });
    }
  }

  if (i.nativeEnabled) {
    if (!i.nativeReady) {
      out.push({ name: 'Native (React Native)', kind: 'not_run', result: 'skipped', required: false, note: `${i.nativePath} chưa được khởi tạo` });
    } else if (i.testing.native.android_build.enabled && i.testing.native.android_build.run) {
      out.push(await runCommand('Build Android', i.testing.native.android_build.run, join(i.mobileDir, i.nativePath), 1800, false, i));
    } else {
      out.push({ name: 'Build Android', kind: 'not_run', result: 'not_run', required: false, note: 'Chưa cấu hình lệnh build Android' });
    }
    out.push({ name: 'Build iOS', kind: 'not_run', result: 'not_run', required: false, note: i.testing.native.ios_build.note });
  }
  return out;
}

export const failedRequired = (o: TestOutcome[]): TestOutcome[] => o.filter((t) => t.required && t.result === 'fail');

/**
 * Run the suite; while required checks fail, let `diagnose` try to fix the product code (never the tests),
 * at most `maxRounds` times, then re-run. Returns the final outcomes and how many repair rounds ran.
 */
export async function runSuiteWithRepair(run: () => Promise<TestOutcome[]>, diagnose: (failures: TestOutcome[], round: number) => Promise<void>, maxRounds = 3): Promise<{ outcomes: TestOutcome[]; rounds: number }> {
  let outcomes = await run();
  let rounds = 0;
  while (failedRequired(outcomes).length && rounds < maxRounds) {
    rounds++;
    await diagnose(failedRequired(outcomes), rounds);
    outcomes = await run();
  }
  return { outcomes, rounds };
}

export function recordTests(db: Db, jobId: number, outcomes: TestOutcome[]): void {
  db.prepare('DELETE FROM test_results WHERE job_id = ?').run(jobId);
  const ins = db.prepare('INSERT INTO test_results(job_id, name, kind, result, note) VALUES(?,?,?,?,?)');
  for (const t of outcomes) ins.run(jobId, t.name, t.kind, t.result, t.note ?? null);
}
