import type { TestOutcome } from '../testing/suite.js';

export type JobStatus = 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' | 'NO_MOBILE_CHANGE';

export interface StatusInput {
  mobileChangeRequired: boolean;
  needsHuman: number; // open questions from the analysis
  engineMode: 'claude' | 'mock';
  analysisSource: 'rules' | 'claude' | 'mock';
  committed: boolean; // a commit exists on the agent branch
  codingFailed: boolean; // Claude could not finish the mandatory Zalo step
  secretBlocked: boolean;
  tests: TestOutcome[];
  manualTests: number; // checks only a human on a real device can do
  guardViolations: number; // out-of-scope edits or deleted tests that had to be reverted
  prOpened: boolean;
  dryRun: boolean;
  /** Things that make the result worth a closer human look even if every check is green. */
  reviewFlags?: string[];
}

/**
 * The ONE place that decides the verdict. Claude never sets it, and it can never be better than the evidence:
 *  FAILED  - nothing usable was produced, or a required check is red
 *  PARTIAL - usable work exists but a human still has to look (open questions, manual tests, blocked required checks, mock engine, reverted edits)
 *  SUCCESS - committed work, every required check green, nothing left for a human
 */
export function computeStatus(i: StatusInput): { status: JobStatus; reasons: string[] } {
  const reasons: string[] = [];

  if (!i.mobileChangeRequired) {
    if (i.needsHuman > 0) return { status: 'PARTIAL_SUCCESS', reasons: [`${i.needsHuman} câu hỏi nghiệp vụ cần người xác nhận trước khi biết có cần đổi mobile không`] };
    return { status: 'NO_MOBILE_CHANGE', reasons: ['Thay đổi web không ảnh hưởng mobile'] };
  }

  if (i.secretBlocked) return { status: 'FAILED', reasons: ['Diff chứa nội dung giống secret: đã chặn commit'] };
  if (i.codingFailed) return { status: 'FAILED', reasons: ['Claude không hoàn thành bước coding Zalo Mini App (bắt buộc)'] };
  if (!i.committed) return { status: 'PARTIAL_SUCCESS', reasons: ['Cần đổi mobile nhưng Claude không tạo thay đổi hợp lệ nào (sau khi hoàn tác phần ngoài phạm vi)'] };

  const requiredFailed = i.tests.filter((t) => t.required && t.result === 'fail');
  if (requiredFailed.length) return { status: 'FAILED', reasons: requiredFailed.map((t) => `Kiểm tra bắt buộc không đạt: ${t.name}`) };

  const requiredNotDone = i.tests.filter((t) => t.required && t.result !== 'pass');
  if (requiredNotDone.length) reasons.push(...requiredNotDone.map((t) => `Kiểm tra bắt buộc chưa chạy được: ${t.name} (${t.result})`));
  if (i.engineMode === 'mock' || i.analysisSource === 'mock') reasons.push('Chạy bằng engine mock: không tính là kết quả thật');
  if (i.needsHuman > 0) reasons.push(`${i.needsHuman} câu hỏi nghiệp vụ cần người xác nhận`);
  if (i.manualTests > 0) reasons.push(`${i.manualTests} mục cần kiểm thử thủ công trên Zalo/thiết bị thật`);
  if (i.guardViolations > 0) reasons.push(`${i.guardViolations} thay đổi ngoài phạm vi / xóa test đã bị hoàn tác`);
  for (const f of i.reviewFlags ?? []) reasons.push(f);
  if (i.dryRun) reasons.push('dry_run: chưa đẩy nhánh và chưa tạo PR');
  else if (!i.prOpened) reasons.push('Chưa tạo được Pull Request');

  return reasons.length ? { status: 'PARTIAL_SUCCESS', reasons } : { status: 'SUCCESS', reasons: ['Hoàn thành, mọi kiểm tra bắt buộc đạt'] };
}
