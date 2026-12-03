import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load.js';
import { createRedactor } from '../src/config/redact.js';
import { checkContract, extractBackendRoutes, extractMobileEndpoints, normalizeMobilePath } from '../src/testing/contract.js';
import { failedRequired, recordTests, runSuite, runSuiteWithRepair, type SuiteInput, type TestOutcome } from '../src/testing/suite.js';
import { makeApp } from './helpers.js';

const { config } = loadConfig('config/agent.config.example.yaml', {});
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ghm-t-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (rel: string, text: string): void => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };

describe('normalizeMobilePath', () => {
  it.each([
    ['/orders', '/orders'],
    ['/orders/${id}/cancel', '/orders/:p/cancel'],
    ['/orders?limit=20&status=A,B', '/orders'],
    ['/debts/dealers/${user!.dealerId}', '/debts/dealers/:p'],
    ['/orders/', '/orders'],
  ])('%s -> %s', (a, b) => expect(normalizeMobilePath(a)).toBe(b));
  it('paths with a variable mixed into a segment cannot be checked statically', () => {
    expect(normalizeMobilePath('/orders/${id}${path}')).toBeUndefined();
    expect(normalizeMobilePath('/files/${id}.jpg')).toBeUndefined();
  });
});

describe('contract check', () => {
  const mobile = (src: string) => put('m/src/api.ts', src);
  const be = (src: string) => put('be/src/orders.controller.ts', src);
  const run = () => checkContract(join(root, 'm/src'), join(root, 'be/src'));
  const BE = `@Controller('cart') export class C { @Get() a() {} @Put() b() {} }
@Controller('orders') export class O { @Get() l() {} @Get(':id') g() {} @Post(':id/decide') d() {} @Post('transfer') t() {} }`;

  it('extracts Nest routes from several controllers in one file', () => {
    be(BE);
    expect(extractBackendRoutes(join(root, 'be/src')).map((r) => `${r.method} ${r.path}`).sort()).toEqual(['GET /cart', 'GET /orders', 'GET /orders/:id', 'POST /orders/:id/decide', 'POST /orders/transfer', 'PUT /cart']);
  });

  it('passes when every endpoint the mobile app calls exists with the same method', () => {
    be(BE);
    mobile("get('/cart'); put('/cart', {}); post(`/orders/${id}/decide`, {}); useGet<Order[]>('/orders?limit=5'); post('/orders/transfer', {});");
    expect(run()).toMatchObject({ checked: 5, missing: [] });
  });

  it('FAILS when an endpoint disappeared, or the HTTP method changed (not a vacuous pass)', () => {
    be(BE);
    mobile("get('/cart'); post('/orders/${id}/cancel', {}); put('/orders/${id}/decide', {}); get('/removed/thing');");
    const r = run();
    expect(r.missing.map((m) => `${m.method} ${m.path}`).sort()).toEqual(['GET /removed/thing', 'POST /orders/:p/cancel', 'PUT /orders/:p/decide']);
    expect(r.missing[0]!.file).toBe('api.ts');
  });

  it('ignores .get() on other objects and unverifiable dynamic paths, but counts them', () => {
    be(BE);
    mobile("params.get('/x'); map.get('/y'); post(`/orders/${id}${suffix}`, {}); get('not-a-path');");
    expect(run()).toMatchObject({ checked: 0, skippedDynamic: 1, missing: [] });
  });

  it('the same missing endpoint is reported once', () => {
    be(BE);
    mobile("get('/gone'); get('/gone');");
    expect(run().missing).toHaveLength(1);
  });

  it('extractMobileEndpoints records file and line', () => {
    mobile("\n\nget('/cart');");
    expect(extractMobileEndpoints(join(root, 'm/src')).endpoints[0]).toMatchObject({ method: 'GET', path: '/cart', line: 3 });
  });
});

