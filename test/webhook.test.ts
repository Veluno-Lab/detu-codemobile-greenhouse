import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/webhook/server.js';
import { makeApp, sha } from './helpers.js';

const SECRET = 'test-secret';
const sign = (body: string): string => 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');
const repos = { be: 'think-mercenary/green-house-erp-be', fe: 'think-mercenary/green-house-erp-fe', branch: 'main' };

function setup() {
  const a = makeApp();
  const app = buildServer({ queue: a.queue, engine: a.state, logger: a.logger, secret: SECRET, path: '/webhooks/github', maxBodyBytes: 1_000_000, repos, now: a.clock.now });
  return { ...a, app };
}
async function post(app: ReturnType<typeof setup>['app'], body: string, headers: Record<string, string>) {
  return app.inject({ method: 'POST', url: '/webhooks/github', payload: body, headers: { 'content-type': 'application/json', ...headers } });
}

describe('webhook', () => {
  const fixture = readFileSync('fixtures/github-push.sample.json', 'utf8'); // FICTIONAL payload

  it('rejects a bad or missing signature and creates nothing', async () => {
    const s = setup();
    expect((await post(s.app, fixture, { 'x-github-event': 'push' })).statusCode).toBe(401);
    expect((await post(s.app, fixture, { 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).statusCode).toBe(401);
    expect(s.queue.stats()).toEqual({});
  });

  it('does not log the payload of an unauthenticated request', async () => {
    const s = setup();
    await post(s.app, fixture, { 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=bad' });
    expect(s.logs.join('\n')).not.toContain('deliveryNote');
  });

  it('queues a valid push to main, and treats a redelivery as duplicate', async () => {
    const s = setup();
    const h = { 'x-github-event': 'push', 'x-github-delivery': 'd-1', 'x-hub-signature-256': sign(fixture) };
    const r1 = await post(s.app, fixture, h);
    expect(r1.statusCode).toBe(202);
    expect(r1.json().status).toBe('queued');
    const r2 = await post(s.app, fixture, h);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().status).toBe('duplicate');
    expect(s.queue.stats()).toEqual({ queued: 1 });
  });

  it('ignores other branches, unknown repos and unhandled events', async () => {
    const s = setup();
    const other = JSON.stringify({ ...JSON.parse(fixture), ref: 'refs/heads/dev' });
    expect((await post(s.app, other, { 'x-github-event': 'push', 'x-hub-signature-256': sign(other) })).json().status).toBe('ignored');
    const unknown = JSON.stringify({ ...JSON.parse(fixture), repository: { full_name: 'x/y' } });
    expect((await post(s.app, unknown, { 'x-github-event': 'push', 'x-hub-signature-256': sign(unknown) })).json().status).toBe('ignored');
    const issues = '{}';
    expect((await post(s.app, issues, { 'x-github-event': 'issues', 'x-hub-signature-256': sign(issues) })).json().status).toBe('ignored');
    expect(s.queue.stats()).toEqual({});
  });

  it('push + merged-PR for the same commit produce ONE event', async () => {
    const s = setup();
    const push = JSON.stringify({ ref: 'refs/heads/main', before: sha(1), after: sha(2), repository: { full_name: repos.be } });
    const pr = JSON.stringify({ action: 'closed', repository: { full_name: repos.be }, pull_request: { merged: true, merge_commit_sha: sha(2), base: { ref: 'main', sha: sha(1) } } });
    expect((await post(s.app, pr, { 'x-github-event': 'pull_request', 'x-github-delivery': 'a', 'x-hub-signature-256': sign(pr) })).json().status).toBe('queued');
    expect((await post(s.app, push, { 'x-github-event': 'push', 'x-github-delivery': 'b', 'x-hub-signature-256': sign(push) })).json().status).toBe('duplicate');
  });

  it('ignores branch deletion and unmerged PRs; answers ping', async () => {
    const s = setup();
    const del = JSON.stringify({ ref: 'refs/heads/main', before: sha(1), after: '0'.repeat(40), deleted: true, repository: { full_name: repos.be } });
    expect((await post(s.app, del, { 'x-github-event': 'push', 'x-hub-signature-256': sign(del) })).json().status).toBe('ignored');
    const pr = JSON.stringify({ action: 'closed', repository: { full_name: repos.be }, pull_request: { merged: false, base: { ref: 'main' } } });
    expect((await post(s.app, pr, { 'x-github-event': 'pull_request', 'x-hub-signature-256': sign(pr) })).json().status).toBe('ignored');
    const ping = '{"zen":"x"}';
    expect((await post(s.app, ping, { 'x-github-event': 'ping', 'x-hub-signature-256': sign(ping) })).statusCode).toBe(200);
  });

  it('healthz reports queue and engine pause', async () => {
    const s = setup();
    s.state.pauseUntil(new Date(s.clock.now().getTime() + 3600_000), 'rate_limited');
    const res = await s.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.json().engine.paused).toBe(true);
  });
});
