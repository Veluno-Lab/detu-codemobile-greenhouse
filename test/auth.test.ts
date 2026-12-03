import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { monitorOnce } from '../src/engine/auth-monitor.js';
import { readAuthStatus, type AuthProbe } from '../src/engine/auth-status.js';
import { configSchema } from '../src/config/schema.js';
import { buildArgs, executeEngine, type EngineRequest } from '../src/engine/runner.js';
import { makeApp } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'fake-claude-auth-'));
function fakeCli(name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}
const opts = (cliPath: string) => ({ cliPath, authMode: 'subscription_login' as const, secrets: {} });

// The fake CLI prints the SHAPE of `claude auth status` seen on 2.1.332, with an invented identity.
const STATUS = (over: object) => JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.invalid', orgId: 'org-123', orgName: 'Invented Org', subscriptionType: 'pro', loginExpiresAt: '2026-12-29T19:52:00.266Z', ...over });

describe('readAuthStatus (fake CLI)', () => {
  it('keeps only non-identifying fields', async () => {
    const r = await readAuthStatus(opts(fakeCli('ok', `console.log(${JSON.stringify(STATUS({}))})`)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toMatchObject({ loggedIn: true, subscriptionType: 'pro', authMethod: 'claude.ai' });
    expect(r.status.loginExpiresAt?.toISOString()).toBe('2026-12-29T19:52:00.266Z');
    expect(JSON.stringify(r)).not.toMatch(/example\.invalid|org-123|Invented/);
  });
  it('reports garbage output and a missing CLI as errors, not crashes', async () => {
    expect((await readAuthStatus(opts(fakeCli('bad', `console.log('nope')`)))).ok).toBe(false);
    expect((await readAuthStatus(opts('/nonexistent/claude'))).ok).toBe(false);
  });
});

describe('monitorOnce', () => {
  const ok = (over: Partial<{ loggedIn: boolean; loginExpiresAt: Date }> = {}): AuthProbe => ({ ok: true, status: { loggedIn: true, subscriptionType: 'pro', loginExpiresAt: new Date('2026-12-29T00:00:00Z'), ...over } });
  function setup(probe: () => Promise<AuthProbe>) {
    const a = makeApp();
    const run = () => monitorOnce({ probe, alerts: a.alerts, state: a.state, queue: a.queue, logger: a.logger, warnDays: 3, now: a.clock.now });
    return { ...a, run };
  }

  it('healthy login: no alert, nothing paused', async () => {
    const s = setup(async () => ok());
    await s.run();
    expect(s.notifier.sent).toEqual([]);
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(false);
  });

  it('logged out: pauses and alerts once; when login is back it resumes by itself', async () => {
    let probe: AuthProbe = ok({ loggedIn: false });
    const s = setup(async () => probe);
    await s.run();
    await s.run();
    expect(s.notifier.sent).toHaveLength(1);
    expect(s.notifier.sent[0]).toContain('ĐĂNG XUẤT');
    expect(s.state.pauseInfo(s.clock.now())).toMatchObject({ paused: true, reason: 'auth_failed' });
    probe = ok();
    await s.run();
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(false);
  });

  it('does NOT auto-resume a pause that a human requested', async () => {
    const s = setup(async () => ok());
    s.state.pauseManual('manual');
    await s.run();
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(true);
  });

  it('login expiring soon: one reminder per day, with the date', async () => {
    const s = setup(async () => ok({ loginExpiresAt: new Date('2026-12-05T10:00:00Z') }));
    await s.run();
    await s.run();
    expect(s.notifier.sent).toHaveLength(1);
    expect(s.notifier.sent[0]).toContain('hết hạn');
    s.clock.advance(24 * 3600_000);
    await s.run();
    expect(s.notifier.sent).toHaveLength(2);
  });

  it('an expired login counts as logged out', async () => {
    const s = setup(async () => ok({ loginExpiresAt: new Date('2026-12-01T00:00:00Z') }));
    await s.run();
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(true);
  });

  it('probe failure alerts once per day and does not pause', async () => {
    const s = setup(async () => ({ ok: false, error: 'spawn ENOENT' }));
    await s.run();
    await s.run();
    expect(s.notifier.sent).toHaveLength(1);
    expect(s.state.pauseInfo(s.clock.now()).paused).toBe(false);
  });
});

describe('runner replays REAL CLI output through a fake executable', () => {
  const flags = configSchema.shape.claude.parse(undefined).cli_flags;
  const req = (): EngineRequest => ({ jobId: 1, step: 'code', cwd: dir, prompt: 'x', allowedTools: [], disallowedTools: [], maxTurns: 3, timeoutMs: 5000 });
  const replay = (fixture: string, exit: number) =>
    fakeCli(`replay-${fixture}`, `process.stdout.write(require('fs').readFileSync(${JSON.stringify(process.cwd() + '/fixtures/real-cli/' + fixture + '.json')}, 'utf8')); process.exit(${exit})`);
  const run = (cli: string) => executeEngine(req(), { cliPath: cli, flags, authMode: 'subscription_login', secrets: {} }, () => new Date('2026-12-03T02:00:00Z'), 'Asia/Ho_Chi_Minh');

  it('max turns -> failure max_turns (not engine-unavailable)', async () => {
    const r = await run(replay('max-turns', 1));
    expect(r.failure).toBe('max_turns');
    expect(r.meta.turns).toBeGreaterThan(0);
  });
  it('not logged in -> auth_failed', async () => {
    expect((await run(replay('not-logged-in', 1))).failure).toBe('auth_failed');
  });
  it('a denied tool is surfaced, even though the run "succeeded"', async () => {
    const r = await run(replay('dontask-denied-write', 0));
    expect(r.ok).toBe(true);
    expect(r.permissionDenials).toEqual(['Write']);
    expect(r.meta.costUsd).toBeGreaterThan(0);
  });
  it('permission mode is passed to the CLI', () => {
    expect(buildArgs({ ...req(), permissionMode: 'acceptEdits' }, flags).join(' ')).toContain('--permission-mode acceptEdits');
  });
});

// Opt-in checks against the REAL CLI. Free by default (`claude auth status`); the prompt test spends a few cents of quota.
//   REAL_CLAUDE_CLI=/path/to/claude npx vitest run test/auth.test.ts
//   REAL_CLAUDE_CLI=... REAL_CLAUDE_PROMPT=1 npx vitest run test/auth.test.ts
const REAL = process.env.REAL_CLAUDE_CLI;
describe.skipIf(!REAL)('REAL claude CLI (opt-in)', () => {
  it('auth status is readable and does not leak identity', async () => {
    const r = await readAuthStatus({ cliPath: REAL!, authMode: 'subscription_login', secrets: {}, baseEnv: process.env });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });
  it.skipIf(!process.env.REAL_CLAUDE_PROMPT)('a tiny headless prompt works through our runner', async () => {
    const flags = configSchema.shape.claude.parse(undefined).cli_flags;
    const r = await executeEngine(
      { jobId: 0, step: 'probe', cwd: dir, prompt: 'Reply with exactly the word OK and nothing else.', allowedTools: [], disallowedTools: [], maxTurns: 2, timeoutMs: 120_000 },
      { cliPath: REAL!, flags: { ...flags, output: [...flags.output, '--tools', ''] }, authMode: 'subscription_login', secrets: {} },
      () => new Date(), 'Asia/Ho_Chi_Minh',
    );
    expect(r.ok).toBe(true);
    expect(r.text?.trim()).toBe('OK');
  }, 130_000);
});
