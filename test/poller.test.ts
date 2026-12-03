import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load.js';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { listChats, TelegramError } from '../src/notify/telegram.js';
import { RepoHeads } from '../src/queue/repo-heads.js';
import { RepoPoller } from '../src/webhook/poller.js';
import { createGit } from '../src/workspace/git.js';
import { Worker } from '../src/workflow/worker.js';
import { makeApp, sha } from './helpers.js';
import { TestRepo } from './gitrepo.js';

const redact = createRedactor([]);
const git = createGit(redact);
const logger = createLogger({ level: 'error', redact, sink: () => {} });
let be: TestRepo, fe: TestRepo;
beforeEach(() => { be = new TestRepo('be'); fe = new TestRepo('fe'); be.commit({ 'a.txt': '1' }, 'c1'); fe.commit({ 'a.txt': '1' }, 'c1'); });
afterEach(() => { be.destroy(); fe.destroy(); });

function setup() {
  const a = makeApp();
  const heads = new RepoHeads(a.db, a.clock.now);
  const poller = new RepoPoller({ git, db: a.db, queue: a.queue, heads, logger, repos: [{ key: 'be', url: be.dir, branch: 'main' }, { key: 'fe', url: fe.dir, branch: 'main' }] });
  return { ...a, heads, poller };
}

describe('RepoPoller (real git ls-remote against local repos)', () => {
  it('the first poll only records a baseline: history is never replayed', async () => {
    const s = setup();
    expect((await s.poller.pollOnce()).map((r) => r.action)).toEqual(['baseline', 'baseline']);
    expect(s.queue.stats()).toEqual({});
  });

  it('a new commit on the tracked branch becomes exactly one queued event, with the right base and head', async () => {
    const s = setup();
    await s.poller.pollOnce();
    const before = be.git('rev-parse', 'HEAD');
    const head = be.commit({ 'a.txt': '2' }, 'c2');
    const r = await s.poller.pollOnce();
    expect(r.find((x) => x.repo === 'be')).toMatchObject({ action: 'queued', from: before, to: head });
    expect(r.find((x) => x.repo === 'fe')!.action).toBe('unchanged');
    const job = s.queue.claimNext('w')!;
    expect(job).toMatchObject({ be_base: before, be_head: head });
    expect((await s.poller.pollOnce()).every((x) => x.action === 'unchanged')).toBe(true); // nothing queued twice
    expect(s.queue.stats()).toEqual({ running: 1 });
  });

  it('several commits between two polls become ONE event covering the whole range', async () => {
    const s = setup();
    await s.poller.pollOnce();
    const first = be.git('rev-parse', 'HEAD');
    be.commit({ 'a.txt': '2' }, 'c2');
    const last = be.commit({ 'a.txt': '3' }, 'c3');
    await s.poller.pollOnce();
    expect(s.queue.claimNext('w')).toMatchObject({ be_base: first, be_head: last });
  });

  it('a restart resumes from the last commit it saw: pushes made while it was down are not lost', async () => {
    const s = setup();
    await s.poller.pollOnce();
    const seen = be.git('rev-parse', 'HEAD');
    const head = be.commit({ 'a.txt': '2' }, 'pushed while the agent was down');
    const restarted = new RepoPoller({ git, db: s.db, queue: s.queue, heads: s.heads, logger, repos: [{ key: 'be', url: be.dir, branch: 'main' }] });
    expect((await restarted.pollOnce())[0]).toMatchObject({ action: 'queued', from: seen, to: head });
  });

  it('commits on other branches are ignored; an unreachable repo is an error entry, not a crash', async () => {
    const s = setup();
    await s.poller.pollOnce();
    be.git('checkout', '-q', '-b', 'feature');
    be.commit({ 'b.txt': 'x' }, 'on a branch');
    expect((await s.poller.pollOnce()).find((x) => x.repo === 'be')!.action).toBe('unchanged');
    const broken = new RepoPoller({ git, db: s.db, queue: s.queue, heads: s.heads, logger, repos: [{ key: 'be', url: '/nonexistent/repo.git', branch: 'main' }] });
    expect((await broken.pollOnce())[0]).toMatchObject({ action: 'error' });
  });
});

