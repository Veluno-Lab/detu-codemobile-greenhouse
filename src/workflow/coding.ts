import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { globToRegExp } from '../analysis/classify.js';
import type { Logger } from '../config/logger.js';
import { createRedactor, type Redactor } from '../config/redact.js';
import type { AgentConfig, Secrets } from '../config/schema.js';
import { extractJson } from '../engine/json.js';
import { loadPrompt, renderPrompt } from '../engine/prompt.js';
import { buildEnv, spawnCapture, type EngineRequest, type EngineResult } from '../engine/runner.js';
import type { JobRow } from '../queue/queue.js';
import type { GitRunner } from '../workspace/git.js';
import type { PrepareResult } from './prepare.js';
import { syncRuntimeAssets } from './runtime-assets.js';

export type Platform = 'zalo' | 'native';

export interface CodingDeps {
  runEngine: (req: EngineRequest) => Promise<EngineResult>;
  git: GitRunner;
  config: Pick<AgentConfig, 'claude' | 'github' | 'workflow'>;
  runtimeDir: string;
  jobDataDir: string;
  logger: Logger;
  redact: Redactor;
  memoryNotes: string;
  secrets: Secrets;
  baseEnv?: NodeJS.ProcessEnv;
}

const replySchema = z.object({
  changed_files: z.array(z.string()).default([]),
  summary: z.string().default(''),
  build: z.object({ typecheck: z.string().default('not_run'), build: z.string().default('not_run') }).partial().default({}),
  open_questions: z.array(z.string()).default([]),
  skipped: z.boolean().optional(),
  reason: z.string().optional(),
});
export type CodingReply = z.infer<typeof replySchema>;

export interface PlatformState {
  platform: Platform;
  state: 'ready' | 'disabled' | 'not_initialized';
  path: string;
}

/** Zalo is always ready (mandatory). Native is optional: off by config, or on but apps/mobile not created yet. */
export function platformState(cfg: Pick<AgentConfig, 'workflow'>, mobileDir: string, platform: Platform): PlatformState {
  const p = cfg.workflow.platforms[platform];
  if (platform === 'zalo') return { platform, state: 'ready', path: p.path };
  if (!cfg.workflow.platforms.native.enabled) return { platform, state: 'disabled', path: p.path };
  return { platform, state: existsSync(join(mobileDir, p.path, 'package.json')) ? 'ready' : 'not_initialized', path: p.path };
}

/** `npm ci` for a platform app so Claude (and the tests) can run typecheck/build. No shell, bounded time. */
export async function installDeps(appDir: string, d: Pick<CodingDeps, 'secrets' | 'baseEnv' | 'logger'>, timeoutMs = 15 * 60_000): Promise<{ ok: boolean; output: string }> {
  const r = await spawnCapture({ cmd: 'npm', args: ['ci', '--no-audit', '--no-fund'], cwd: appDir, env: { ...buildEnv(d.baseEnv ?? process.env, 'subscription_login', d.secrets), npm_config_loglevel: 'error' }, timeoutMs });
  const ok = r.exitCode === 0 && !r.spawnError && !r.timedOut;
  if (!ok) d.logger.error('npm ci failed', { appDir, exit: r.exitCode, timedOut: r.timedOut });
  return { ok, output: `${r.stderr}\n${r.stdout}`.slice(-4000) };
}

export interface CodingResult {
  platform: Platform;
  reply: CodingReply;
  attempts: number;
  meta: { costUsd: number; turns: number };
  permissionDenials: string[];
}

/** Run the platform coder (zalo-coder / native-coder). Claude edits files only; the engine commits afterwards. */
export async function runCoder(platform: Platform, job: JobRow, prep: PrepareResult, impact: unknown, d: CodingDeps): Promise<CodingResult> {
  mkdirSync(d.jobDataDir, { recursive: true });
  const c = d.config.claude;
  const prompt = renderPrompt(loadPrompt(d.runtimeDir, platform === 'zalo' ? '02-code-zalo.md' : '03-code-native.md'), {
    job_id: job.id,
    impact_json: JSON.stringify(impact, null, 1),
    memory_notes: d.memoryNotes,
    scenarios: '(xem Memory và bản phân tích)',
    be_head: prep.range.be.head?.slice(0, 7) ?? '-',
    fe_head: prep.range.fe.head?.slice(0, 7) ?? '-',
  });
  const total = { costUsd: 0, turns: 0 };
  const denied: string[] = [];
  let feedback = '';
  for (let attempt = 1; attempt <= 1 + c.retry.bad_output; attempt++) {
    const res = await d.runEngine({
      jobId: job.id,
      step: platform === 'zalo' ? 'code-zalo' : 'code-native',
      cwd: prep.workspace.mobileDir,
      prompt: feedback ? `${prompt}\n\n---\n${feedback}` : prompt,
      agent: platform === 'zalo' ? 'zalo-coder' : 'native-coder',
      addDirs: [prep.workspace.be?.dir, prep.workspace.fe?.dir].filter((x): x is string => !!x),
      allowedTools: c.code_allowed_tools,
      disallowedTools: ['Bash(git push*)', 'Bash(git commit*)', 'Bash(git checkout*)', 'Bash(git reset*)', 'Bash(curl*)', 'Bash(wget*)'],
      permissionMode: 'acceptEdits',
      maxTurns: c.max_turns.code,
      timeoutMs: c.timeouts_ms.code,
    });
    total.costUsd += res.meta.costUsd ?? 0;
    total.turns += res.meta.turns ?? 0;
    denied.push(...res.permissionDenials);
    writeFileSync(join(d.jobDataDir, `code-${platform}-reply-${attempt}.txt`), d.redact(res.text ?? res.raw.stdout.slice(0, 20000)));
    if (!res.ok) {
      const why = res.classification.kind === 'other' || res.classification.kind === 'max_turns' ? res.classification.message : res.failure;
      throw new CodingError(`Claude không hoàn thành bước coding ${platform} (${res.failure}): ${why}`);
    }
    const parsed = replySchema.safeParse(extractJson(res.text ?? ''));
    if (parsed.success) return { platform, reply: parsed.data, attempts: attempt, meta: total, permissionDenials: denied };
    // Files may already be edited on disk: only the closing JSON is missing, so ask for just that.
    feedback = 'Các thay đổi trên đĩa được giữ nguyên. Lần trả lời trước thiếu khối JSON kết quả hợp lệ. Trả lại **chỉ** khối JSON kết quả (không sửa thêm tệp nếu không cần).';
    d.logger.warn('coder reply has no valid result JSON', { platform, attempt });
  }
  // The edits exist on disk and will be verified by the guard and the tests; do not discard them for a formatting problem.
  return { platform, reply: replySchema.parse({ summary: '(Claude không trả khối JSON kết quả hợp lệ; thay đổi được kiểm tra theo diff thực tế)' }), attempts: 1 + c.retry.bad_output, meta: total, permissionDenials: denied };
}

