import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configSchema } from '../src/config/schema.js';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { capturePages } from '../src/screenshot/capture.js';
import { compareImages } from '../src/screenshot/compare.js';
import { DevServerError, withDevServer } from '../src/screenshot/devserver.js';
import { runScreenshots } from '../src/screenshot/engine.js';
import { createGit } from '../src/workspace/git.js';
import { TestRepo, sh } from './gitrepo.js';

const redact = createRedactor([]);
const git = createGit(redact);
const logger = createLogger({ level: 'error', redact, sink: () => {} });
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ghm-ss-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const solid = (w: number, h: number, rgb: [number, number, number], box?: { x: number; y: number; w: number; h: number; rgb: [number, number, number] }): Buffer => {
  const p = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inBox = box && x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
    const c = inBox ? box!.rgb : rgb;
    const i = (y * w + x) * 4;
    p.data[i] = c[0]; p.data[i + 1] = c[1]; p.data[i + 2] = c[2]; p.data[i + 3] = 255;
  }
  return PNG.sync.write(p);
};

describe('compareImages (synthetic PNGs)', () => {
  it('identical images: 0 changed pixels, not flagged', () => {
    writeFileSync(join(root, 'a.png'), solid(40, 80, [255, 255, 255]));
    writeFileSync(join(root, 'b.png'), solid(40, 80, [255, 255, 255]));
    const c = compareImages(join(root, 'a.png'), join(root, 'b.png'), join(root, 'out'), 'same', 30);
    expect(c).toMatchObject({ changedPixels: 0, changed: false });
  });
  it('a small text-sized change on a big page is NOT hidden (regression: percentage thresholds missed it)', () => {
    writeFileSync(join(root, 'a.png'), solid(780, 1688, [255, 255, 255]));
    writeFileSync(join(root, 'b.png'), solid(780, 1688, [255, 255, 255], { x: 10, y: 10, w: 200, h: 6, rgb: [200, 0, 0] }));
    const c = compareImages(join(root, 'a.png'), join(root, 'b.png'), join(root, 'out'), 'small', 30);
    expect(c.percent).toBeLessThan(0.1);
    expect(c.changed).toBe(true);
  });
  it('a changed region is detected and a side-by-side image of 3 panels is produced', () => {
    writeFileSync(join(root, 'a.png'), solid(40, 80, [255, 255, 255]));
    writeFileSync(join(root, 'b.png'), solid(40, 80, [255, 255, 255], { x: 5, y: 5, w: 20, h: 20, rgb: [200, 0, 0] }));
    const c = compareImages(join(root, 'a.png'), join(root, 'b.png'), join(root, 'out'), 'changed', 30);
    expect(c.changed).toBe(true);
    expect(c.changedPixels).toBe(400);
    expect(c.percent).toBeCloseTo(12.5, 1);
    const comp = PNG.sync.read(require('node:fs').readFileSync(c.compositePath));
    expect(comp.width).toBe(40 * 3 + 24);
    expect(comp.height).toBe(80);
  });
  it('different sizes are padded instead of crashing; a few stray pixels are "unchanged"', () => {
    writeFileSync(join(root, 'a.png'), solid(40, 80, [255, 255, 255]));
    writeFileSync(join(root, 'b.png'), solid(40, 100, [255, 255, 255]));
    expect(compareImages(join(root, 'a.png'), join(root, 'b.png'), join(root, 'out'), 'size', 30).height).toBe(100);
    writeFileSync(join(root, 'c.png'), solid(100, 100, [255, 255, 255], { x: 0, y: 0, w: 2, h: 2, rgb: [0, 0, 0] }));
    writeFileSync(join(root, 'd.png'), solid(100, 100, [255, 255, 255]));
    const small = compareImages(join(root, 'c.png'), join(root, 'd.png'), join(root, 'out'), 'noise', 30);
    expect(small.changedPixels).toBe(4);
    expect(small.changed).toBe(false);
  });
});

describe('withDevServer', () => {
  const script = (body: string): string => { const p = join(root, 's.js'); writeFileSync(p, body); return p; };
  const SERVER = "require('http').createServer((q,r)=>r.end('hi')).listen(Number(process.argv[2]),'127.0.0.1');";

  it('starts the server, waits until it answers, runs the callback, then kills the whole process group', async () => {
    const port = 39000 + Math.floor(Math.random() * 500);
    const seen: string[] = [];
    await withDevServer({ cwd: root, command: `node ${script(SERVER)} {port}`, port, env: process.env, readyTimeoutMs: 10_000 }, async (url) => { seen.push(await (await fetch(url)).text()); });
    expect(seen).toEqual(['hi']);
    await new Promise((r) => setTimeout(r, 500));
    await expect(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) })).rejects.toBeTruthy(); // really stopped
  });
  it('fails fast with the log when the process exits, and times out when it never answers', async () => {
    await expect(withDevServer({ cwd: root, command: `node ${script("console.error('boom: bad config');process.exit(3)")}`, port: 39777, env: process.env, readyTimeoutMs: 5000 }, async () => 1)).rejects.toThrow(/exited early.*boom/s);
    await expect(withDevServer({ cwd: root, command: `node ${script('setInterval(()=>{},1000)')}`, port: 39778, env: process.env, readyTimeoutMs: 1200 }, async () => 1)).rejects.toThrow(DevServerError);
  });
});

