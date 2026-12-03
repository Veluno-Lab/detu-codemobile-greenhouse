import { describe, expect, it } from 'vitest';
import { applyWriterText, buildReport, manualTestsFor } from '../src/report/build.js';
import { formatReport } from '../src/report/format.js';
import { computeStatus, type StatusInput } from '../src/report/status.js';
import type { TestOutcome } from '../src/testing/suite.js';
import { Worker } from '../src/workflow/worker.js';
import { validateJobReport } from '../src/schemas.js';
import { makeApp, sha } from './helpers.js';

const pass = (n: string, required = true): TestOutcome => ({ name: n, kind: 'real', result: 'pass', required });
const base = (o: Partial<StatusInput> = {}): StatusInput => ({
  mobileChangeRequired: true, needsHuman: 0, engineMode: 'claude', analysisSource: 'claude', committed: true, codingFailed: false, secretBlocked: false,
  tests: [pass('typecheck'), pass('build')], manualTests: 0, guardViolations: 0, prOpened: true, dryRun: false, ...o,
});

describe('computeStatus: the verdict can never be better than the evidence', () => {
  it('SUCCESS only when everything required is green and nothing is left for a human', () => {
    expect(computeStatus(base()).status).toBe('SUCCESS');
  });
  it.each<[string, Partial<StatusInput>, string]>([
    ['required check red', { tests: [{ ...pass('typecheck'), result: 'fail' }] }, 'FAILED'],
    ['secret blocked', { secretBlocked: true, committed: false }, 'FAILED'],
    ['coding failed', { codingFailed: true, committed: false }, 'FAILED'],
    ['required check could not run', { tests: [{ ...pass('build'), result: 'blocked' }] }, 'PARTIAL_SUCCESS'],
    ['mock engine is never a real success', { engineMode: 'mock' }, 'PARTIAL_SUCCESS'],
    ['mock analysis', { analysisSource: 'mock' }, 'PARTIAL_SUCCESS'],
    ['open business question', { needsHuman: 1 }, 'PARTIAL_SUCCESS'],
    ['manual test needed (real Zalo/device)', { manualTests: 2 }, 'PARTIAL_SUCCESS'],
    ['edits had to be reverted', { guardViolations: 1 }, 'PARTIAL_SUCCESS'],
    ['dry run', { dryRun: true, prOpened: false }, 'PARTIAL_SUCCESS'],
    ['PR could not be opened', { prOpened: false }, 'PARTIAL_SUCCESS'],
    ['review flags (repaired by Claude / tests modified)', { reviewFlags: ['x'] }, 'PARTIAL_SUCCESS'],
    ['change required but nothing committed', { committed: false }, 'PARTIAL_SUCCESS'],
  ])('%s -> %s', (_n, over, want) => expect(computeStatus(base(over)).status).toBe(want));
  it('optional checks failing/blocked do not block SUCCESS (E2E is reported as blocked)', () => {
    expect(computeStatus(base({ tests: [pass('a'), { name: 'E2E', kind: 'not_run', result: 'blocked', required: false }] })).status).toBe('SUCCESS');
  });
  it('no mobile change: informational, or PARTIAL when questions remain', () => {
    expect(computeStatus(base({ mobileChangeRequired: false, committed: false })).status).toBe('NO_MOBILE_CHANGE');
    expect(computeStatus(base({ mobileChangeRequired: false, committed: false, needsHuman: 2 })).status).toBe('PARTIAL_SUCCESS');
  });
});

const impact = (ui: boolean) => ({
  job_id: 1, range: {}, summary: 's', mobile_change_required: true, changes: [], needs_human: [{ question: 'Hỏi gì đó?', reason: 'r' }],
  impacts: [
    { module: 'M04', web_change: 'Thêm ghi chú', mobile_impact: 'yes', platforms: ['zalo'], action: 'Thêm ô ghi chú', ui_change: ui, confidence: 'inferred', evidence: ['a', 'b'] },
    { module: 'M12', web_change: 'xuất excel', mobile_impact: 'no', platforms: [], action: 'không', confidence: 'confirmed', evidence: ['c'] },
    { module: 'M11', web_change: 'tiêu đề', mobile_impact: 'unsure', platforms: ['zalo'], action: 'chờ', confidence: 'needs-human', evidence: ['d'] },
  ],
}) as never;
const input = (ui = true) => ({
  jobId: 3, status: 'PARTIAL_SUCCESS' as const, engineMode: 'claude' as const, repos: ['be' as const], shas: [sha(5)], detectedAt: new Date('2026-12-03T02:00:00Z'), finishedAt: new Date('2026-12-03T02:10:00Z'),
  impact: impact(ui), zalo: { summary: 'Thêm ô ghi chú', changedFiles: ['a'], ran: true }, native: { state: 'disabled' as const },
  tests: [pass('Zalo build'), { name: 'E2E', kind: 'not_run' as const, result: 'blocked' as const, required: false, note: 'chưa có môi trường' }], extraIssues: ['Đã hoàn tác X'], prUrl: null,
});

