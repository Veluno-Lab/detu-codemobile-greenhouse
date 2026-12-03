import type { ImpactAnalysis } from '../analysis/analyzer.js';
import type { Comparison } from '../screenshot/compare.js';
import type { ScreenshotRun } from '../screenshot/engine.js';
import type { TestOutcome } from '../testing/suite.js';
import { validateJobReport } from '../schemas.js';
import type { JobStatus } from './status.js';

interface ImpactRow {
  module: string;
  web_change: string;
  mobile_impact: 'yes' | 'no' | 'unsure';
  platforms: string[];
  action: string;
  ui_change?: boolean;
  confidence: string;
  evidence: string[];
}

export interface ReportInput {
  jobId: number;
  status: JobStatus;
  engineMode: 'claude' | 'mock';
  repos: Array<'be' | 'fe'>;
  shas: string[];
  detectedAt: Date;
  finishedAt: Date;
  impact: ImpactAnalysis;
  zalo: { summary: string; changedFiles: string[]; ran: boolean };
  native: { state: 'ready' | 'disabled' | 'not_initialized'; summary?: string };
  tests: TestOutcome[];
  screenshots?: ScreenshotRun;
  extraIssues: string[]; // guard reverts, coder questions, denied tools, dependency changes, pause reasons
  prUrl: string | null;
}

export interface JobReport {
  job_id: number;
  status: JobStatus;
  engine_mode: 'claude' | 'mock';
  trigger: { repos: Array<'be' | 'fe'>; shas: string[] };
  timing: { detected_at: string; finished_at: string };
  business_changes: Array<{ module: string; before: string; after: string }>;
  mobile_results: { zalo: PlatformResult; native: PlatformResult; unchanged: string[]; not_done: string[] };
  tests: Array<{ name: string; kind: string; result: string; note?: string }>;
  manual_tests: Array<{ feature: string; steps: string[]; expected: string; reason: string }>;
  ui_changes: Array<{ module: string; platform: 'zalo' | 'native'; before: string; after: string; environment: string }>;
  open_issues: string[];
  pr_url: string | null;
}
interface PlatformResult {
  updated_modules: string[];
  summary: string;
}

const rows = (impact: ImpactAnalysis): ImpactRow[] => (impact.impacts ?? []) as unknown as ImpactRow[];
const uniq = <T>(a: T[]): T[] => [...new Set(a)];

/** Checks that only a person on a real Zalo account/device can do. Generated from the facts, not by the model. */
export function manualTestsFor(impact: ImpactAnalysis): JobReport['manual_tests'] {
  return rows(impact)
    .filter((r) => r.mobile_impact === 'yes' && r.platforms.includes('zalo') && r.ui_change === true)
    .map((r) => ({
      feature: `${r.module}: ${r.action}`.slice(0, 160),
      steps: [
        'Mở Mini App trong Zalo (bản Testing) bằng tài khoản thử của vai trò liên quan.',
        `Thực hiện luồng bị ảnh hưởng: ${r.web_change}`.slice(0, 220),
        'So sánh với ảnh Before/After trong báo cáo và với hành vi tương ứng trên web.',
      ],
      expected: r.action.slice(0, 220),
      reason: 'Mini App chạy trong Zalo thật (SDK, đăng nhập, thiết bị); server chỉ kiểm tra bằng trình duyệt giả lập di động.',
    }));
}

/** Facts -> report. Text fields can later be improved by the report-writer; numbers, labels and status never are. */
export function buildReport(i: ReportInput): JobReport {
  const all = rows(i.impact);
  const yes = all.filter((r) => r.mobile_impact === 'yes');
  const unsure = all.filter((r) => r.mobile_impact === 'unsure');
  const needs = ((i.impact.needs_human ?? []) as Array<{ question: string }>).map((n) => n.question);

  const nativeSummary =
    i.native.state === 'disabled' ? 'Tắt trong cấu hình (workflow.platforms.native.enabled=false)' : i.native.state === 'not_initialized' ? 'apps/mobile chưa được khởi tạo' : (i.native.summary ?? 'Không có thay đổi native');

  const ui: JobReport['ui_changes'] = (i.screenshots?.items ?? [])
    .filter((s) => s.status === 'changed' && s.comparison)
    .map((s) => ({
      module: all.find((r) => r.ui_change && r.mobile_impact === 'yes')?.module ?? 'unknown',
      platform: 'zalo' as const,
      before: `screens/${s.name}-compare.png (trái)`,
      after: `screens/${s.name}-compare.png (giữa)`,
      environment: i.screenshots!.environment,
    }));

  const report: JobReport = {
    job_id: i.jobId,
    status: i.status,
    engine_mode: i.engineMode,
    trigger: { repos: i.repos, shas: i.shas },
    timing: { detected_at: i.detectedAt.toISOString(), finished_at: i.finishedAt.toISOString() },
    business_changes: all.filter((r) => r.mobile_impact !== 'no').map((r) => ({ module: r.module, before: '—', after: r.web_change })),
    mobile_results: {
      zalo: { updated_modules: i.zalo.ran ? uniq(yes.filter((r) => r.platforms.includes('zalo')).map((r) => r.module)) : [], summary: i.zalo.ran ? i.zalo.summary || `Đã sửa ${i.zalo.changedFiles.length} tệp` : 'Không cần thay đổi' },
      native: { updated_modules: [], summary: nativeSummary },
      unchanged: uniq(all.filter((r) => r.mobile_impact === 'no' && r.module !== 'unknown' && !all.some((x) => x.module === r.module && x.mobile_impact !== 'no')).map((r) => r.module)),
      not_done: [...unsure.map((r) => `${r.module}: ${r.action} (cần xác nhận nghiệp vụ)`), ...yes.filter((r) => r.platforms.includes('native') && i.native.state !== 'ready').map((r) => `${r.module}: phần native (${nativeSummary})`)],
    },
    tests: i.tests.map((t) => ({ name: t.name, kind: t.kind, result: t.result, ...(t.note ? { note: t.note } : {}) })),
    manual_tests: manualTestsFor(i.impact),
    ui_changes: ui,
    open_issues: uniq([...needs, ...i.extraIssues, ...(i.screenshots?.note && ui.length === 0 && yes.some((r) => r.ui_change) ? [`Không có ảnh giao diện: ${i.screenshots.note}`] : [])]),
    pr_url: i.prUrl,
  };
  const v = validateJobReport(report);
  if (!v.ok) throw new Error(`internal error: report does not match schema: ${v.errors.slice(0, 4).join('; ')}`);
  return report;
}

/** Apply text-only improvements from the report-writer; unknown modules and any non-text field are ignored. */
export function applyWriterText(report: JobReport, w: { business_changes?: Array<{ module: string; before: string; after: string }>; mobile_summary?: string }): JobReport {
  const out: JobReport = { ...report, business_changes: report.business_changes.map((b) => ({ ...b })) };
  for (const wb of w.business_changes ?? []) {
    const target = out.business_changes.find((b) => b.module === wb.module);
    if (target && typeof wb.before === 'string' && typeof wb.after === 'string') {
      target.before = wb.before.slice(0, 400);
      target.after = wb.after.slice(0, 400);
    }
  }
  if (typeof w.mobile_summary === 'string' && w.mobile_summary.trim() && out.mobile_results.zalo.updated_modules.length) out.mobile_results.zalo = { ...out.mobile_results.zalo, summary: w.mobile_summary.slice(0, 600) };
  return out;
}

export interface Comparisons {
  items: Array<{ name: string; comparison?: Comparison }>;
}
