import type { JobReport } from '../report/build.js';
import type { PrContent } from './publish.js';

const KIND: Record<string, string> = { real: 'thật', mock: 'mock', simulated: 'giả lập', not_run: 'không chạy' };

/** PR text for reviewers. No secrets, no raw model output: only facts the pipeline computed. */
export function buildPrContent(r: JobReport, reasons: string[], opts: { checksFailed: boolean; be?: string; fe?: string }): PrContent {
  const tag = [opts.be && `BE ${opts.be.slice(0, 7)}`, opts.fe && `FE ${opts.fe.slice(0, 7)}`].filter(Boolean).join(', ');
  const title = `${opts.checksFailed ? '[CẦN XỬ LÝ] ' : ''}Đồng bộ Zalo Mini App với Web (${tag}) – job #${r.job_id}`;
  const L: string[] = [];
  L.push(`> Draft do **GreenHouse Mobile Agent** tạo tự động (job #${r.job_id}). Agent không tự merge: cần người review.`);
  if (opts.checksFailed) L.push('', '**⚠️ Có kiểm tra bắt buộc KHÔNG đạt.** PR này đẩy lên để người tiếp quản xử lý, không merge khi chưa sửa.');
  if (r.engine_mode === 'mock') L.push('', '**⚠️ Chạy bằng engine MOCK: không phải kết quả thật.**');
  L.push('', '## Thay đổi từ Web', ...(r.business_changes.length ? r.business_changes.map((b) => `- **${b.module}**: ${b.before !== '—' ? `${b.before} → ` : ''}${b.after}`) : ['- (không có)']));
  L.push('', '## Kết quả cập nhật mobile', `- Zalo Mini App: ${r.mobile_results.zalo.summary}`, `- Native: ${r.mobile_results.native.summary}`);
  if (reasons.length) L.push('', '## Trạng thái', ...reasons.map((x) => `- ${x}`));
  L.push('', '## Kiểm thử', '| Hạng mục | Loại | Kết quả | Ghi chú |', '|---|---|---|---|', ...r.tests.map((t) => `| ${t.name} | ${KIND[t.kind] ?? t.kind} | ${t.result} | ${(t.note ?? '').replace(/\|/g, '/').slice(0, 160)} |`));
  L.push('', '_"thật" = lệnh được chạy thật, không có nghĩa là đã test E2E với dữ liệu thật._');
  if (r.manual_tests.length) {
    L.push('', '## Cần kiểm thử thủ công');
    for (const m of r.manual_tests) L.push(`- **${m.feature}**`, ...m.steps.map((s, i) => `  ${i + 1}. ${s}`), `  - Mong đợi: ${m.expected}`);
  }
  if (r.open_issues.length) L.push('', '## Cần người xác nhận / vấn đề còn lại', ...r.open_issues.map((x) => `- ${x}`));
  L.push('', '## Nguồn', `- Web: ${r.trigger.repos.join(', ')} @ ${r.trigger.shas.map((s) => s.slice(0, 7)).join(', ')}`);
  return { title: title.slice(0, 200), body: L.join('\n').slice(0, 60000) };
}
