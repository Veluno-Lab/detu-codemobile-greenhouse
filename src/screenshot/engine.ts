import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from '../config/logger.js';
import type { AgentConfig, Secrets } from '../config/schema.js';
import { buildEnv } from '../engine/runner.js';
import type { GitRunner } from '../workspace/git.js';
import { installDeps } from '../workflow/coding.js';
import { capturePages, type CaptureResult } from './capture.js';
import { compareImages, type Comparison } from './compare.js';
import { withDevServer } from './devserver.js';

export interface ScreenshotItem {
  name: string;
  path: string;
  status: 'changed' | 'unchanged' | 'error';
  comparison?: Comparison;
  beforeFile?: string;
  afterFile?: string;
  error?: string;
}

export interface ScreenshotRun {
  environment: string;
  items: ScreenshotItem[];
  note?: string;
}

export interface ScreenshotInput {
  git: GitRunner;
  mobileDir: string; // clone on the agent branch (the "after")
  appPath: string; // apps/zalo-mini-app
  baseRef: string; // branch the PR targets (the "before")
  config: Pick<AgentConfig, 'screenshots' | 'testing'>;
  outDir: string;
  workDir: string; // where the "before" worktree lives
  secrets: Secrets;
  logger: Logger;
  baseEnv?: NodeJS.ProcessEnv;
}

/**
 * Before/after screenshots of public routes in a mobile-sized real browser. Honest by construction:
 * no BE => the app cannot load data, so only login-free routes are captured and the environment is stated.
 */
export async function runScreenshots(i: ScreenshotInput): Promise<ScreenshotRun> {
  const sc = i.config.screenshots;
  const env = sc.environment_label;
  if (!sc.enabled) return { environment: env, items: [], note: 'Chụp ảnh đang tắt (screenshots.enabled=false)' };
  if (!sc.routes.length) return { environment: env, items: [], note: 'Chưa cấu hình screenshots.routes (chỉ chụp được màn không cần đăng nhập)' };

  const afterApp = join(i.mobileDir, i.appPath);
  const beforeTree = join(i.workDir, 'before');
  const apiUrl = i.config.testing.real_env.mode === 'external' && i.config.testing.real_env.external_base_url ? i.config.testing.real_env.external_base_url : 'http://127.0.0.1:9/api/v1';
  const devEnv = { ...buildEnv(i.baseEnv ?? process.env, 'subscription_login', i.secrets), VITE_API_URL: apiUrl, BROWSER: 'none', CI: '1' };
  const routes = sc.routes.map((r) => ({ name: r.name, path: r.path }));
  const shots = join(i.outDir, 'raw');

  await i.git(['worktree', 'add', '--detach', beforeTree, i.baseRef], { cwd: i.mobileDir });
  try {
    const beforeApp = join(beforeTree, i.appPath);
    const sameLock = existsSync(join(beforeApp, 'package-lock.json')) && existsSync(join(afterApp, 'package-lock.json')) && readFileSync(join(beforeApp, 'package-lock.json'), 'utf8') === readFileSync(join(afterApp, 'package-lock.json'), 'utf8');
    if (sameLock) symlinkSync(join(afterApp, 'node_modules'), join(beforeApp, 'node_modules'), 'dir');
    else if (!(await installDeps(beforeApp, { secrets: i.secrets, baseEnv: i.baseEnv, logger: i.logger })).ok) return { environment: env, items: [], note: 'Không cài được dependency của bản "before"' };

    const run = async (cwd: string, port: number, prefix: string): Promise<CaptureResult[]> =>
      withDevServer({ cwd, command: sc.dev_server.command, port, env: devEnv, readyTimeoutMs: sc.dev_server.ready_timeout_seconds * 1000 }, (baseUrl) => capturePages({ baseUrl, routes, viewport: sc.viewport, outDir: shots, prefix }));
    const after = await run(afterApp, sc.dev_server.base_port, 'after');
    const before = await run(beforeApp, sc.dev_server.base_port + 1, 'before');

    const items: ScreenshotItem[] = routes.map((r) => {
      const a = after.find((x) => x.name === r.name)!;
      const b = before.find((x) => x.name === r.name)!;
      if (!a.file || !b.file) return { name: r.name, path: r.path, status: 'error' as const, error: a.error ?? b.error ?? 'không chụp được' };
      const cmp = compareImages(b.file, a.file, i.outDir, r.name, sc.change_threshold_pixels);
      return { name: r.name, path: r.path, status: cmp.changed ? ('changed' as const) : ('unchanged' as const), comparison: cmp, beforeFile: b.file, afterFile: a.file };
    });
    return { environment: env, items };
  } finally {
    await i.git(['worktree', 'remove', '--force', beforeTree], { cwd: i.mobileDir }).catch((e) => i.logger.warn('could not remove before worktree', { error: (e as Error).message }));
  }
}