describe('runSuite', () => {
  const redact = createRedactor([]);
  const base = (over: Partial<SuiteInput> = {}): SuiteInput => ({
    mobileDir: root, zaloPath: 'app', testing: config.testing, nativeEnabled: false, nativeReady: false, nativePath: 'apps/mobile', secrets: {}, redact, ...over,
  });
  const cmds = (list: Array<{ name: string; run: string; required?: boolean }>) => ({ ...config.testing, zalo: { commands: list.map((c) => ({ required: true, timeout_seconds: 20, ...c })) }, contract_check: { enabled: false } });
  beforeEach(() => mkdirSync(join(root, 'app'), { recursive: true }));

  it('really executes commands: pass, fail (with output tail), blocked when the binary is missing', async () => {
    const out = await runSuite(base({ testing: cmds([
      { name: 'ok', run: 'node -e process.exit(0)' },
      { name: 'bad', run: 'node -e console.error("TS2345:boom");process.exit(2)' },
      { name: 'nobin', run: 'definitely-not-a-binary --x' },
    ]) }));
    expect(out.find((o) => o.name === 'ok')).toMatchObject({ kind: 'real', result: 'pass' });
    expect(out.find((o) => o.name === 'bad')).toMatchObject({ kind: 'real', result: 'fail', note: 'mã thoát 2' });
    expect(out.find((o) => o.name === 'bad')!.outputTail).toContain('TS2345:boom');
    expect(out.find((o) => o.name === 'nobin')).toMatchObject({ kind: 'not_run', result: 'blocked' });
  });

  it('a hung command is killed at its timeout and counts as failed', async () => {
    const t = cmds([{ name: 'hang', run: 'node -e setInterval(()=>{},1000)' }]);
    t.zalo.commands[0]!.timeout_seconds = 1;
    const out = await runSuite(base({ testing: t }));
    expect(out[0]).toMatchObject({ result: 'fail', note: expect.stringContaining('quá thời gian') });
  });

  it('contract check: skipped (not passed) without a BE checkout; fails on a missing endpoint', async () => {
    put('app/src/a.ts', "get('/gone');");
    put('be/src/x.controller.ts', "@Controller('here') export class X { @Get() a() {} }");
    const testing = { ...cmds([]), contract_check: { enabled: true } };
    const none = await runSuite(base({ testing }));
    expect(none.find((o) => o.name.startsWith('Hợp đồng'))).toMatchObject({ result: 'skipped', kind: 'not_run' });
    const out = await runSuite(base({ testing, beDir: join(root, 'be') }));
    expect(out.find((o) => o.name.startsWith('Hợp đồng'))).toMatchObject({ result: 'fail', required: true });
  });

  it('E2E is never claimed: mode none is reported as blocked; external only proves reachability', async () => {
    const none = await runSuite(base({ testing: cmds([]) }));
    expect(none.find((o) => o.name.includes('E2E'))).toMatchObject({ kind: 'not_run', result: 'blocked' });
    const ext = await runSuite(base({ testing: { ...cmds([]), real_env: { mode: 'external', external_base_url: 'http://test.invalid' } }, fetchFn: (async () => new Response('', { status: 200 })) as typeof fetch }));
    const row = ext.find((o) => o.name.includes('truy cập được'))!;
    expect(row.result).toBe('pass');
    expect(row.note).toMatch(/E2E nghiệp vụ chưa được tự động hóa/);
    const down = await runSuite(base({ testing: { ...cmds([]), real_env: { mode: 'external', external_base_url: 'http://test.invalid' } }, fetchFn: (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch }));
    expect(down.find((o) => o.name.includes('truy cập được'))).toMatchObject({ kind: 'not_run', result: 'blocked' });
  });

  it('native rows only appear when native is enabled; iOS is always not_run', async () => {
    expect((await runSuite(base({ testing: cmds([]) }))).some((o) => o.name.includes('iOS'))).toBe(false);
    const off = await runSuite(base({ testing: cmds([]), nativeEnabled: true, nativeReady: false }));
    expect(off.find((o) => o.name.startsWith('Native'))).toMatchObject({ result: 'skipped' });
    const on = await runSuite(base({ testing: cmds([]), nativeEnabled: true, nativeReady: true }));
    expect(on.find((o) => o.name === 'Build iOS')).toMatchObject({ kind: 'not_run', result: 'not_run' });
    expect(on.find((o) => o.name === 'Build Android')).toMatchObject({ result: 'not_run' });
  });
});

describe('runSuiteWithRepair', () => {
  const fail = (): TestOutcome => ({ name: 'Zalo typecheck', kind: 'real', result: 'fail', required: true, outputTail: 'TS1' });
  const pass = (): TestOutcome => ({ name: 'Zalo typecheck', kind: 'real', result: 'pass', required: true });
  it('hands failures to the diagnose step and re-runs until green', async () => {
    let healed = false;
    const seen: number[] = [];
    const r = await runSuiteWithRepair(async () => [healed ? pass() : fail()], async (f, round) => { seen.push(round); expect(f[0]!.outputTail).toBe('TS1'); healed = true; });
    expect(r.rounds).toBe(1);
    expect(failedRequired(r.outcomes)).toHaveLength(0);
  });
  it('gives up after maxRounds and leaves the failure visible', async () => {
    let n = 0;
    const r = await runSuiteWithRepair(async () => [fail()], async () => { n++; }, 3);
    expect(n).toBe(3);
    expect(r.rounds).toBe(3);
    expect(failedRequired(r.outcomes)).toHaveLength(1);
  });
  it('never calls diagnose when everything passes; optional failures do not trigger it', async () => {
    let n = 0;
    await runSuiteWithRepair(async () => [pass(), { ...fail(), required: false }], async () => { n++; });
    expect(n).toBe(0);
  });
});

describe('recordTests', () => {
  it('replaces the job rows and respects the CHECK constraints', () => {
    const { db } = makeApp();
    db.exec("INSERT INTO jobs(status, not_before, created_at) VALUES('queued','x','x')");
    recordTests(db, 1, [{ name: 'a', kind: 'real', result: 'pass', required: true }]);
    recordTests(db, 1, [{ name: 'b', kind: 'not_run', result: 'blocked', required: false, note: 'n' }]);
    expect(db.prepare('SELECT name, kind, result FROM test_results').all()).toEqual([{ name: 'b', kind: 'not_run', result: 'blocked' }]);
  });
});