describe('buildReport / formatReport', () => {
  it('produces a schema-valid report with manual tests only for UI changes', () => {
    const r = buildReport(input(true));
    expect(validateJobReport(r).ok).toBe(true);
    expect(r.manual_tests).toHaveLength(1);
    expect(manualTestsFor(impact(false))).toEqual([]);
    expect(r.mobile_results.unchanged).toEqual(['M12']); // M04/M11 have yes/unsure rows, so they are not "unchanged"
    expect(r.mobile_results.not_done[0]).toContain('M11');
    expect(r.open_issues).toEqual(expect.arrayContaining(['Hỏi gì đó?', 'Đã hoàn tác X']));
  });
  it('the text follows the agreed sections and never overstates', () => {
    const text = formatReport(buildReport(input(true)), ['1 mục cần kiểm thử thủ công']);
    for (const h of ['1. THÔNG TIN CẬP NHẬT', '2. THAY ĐỔI NGHIỆP VỤ', '3. KẾT QUẢ CẬP NHẬT MOBILE', '4. KẾT QUẢ KIỂM THỬ', '5. CẦN KIỂM THỬ THỦ CÔNG', '6. GIAO DIỆN', '7. VẤN ĐỀ CÒN TỒN TẠI', '8. KẾT LUẬN: PARTIAL SUCCESS']) expect(text).toContain(h);
    expect(text).toContain('E2E [không chạy]: ⛔ bị chặn');
    expect(text).toContain('không có nghĩa là đã test E2E');
    expect(text).toContain('passed 1 · failed 0 · skipped 0 · blocked 1');
  });
  it('times are shown in the local zone, not raw UTC', () => {
    const text = formatReport(buildReport(input(true)), [], 'Asia/Ho_Chi_Minh');
    expect(text).toContain('09:00 03/12/2026');
    expect(text).not.toContain('2026-12-03T02:00:00');
  });
  it('mock runs are loudly labelled', () => {
    expect(formatReport(buildReport({ ...input(), engineMode: 'mock' }))).toContain('engine MOCK');
  });
  it('the report-writer may change wording only: status, tests and unknown modules are untouched', () => {
    const r = buildReport(input(true));
    const w = applyWriterText(r, { business_changes: [{ module: 'M04', before: 'Trước', after: 'Sau' }, { module: 'M99', before: 'x', after: 'y' }], mobile_summary: 'Tóm tắt mới', ...({ status: 'SUCCESS', tests: [] } as object) });
    expect(w.status).toBe('PARTIAL_SUCCESS');
    expect(w.tests).toEqual(r.tests);
    expect(w.business_changes.find((b) => b.module === 'M04')).toMatchObject({ before: 'Trước', after: 'Sau' });
    expect(w.business_changes.some((b) => b.module === 'M99')).toBe(false);
    expect(w.mobile_results.zalo.summary).toBe('Tóm tắt mới');
  });
});

describe('Worker keeps the lease alive while a long step runs', () => {
  it('heartbeats during the handler so a slow Claude step is not mistaken for a dead worker', async () => {
    const a = makeApp();
    let beats = 0;
    const orig = a.queue.heartbeat.bind(a.queue);
    a.queue.heartbeat = (id: number) => { beats++; orig(id); };
    a.queue.enqueueEvent({ repo: 'be', ref: 'refs/heads/main', beforeSha: sha(1), headSha: sha(2), kind: 'push' });
    const w = new Worker({ queue: a.queue, state: a.state, alerts: a.alerts, logger: a.logger, workerId: 'w', retryDelaySeconds: 0, heartbeatMs: 15, handler: async () => { await new Promise((r) => setTimeout(r, 120)); return { status: 'succeeded' }; }, now: a.clock.now });
    await w.tick();
    expect(beats).toBeGreaterThanOrEqual(3);
    expect(a.queue.get(1)!.status).toBe('succeeded');
  });
  it('a result flagged "reported" does not trigger a second, short failure alert', async () => {
    const a = makeApp();
    a.queue.enqueueEvent({ repo: 'be', ref: 'refs/heads/main', beforeSha: sha(1), headSha: sha(2), kind: 'push' });
    const w = new Worker({ queue: a.queue, state: a.state, alerts: a.alerts, logger: a.logger, workerId: 'w', retryDelaySeconds: 0, handler: async () => ({ status: 'failed', error: 'x', reported: true }), now: a.clock.now });
    await w.tick();
    expect(a.notifier.sent).toEqual([]);
  });
});