export class CodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodingError';
  }
}

export interface GuardResult {
  committed: boolean;
  commitSha?: string;
  files: string[]; // committed files
  outOfScope: string[]; // reverted
  deletedTests: string[]; // reverted
  secretHits: string[]; // blocks the commit entirely
  dependencyFilesChanged: string[];
  generatedRestored: string[]; // build-generated files put back to HEAD (not a violation)
  testsModified: string[]; // existing test files whose content changed: kept, but a human must review them
}

const TEST_PATH = /(^|\/)(test|tests|__tests__)\/|\.(spec|test)\.[cm]?[jt]sx?$/;
const DEP_FILES = /(^|\/)package(-lock)?\.json$/;
const ENV_FILE = /(^|\/)\.env(\.|$)(?!example)/;

/**
 * After Claude edited the working tree: keep only in-scope changes, undo deleted tests and out-of-scope edits,
 * refuse anything that looks like a secret, then commit (the engine, not Claude, commits).
 */
export async function guardAndCommit(o: {
  git: GitRunner;
  mobileDir: string;
  allowedPaths: string[];
  generatedPaths?: string[];
  message: string;
  author: { name: string; email: string };
  redact?: Redactor;
}): Promise<GuardResult> {
  const { git, mobileDir } = o;
  const allowed = o.allowedPaths.map(globToRegExp);
  const generated = new Set(o.generatedPaths ?? []);
  const inScope = (p: string): boolean => allowed.some((re) => re.test(p)) && !ENV_FILE.test(p);
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: mobileDir });
  const changes = status.split('\0').filter(Boolean).map((l) => ({ code: l.slice(0, 2), path: l.slice(3) }));

  const res: GuardResult = { committed: false, files: [], outOfScope: [], deletedTests: [], secretHits: [], dependencyFilesChanged: [], testsModified: [], generatedRestored: [] };
  const keep: string[] = [];
  for (const ch of changes) {
    const deleted = ch.code.includes('D');
    if (generated.has(ch.path)) { await revert(git, mobileDir, ch); res.generatedRestored.push(ch.path); continue; } // build output, not a code change
    if (!inScope(ch.path)) { res.outOfScope.push(ch.path); await revert(git, mobileDir, ch); continue; }
    if (deleted && TEST_PATH.test(ch.path)) { res.deletedTests.push(ch.path); await revert(git, mobileDir, ch); continue; }
    keep.push(ch.path);
    if (DEP_FILES.test(ch.path)) res.dependencyFilesChanged.push(ch.path);
    if (TEST_PATH.test(ch.path) && ch.code !== '??' && !ch.code.includes('A')) res.testsModified.push(ch.path);
  }
  if (!keep.length) return res;

  const redact = o.redact ?? createRedactor([]);
  await git(['add', '-A', '--', ...keep], { cwd: mobileDir });
  const diff = await git(['diff', '--cached', '--unified=0', '--no-color'], { cwd: mobileDir });
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++') && redact(line) !== line) res.secretHits.push(line.slice(1, 60));
  }
  if (res.secretHits.length) {
    await git(['reset', '-q'], { cwd: mobileDir });
    return res; // nothing committed
  }
  await git(['-c', `user.name=${o.author.name}`, '-c', `user.email=${o.author.email}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', o.message], { cwd: mobileDir });
  res.committed = true;
  res.commitSha = (await git(['rev-parse', 'HEAD'], { cwd: mobileDir })).trim();
  res.files = keep;
  return res;
}

async function revert(git: GitRunner, cwd: string, ch: { code: string; path: string }): Promise<void> {
  if (ch.code === '??') await git(['clean', '-fdq', '--', ch.path], { cwd });
  else await git(['checkout', 'HEAD', '--', ch.path], { cwd });
}

export { syncRuntimeAssets };
