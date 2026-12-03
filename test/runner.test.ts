import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { configSchema } from '../src/config/schema.js';
import { buildArgs, buildEnv, EngineUnavailableError, executeEngine, executeEngineOrThrow, type EngineRequest } from '../src/engine/runner.js';

const flags = configSchema.shape.claude.parse(undefined).cli_flags;
const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
const NOW = () => new Date('2026-12-03T02:00:00Z');

function fakeCli(name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}
const req = (over: Partial<EngineRequest> = {}): EngineRequest => ({
  jobId: 1, step: 'analyze', cwd: dir, prompt: 'hi', allowedTools: ['Read'], disallowedTools: ['Bash(git push*)'], maxTurns: 5, timeoutMs: 5000, ...over,
});
const opts = (cliPath: string, mode: 'subscription_login' | 'subscription_token' | 'api_key' = 'subscription_login', secrets = {}, baseEnv: NodeJS.ProcessEnv = process.env) =>
  ({ cliPath, flags, authMode: mode, secrets, baseEnv });

// These tests use a FAKE `claude` script. They prove our process handling, not the real CLI's behaviour.
describe('engine runner (fake CLI)', () => {
  it('builds argv as an array with configured flags', () => {
    const a = buildArgs(req(), flags);
    expect(a).toEqual(['-p', '--output-format', 'json', '--no-session-persistence', '--allowedTools', 'Read', '--disallowedTools', 'Bash(git push*)', '--permission-mode', 'dontAsk', '--max-turns', '5', 'hi']);
    expect(buildArgs(req({ permissionMode: 'acceptEdits' }), flags)).toContain('acceptEdits');
  });

  it('returns parsed result text on success', async () => {
    const cli = fakeCli('ok', `console.log(JSON.stringify({is_error:false,result:'DONE'}))`);
    const r = await executeEngine(req(), opts(cli), NOW, 'Asia/Ho_Chi_Minh');
    expect(r.ok).toBe(true);
    expect(r.text).toBe('DONE');
  });

  it('quota exhausted -> EngineUnavailableError(rate_limited) with the reset time', async () => {
    const epoch = Math.floor(new Date('2026-12-03T08:00:00Z').getTime() / 1000);
    const cli = fakeCli('limit', `console.error('Claude AI usage limit reached|${epoch}'); process.exit(1)`);
    const err = await executeEngineOrThrow(req(), opts(cli), NOW, 'Asia/Ho_Chi_Minh').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineUnavailableError);
    expect((err as EngineUnavailableError).classification).toMatchObject({ kind: 'rate_limited' });
  });

  it('kills a hung process group on timeout', async () => {
    const cli = fakeCli('hang', `setInterval(()=>{},1000)`);
    const t0 = Date.now();
    const r = await executeEngine(req({ timeoutMs: 300 }), opts(cli), NOW, 'Asia/Ho_Chi_Minh');
    expect(r.failure).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  it('reports a missing CLI as spawn_error, not a crash', async () => {
    const r = await executeEngine(req(), opts('/nonexistent/claude'), NOW, 'Asia/Ho_Chi_Minh');
    expect(r.failure).toBe('spawn_error');
  });

  it('child env: drops ANTHROPIC_API_KEY and our secrets on subscription login', () => {
    const base = { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'sk-x', GITHUB_TOKEN: 'ghp_x', TELEGRAM_BOT_TOKEN: 't', GITHUB_WEBHOOK_SECRET: 's' };
    const env = buildEnv(base, 'subscription_login', { anthropicApiKey: 'sk-x' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.GITHUB_WEBHOOK_SECRET).toBeUndefined();
    expect(env.PATH).toBe('/bin');
  });

  it('child env: passes only the credential that matches auth_mode', () => {
    expect(buildEnv({}, 'subscription_token', { claudeOauthToken: 'tok', anthropicApiKey: 'k' })).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'tok' });
    expect(buildEnv({}, 'subscription_token', { claudeOauthToken: 'tok', anthropicApiKey: 'k' }).ANTHROPIC_API_KEY).toBeUndefined();
    expect(buildEnv({}, 'api_key', { claudeOauthToken: 'tok', anthropicApiKey: 'k' })).toMatchObject({ ANTHROPIC_API_KEY: 'k' });
  });
});