// Real Chromium. Skipped (not failed) on machines where `playwright-core install chromium` has not been run.
const haveChromium = (() => { try { return existsSync(chromium.executablePath()); } catch { return false; } })();

describe.skipIf(!haveChromium)('real browser capture (local fixture pages, not the product UI)', () => {
  let server: Server, port: number, variant = 'A';
  beforeEach(async () => {
    server = createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<body style="margin:0;background:${variant === 'A' ? '#fff' : '#fff'}"><h1 style="color:${variant === 'A' ? '#000' : '#c00'}">Trang kiểm thử ${variant}</h1></body>`); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it('captures a mobile-sized page and detects that a re-render looks different', async () => {
    const vp = { width: 390, height: 844 };
    const a = await capturePages({ baseUrl: `http://127.0.0.1:${port}`, routes: [{ name: 'home', path: '/' }, { name: 'missing', path: 'http://127.0.0.1:1/' }], viewport: vp, outDir: join(root, 'raw'), prefix: 'before' });
    expect(a[0]!.file && existsSync(a[0]!.file)).toBe(true);
    expect(PNG.sync.read(require('node:fs').readFileSync(a[0]!.file!)).width).toBe(780); // 390 css px at 2x
    expect(a[1]!.error).toBeTruthy(); // a failing route is reported, not thrown
    variant = 'B';
    const b = await capturePages({ baseUrl: `http://127.0.0.1:${port}`, routes: [{ name: 'home', path: '/' }], viewport: vp, outDir: join(root, 'raw'), prefix: 'after' });
    expect(compareImages(a[0]!.file!, b[0]!.file!, join(root, 'out'), 'home', 30).changed).toBe(true);
    const again = await capturePages({ baseUrl: `http://127.0.0.1:${port}`, routes: [{ name: 'home', path: '/' }], viewport: vp, outDir: join(root, 'raw'), prefix: 'again' });
    expect(compareImages(b[0]!.file!, again[0]!.file!, join(root, 'out'), 'stable', 30).changed).toBe(false); // deterministic: no false "changes"
  }, 60_000);

  it('end to end on a git clone: worktree before/after, real dev server per side, changed vs unchanged routes', async () => {
    const SERVER = "const fs=require('fs');require('http').createServer((q,r)=>{r.setHeader('content-type','text/html');r.end(fs.readFileSync(q.url.startsWith('/b')?'b.html':'a.html'))}).listen(Number(process.argv[2]),'127.0.0.1');";
    const remote = new TestRepo('mobile');
    const lock = '{"name":"app","lockfileVersion":3,"packages":{}}';
    remote.commit({ 'apps/app/server.js': SERVER, 'apps/app/package.json': '{"name":"app"}', 'apps/app/package-lock.json': lock, 'apps/app/a.html': '<h1 style="color:#000">Màn A</h1>', 'apps/app/b.html': '<h1 style="color:#000">Màn B</h1>' }, 'base');
    const clone = join(root, 'mobile');
    execFileSync('git', ['clone', '-q', remote.dir, clone]);
    sh(clone, 'checkout', '-q', '-b', 'agent/1-sync-abc');
    writeFileSync(join(clone, 'apps/app/a.html'), '<h1 style="color:#c00">Màn A đã đổi</h1>'); // only route "a" changes
    mkdirSync(join(clone, 'apps/app/node_modules'), { recursive: true });
    const cfg = configSchema.parse({ github: { repos: { be: { url: 'x', access: 'read-only' }, fe: { url: 'x', access: 'read-only' }, mobile: { url: 'x', access: 'pr-only' } } }, screenshots: { routes: [{ name: 'a', path: '/a' }, { name: 'b', path: '/b' }], dev_server: { command: `node server.js {port}`, base_port: 39100 + Math.floor(Math.random() * 300), ready_timeout_seconds: 15 } } });
    const r = await runScreenshots({ git, mobileDir: clone, appPath: 'apps/app', baseRef: 'main', config: cfg, outDir: join(root, 'shots'), workDir: join(root, 'work'), secrets: {}, logger });
    expect(r.environment).toMatch(/không phải Zalo/);
    expect(r.items.map((i) => [i.name, i.status])).toEqual([['a', 'changed'], ['b', 'unchanged']]);
    expect(existsSync(r.items[0]!.comparison!.compositePath)).toBe(true);
    expect(sh(clone, 'worktree', 'list').split('\n')).toHaveLength(1); // temporary worktree removed
    remote.destroy();
  }, 90_000);
});

describe('runScreenshots guards', () => {
  const cfg = (over: object) => configSchema.parse({ github: { repos: { be: { url: 'x', access: 'read-only' }, fe: { url: 'x', access: 'read-only' }, mobile: { url: 'x', access: 'pr-only' } } }, screenshots: over });
  const base = { git, mobileDir: '/nowhere', appPath: 'apps/x', baseRef: 'main', outDir: '/o', workDir: '/w', secrets: {}, logger };
  it('says why nothing was captured instead of inventing images', async () => {
    expect((await runScreenshots({ ...base, config: cfg({ enabled: false }) })).note).toMatch(/tắt/);
    const none = await runScreenshots({ ...base, config: cfg({ routes: [] }) });
    expect(none.items).toEqual([]);
    expect(none.note).toMatch(/chưa cấu hình/i);
  });
});
