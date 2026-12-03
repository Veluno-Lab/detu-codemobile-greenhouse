import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { bootstrapMemory } from '../src/memory/bootstrap.js';
import { Lessons, writeJobNote } from '../src/memory/lessons.js';
import { MemoryError, MemoryStore } from '../src/memory/store.js';
import { configSchema } from '../src/config/schema.js';
import { createGit } from '../src/workspace/git.js';
import type { EngineResult } from '../src/engine/runner.js';
import { makeApp } from './helpers.js';

const redact = createRedactor([]);
const git = createGit(redact);
const logger = createLogger({ level: 'error', redact, sink: () => {} });
let dir: string;
let mobileClone: string;
let store: MemoryStore;
const NOW = () => new Date('2026-12-03T02:00:00Z');
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ghm-mem-'));
  store = new MemoryStore({ dir: join(dir, 'live'), seedDir: join(process.cwd(), 'memory'), git, redact, now: NOW });
  await store.ensure();
  mobileClone = join(dir, 'mobile');
  mkdirSync(mobileClone);
  execFileSync('git', ['init', '-q'], { cwd: mobileClone });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('MemoryStore', () => {
  it('copies the seed notes on first use, starts a git history, and is idempotent', async () => {
    expect(store.list().map((n) => n.path)).toContain('project/architecture.md');
    expect((await store.history()).length).toBe(1);
    await store.ensure();
    expect((await store.history()).length).toBe(1);
  });

  it('seed notes are inferred, never confirmed', () => {
    expect(store.list().every((n) => n.status !== 'confirmed')).toBe(true);
  });

  it('retrieves by module first, shows status, respects the note and character budget', () => {
    const r = store.retrieve({ modules: ['M04'], maxNotes: 8, maxChars: 12000 });
    expect(r.length).toBeGreaterThan(0);
    expect(r.some((n) => n.path === 'scenarios/order-flow.md')).toBe(true);
    const text = store.render(r);
    expect(text).toContain('[needs-human]');
    expect(store.retrieve({ modules: ['M04'], maxNotes: 1, maxChars: 12000 })).toHaveLength(1);
    const tiny = store.retrieve({ modules: ['M04'], maxNotes: 8, maxChars: 500 });
    expect(tiny.reduce((s, n) => s + n.body.length, 0)).toBeLessThanOrEqual(500);
  });

  it('with no module and no keyword nothing is injected, and the prompt says so', () => {
    const r = store.retrieve({ modules: [], maxNotes: 5, maxChars: 5000 });
    expect(r).toEqual([]);
    expect(store.render(r)).toContain('chưa có ghi chú');
  });

  it('keywords alone can pull in a note', () => {
    expect(store.retrieve({ modules: [], keywords: ['dealer-stage', 'công nợ'], maxNotes: 5, maxChars: 5000 }).length).toBeGreaterThan(0);
  });

  it('propose stores an inferred note as a git commit; confirm is a separate human act', async () => {
    const n = await store.propose({ path: 'lessons/2026-12-03-x.md', status: 'inferred', source: 'job 1', modules: ['M04'], body: 'Đơn hàng có trường mới.' });
    expect(n.status).toBe('inferred');
    expect((await store.history())[0]!.subject).toContain('Propose');
    const c = await store.confirm('lessons/2026-12-03-x.md');
    expect(c.status).toBe('confirmed');
  });

  it('refuses to create confirmed notes, to overwrite a confirmed note, or to store secrets', async () => {
    await expect(store.propose({ path: 'project/a.md', status: 'confirmed' as never, source: 's', modules: [], body: 'x' })).rejects.toThrow(MemoryError);
    await store.propose({ path: 'project/b.md', status: 'inferred', source: 's', modules: [], body: 'ok' });
    await store.confirm('project/b.md');
    await expect(store.propose({ path: 'project/b.md', status: 'inferred', source: 's', modules: [], body: 'changed by AI' })).rejects.toThrow(/confirmed by a human/);
    await expect(store.propose({ path: 'project/c.md', status: 'inferred', source: 's', modules: [], body: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' })).rejects.toThrow(/secret/);
  });

  it('rejects paths that escape the memory dir or the three areas', async () => {
    for (const p of ['../evil.md', 'project/../../evil.md', '/etc/x.md', 'other/x.md', 'project/x.txt']) {
      await expect(store.propose({ path: p, status: 'inferred', source: 's', modules: [], body: 'x' })).rejects.toThrow(MemoryError);
    }
  });

  it('restore returns to an older version as a new commit', async () => {
    const before = (await store.history())[0]!.commit;
    await store.propose({ path: 'project/new.md', status: 'inferred', source: 's', modules: [], body: 'added later' });
    expect(store.list().some((n) => n.path === 'project/new.md')).toBe(true);
    await store.restore(before);
    expect(store.list().some((n) => n.path === 'project/new.md')).toBe(false);
    const h = await store.history();
    expect(h[0]!.subject).toContain('Restore');
    expect(h.length).toBe(3); // initial, propose, restore: nothing rewritten
    await expect(store.restore('--evil')).rejects.toThrow(MemoryError);
  });

  it('ignores files without valid frontmatter', async () => {
    writeFileSync(join(dir, 'live', 'project', 'broken.md'), 'no frontmatter');
    writeFileSync(join(dir, 'live', 'project', 'badstatus.md'), '---\nstatus: wow\nsource: x\nmodules: []\nupdated: 2026-01-01\n---\nx');
    expect(store.list().some((n) => n.path.includes('broken') || n.path.includes('badstatus'))).toBe(false);
  });
});

describe('Lessons (execution memory)', () => {
  it('records structured lessons and returns the recent ones for the modules involved', () => {
    const { db } = makeApp();
    const l = new Lessons(db, NOW);
    db.exec("INSERT INTO jobs(status, not_before, created_at) VALUES('queued','x','x')");
    l.add({ jobId: 1, module: 'M04', kind: 'error', summary: 'typecheck failed: missing field note' });
    l.add({ jobId: 1, module: 'M11', kind: 'fix', summary: 'removed price column' });
    expect(l.recent(['M04'])).toEqual(['[error M04] typecheck failed: missing field note']);
    expect(l.recent([]).length).toBe(2);
  });
  it('writeJobNote leaves an inferred markdown note', async () => {
    await writeJobNote(store, { jobId: 7, date: '2026-12-03', modules: ['M04'], summary: 'Thêm ô ghi chú', shas: ['2222222222222222222222222222222222222222'], outcome: 'PARTIAL_SUCCESS' });
    const n = store.list().find((x) => x.path === 'lessons/2026-12-03-job-7.md')!;
    expect(n.status).toBe('inferred');
    expect(n.source).toContain('2222222');
  });
});

describe('bootstrapMemory (fake engine)', () => {
  const claude = configSchema.shape.claude.parse(undefined);
  const reply = (text: string): EngineResult => ({ ok: true, classification: { kind: 'none' }, text, permissionDenials: [], meta: { costUsd: 0.1, turns: 5 }, raw: { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, durationMs: 1 } });
  const deps = (run: (r: unknown) => Promise<EngineResult>) => ({ store, runEngine: run as never, runtimeDir: join(process.cwd(), 'runtime'), dirs: { docs: '/d', be: '/b', fe: '/f', mobile: '/m' }, cwd: mobileClone, config: { claude }, logger });

  it('stores valid notes as inferred and refuses to overwrite a confirmed one', async () => {
    await store.propose({ path: 'project/api-conventions.md', status: 'inferred', source: 's', modules: ['M01'], body: 'cũ' });
    await store.confirm('project/api-conventions.md');
    const out = JSON.stringify({ notes: [
      { path: 'project/api-conventions.md', status: 'inferred', modules: ['M01'], source: 'Backend/src/main.ts', body: 'Tiền tố /api/v1, JWT Bearer, lỗi trả theo bộ lọc chung.' },
      { path: 'scenarios/debt-payment.md', status: 'needs-human', modules: ['M05'], source: 'review-docs/08', body: 'Đại lý gửi bill, kế toán xác nhận, hệ thống phân bổ vào đơn.' },
    ] });
    const r = await bootstrapMemory(deps(async () => reply(out)));
    expect(r.proposed).toEqual(['scenarios/debt-payment.md']);
    expect(r.rejected[0]).toMatchObject({ path: 'project/api-conventions.md' });
    expect(store.list().find((n) => n.path === 'project/api-conventions.md')!.status).toBe('confirmed');
  });

  it('retries invalid replies (e.g. an attempt to write confirmed) then fails clearly', async () => {
    let calls = 0;
    const bad = JSON.stringify({ notes: [{ path: 'project/x.md', status: 'confirmed', modules: [], source: 's', body: 'x'.repeat(30) }] });
    await expect(bootstrapMemory(deps(async () => { calls++; return reply(bad); }))).rejects.toThrow(/no valid reply/);
    expect(calls).toBe(1 + claude.retry.bad_output);
  });
});
