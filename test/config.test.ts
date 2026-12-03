import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, describeConfig, loadConfig, validateRuntime } from '../src/config/load.js';

const EXAMPLE = 'config/agent.config.example.yaml';

describe('config', () => {
  it('loads the shipped example file', () => {
    const { config } = loadConfig(EXAMPLE, {});
    expect(config.github.pr.dry_run).toBe(true);
    expect(config.workflow.worker_enabled).toBe(false);
    expect(config.claude.rate_limit.assume_timezone).toBe('Asia/Ho_Chi_Minh');
  });
  it('reports a missing file clearly', () => {
    expect(() => loadConfig('/nope/x.yaml', {})).toThrow(ConfigError);
  });
  it('reports invalid values with their path', () => {
    const d = mkdtempSync(join(tmpdir(), 'cfg-'));
    const p = join(d, 'c.yaml');
    writeFileSync(p, 'github: { repos: { be: { url: x, access: nope } } }');
    expect(() => loadConfig(p, {})).toThrow(/github\.repos/);
  });
  it('validateRuntime flags missing secrets and API key with subscription mode', () => {
    const { config, secrets } = loadConfig(EXAMPLE, { ANTHROPIC_API_KEY: 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx' });
    const problems = validateRuntime(config, secrets).join('\n');
    expect(problems).toMatch(/GITHUB_WEBHOOK_SECRET/);
    expect(problems).toMatch(/TELEGRAM_BOT_TOKEN/);
    expect(problems).toMatch(/ANTHROPIC_API_KEY/);
  });
  it('is ready when everything is provided', () => {
    const { config, secrets } = loadConfig(EXAMPLE, { GITHUB_WEBHOOK_SECRET: 'a-real-secret', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '-100' });
    expect(validateRuntime(config, secrets)).toEqual([]);
  });
  it('describeConfig never contains secret values', () => {
    const { config, secrets } = loadConfig(EXAMPLE, { TELEGRAM_BOT_TOKEN: '123456:SECRETSECRETSECRETSECRETSECRETSECRET' });
    const out = JSON.stringify(describeConfig(config, secrets));
    expect(out).not.toContain('SECRETSECRET');
    expect(out).toContain('"telegramBotToken":true');
  });
});

describe('platform toggles', () => {
  const write = (extra: string) => {
    const d = mkdtempSync(join(tmpdir(), 'cfg-'));
    const p = join(d, 'c.yaml');
    const base = readFileSync('config/agent.config.example.yaml', 'utf8');
    writeFileSync(p, base.replace(/workflow:\n/, `workflow:\n${extra}\n`));
    return p;
  };
  it('native is off by default, zalo is on', () => {
    const { config } = loadConfig(EXAMPLE, {});
    expect(config.workflow.platforms.zalo.enabled).toBe(true);
    expect(config.workflow.platforms.native.enabled).toBe(false);
  });
  it('zalo cannot be switched off (it is mandatory)', () => {
    const p = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'c.yaml');
    writeFileSync(p, readFileSync(EXAMPLE, 'utf8').replace('zalo:   { enabled: true,', 'zalo:   { enabled: false,'));
    expect(() => loadConfig(p, {})).toThrow(/Zalo Mini App là bắt buộc/);
  });
  it('native can be switched on', () => {
    const p = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'c.yaml');
    writeFileSync(p, readFileSync(EXAMPLE, 'utf8').replace('native: { enabled: false,', 'native: { enabled: true,'));
    expect(loadConfig(p, {}).config.workflow.platforms.native.enabled).toBe(true);
  });
  void write;
});
