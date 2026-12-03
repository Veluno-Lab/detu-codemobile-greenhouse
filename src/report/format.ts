import { formatLocal } from '../engine/limits.js';
import type { JobReport } from './build.js';

const ICON: Record<string, string> = { SUCCESS: '✅', PARTIAL_SUCCESS: '🟡', FAILED: '❌', NO_MOBILE_CHANGE: 'ℹ️' };
const LABEL: Record<string, string> = { SUCCESS: 'SUCCESS', PARTIAL_SUCCESS: 'PARTIAL SUCCESS', FAILED: 'FAILED', NO_MOBILE_CHANGE: 'NO MOBILE CHANGE' };
const KIND: Record<string, string> = { real: 'thật', mock: 'mock', simulated: 'giả lập', not_run: 'không chạy' };
const RES: Record<string, string> = { pass: '✔ đạt', fail: '✘ KHÔNG đạt', skipped: '– bỏ qua', blocked: '⛔ bị chặn', not_run: '○ chưa chạy' };

/** Plain text for Telegram (no markdown parsing, so no escaping pitfalls). Split into messages by the notifier. */
export function formatReport(r: JobReport, reasons: string[] = [], tz = 'Asia/Ho_Chi_Minh'): string {
  const L: string[] = [];
  L.push(`GREENHOUSE MOBILE – DEVELOPMENT REPORT`, `${ICON[r.status]} ${LABEL[r.status]}  (job #${r.job_id})`);
  if (r.engine_mode === 'mock') L.push('⚠️ Chạy bằng engine MOCK: không phải kết quả thật.');
  for (const x of reasons) L.push(`• ${x}`);

  L.push('', '1. THÔNG TIN CẬP NHẬT');
  L.push(`Repo Web có thay đổi: ${r.trigger.repos.map((x) => (x === 'be' ? 'Backend' : 'Frontend')).join(', ')}`);
  L.push(`Commit: ${r.trigger.shas.map((s) => s.slice(0, 7)).join(', ')}`);
  L.push(`Phát hiện: ${formatLocal(new Date(r.timing.detected_at), tz)}  ·  Xong: ${formatLocal(new Date(r.timing.finished_at), tz)}  (${tz})`);

  L.push('', '2. THAY ĐỔI NGHIỆP VỤ');
  if (!r.business_changes.length) L.push('Không có thay đổi nghiệp vụ ảnh hưởng mobile.');
  for (const b of r.business_changes) L.push(`• ${b.module}: ${b.before !== '—' ? `${b.before} → ` : ''}${b.after}`);

  L.push('', '3. KẾT QUẢ CẬP NHẬT MOBILE');
  L.push(`Zalo Mini App: ${r.mobile_results.zalo.updated_modules.length ? `đã cập nhật ${r.mobile_results.zalo.updated_modules.join(', ')} – ` : ''}${r.mobile_results.zalo.summary}`);
  L.push(`Native (React Native): ${r.mobile_results.native.summary}`);
  if (r.mobile_results.unchanged.length) L.push(`Không cần đổi: ${r.mobile_results.unchanged.join(', ')}`);
  for (const n of r.mobile_results.not_done) L.push(`Chưa làm: ${n}`);
  if (r.pr_url) L.push(`Pull Request (draft): ${r.pr_url}`);

  L.push('', '4. KẾT QUẢ KIỂM THỬ');
  for (const t of r.tests) L.push(`• ${t.name} [${KIND[t.kind] ?? t.kind}]: ${RES[t.result] ?? t.result}${t.note ? ` – ${t.note}` : ''}`);
  const c = (k: string): number => r.tests.filter((t) => t.result === k).length;
  L.push(`Tổng: passed ${c('pass')} · failed ${c('fail')} · skipped ${c('skipped')} · blocked ${c('blocked')} · chưa chạy ${c('not_run')}`);
  L.push('Lưu ý: "thật" nghĩa là lệnh được chạy thật (không mock); không có nghĩa là đã test E2E với dữ liệu thật.');

  L.push('', '5. CẦN KIỂM THỬ THỦ CÔNG');
  if (!r.manual_tests.length) L.push('Không có.');
  for (const m of r.manual_tests) {
    L.push(`• ${m.feature}`, ...m.steps.map((s, i) => `   ${i + 1}) ${s}`), `   Mong đợi: ${m.expected}`, `   Vì sao: ${m.reason}`);
  }

  L.push('', '6. GIAO DIỆN (UI/UX)');
  if (!r.ui_changes.length) L.push('Không có ảnh so sánh.');
  for (const u of r.ui_changes) L.push(`• ${u.module} (${u.platform}): ảnh Trước | Sau | Khác biệt gửi kèm. Môi trường chụp: ${u.environment}`);

  L.push('', '7. VẤN ĐỀ CÒN TỒN TẠI');
  if (!r.open_issues.length) L.push('Không có.');
  for (const o of r.open_issues) L.push(`• ${o}`);

  L.push('', `8. KẾT LUẬN: ${LABEL[r.status]}`);
  return L.join('\n');
}