describe('listChats', () => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  it('lists unique chats from updates and never exposes the token', async () => {
    const f = (async () => json({ ok: true, result: [{ message: { chat: { id: -1001, type: 'supergroup', title: 'GH Mobile' } } }, { message: { chat: { id: -1001, type: 'supergroup', title: 'GH Mobile' } } }, { my_chat_member: { chat: { id: 55, type: 'private', first_name: 'An' } } }] })) as unknown as typeof fetch;
    expect(await listChats('123456:SECRETSECRETSECRETSECRETSECRETSECRET', redact, f)).toEqual([{ id: -1001, type: 'supergroup', title: 'GH Mobile' }, { id: 55, type: 'private', title: 'An' }]);
  });
  it('wrong token -> readable error without the token', async () => {
    const f = (async () => json({ ok: false, description: 'Unauthorized' }, 401)) as unknown as typeof fetch;
    await expect(listChats('123456:SECRETSECRETSECRETSECRETSECRETSECRET', createRedactor(['123456:SECRETSECRETSECRETSECRETSECRETSECRET']), f)).rejects.toThrow(/Unauthorized/);
    await listChats('x', redact, (async () => { throw new Error('boom 123456:SECRETSECRETSECRETSECRETSECRETSECRET'); }) as unknown as typeof fetch).catch((e: TelegramError) => expect(e.message).not.toContain('SECRETSECRET'));
  });
});

describe('daily job cap protects the Claude quota', () => {
  it('stops claiming new jobs after N started in 24h, alerts once, resumes when the window moves on', async () => {
    const a = makeApp(undefined, { batchWindowSeconds: 0 });
    let ran = 0;
    const w = new Worker({ queue: a.queue, state: a.state, alerts: a.alerts, logger: a.logger, workerId: 'w', retryDelaySeconds: 0, maxJobsPerDay: 2, now: a.clock.now, handler: async () => { ran++; return { status: 'succeeded' }; } });
    for (let i = 2; i <= 5; i++) a.queue.enqueueEvent({ repo: i % 2 ? 'be' : 'fe', ref: 'refs/heads/main', beforeSha: sha(i - 1), headSha: sha(i), kind: 'push' });
    // events batch into ONE job until it starts, so create separate jobs by running between enqueues
    expect(await w.tick()).toBe('ran');
    a.queue.enqueueEvent({ repo: 'be', ref: 'refs/heads/main', beforeSha: sha(10), headSha: sha(11), kind: 'push' });
    expect(await w.tick()).toBe('ran');
    a.queue.enqueueEvent({ repo: 'be', ref: 'refs/heads/main', beforeSha: sha(20), headSha: sha(21), kind: 'push' });
    expect(await w.tick()).toBe('paused');
    expect(await w.tick()).toBe('paused');
    expect(ran).toBe(2);
    expect(a.notifier.sent).toHaveLength(1);
    expect(a.notifier.sent[0]).toContain('giới hạn 2 job');
    a.clock.advance(25 * 3600_000);
    expect(await w.tick()).toBe('ran');
  });
});

describe('operator switches from the environment', () => {
  it('AGENT_POLL / AGENT_WORKER / AGENT_DRY_RUN override the YAML; anything else is ignored', () => {
    const d = loadConfig('config/agent.config.example.yaml', {}).config;
    expect([d.github.poll.enabled, d.workflow.worker_enabled, d.github.pr.dry_run]).toEqual([false, false, true]);
    const o = loadConfig('config/agent.config.example.yaml', { AGENT_POLL: '1', AGENT_WORKER: '1', AGENT_DRY_RUN: '0' }).config;
    expect([o.github.poll.enabled, o.workflow.worker_enabled, o.github.pr.dry_run]).toEqual([true, true, false]);
    const junk = loadConfig('config/agent.config.example.yaml', { AGENT_POLL: 'yes', AGENT_DRY_RUN: 'false' }).config;
    expect([junk.github.poll.enabled, junk.github.pr.dry_run]).toEqual([false, true]);
  });
  it('poll mode does not demand a webhook secret', async () => {
    const { validateRuntime } = await import('../src/config/load.js');
    const env = { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '-1' };
    const off = loadConfig('config/agent.config.example.yaml', env);
    expect(validateRuntime(off.config, off.secrets).join()).toMatch(/GITHUB_WEBHOOK_SECRET/);
    const on = loadConfig('config/agent.config.example.yaml', { ...env, AGENT_POLL: '1' });
    expect(validateRuntime(on.config, on.secrets)).toEqual([]);
  });
});

void [mkdtempSync, rmSync, writeFileSync, readFileSync, join, tmpdir];
