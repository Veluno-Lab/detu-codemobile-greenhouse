import type { Db } from '../db/index.js';
import type { Logger } from '../config/logger.js';
import type { Redactor } from '../config/redact.js';
import type { Notifier } from '../notify/telegram.js';
import type { JobQueue, JobRow } from '../queue/queue.js';
import type { Classification } from './limits.js';
import { formatDuration, formatLocal } from './limits.js';
import type { EngineState } from './state.js';

export interface AlertsDeps {
  db: Db;
  state: EngineState;
  queue: JobQueue;
  notifier: Notifier;
  logger: Logger;
  redact: Redactor;
  backoffMinutes: number;
  timezone: string;
  engineAlerts: boolean; // telegram.send_engine_alerts
  failureAlerts: boolean; // telegram.send_failure_alerts
  now?: () => Date;
}

const BUCKET_MS = 6 * 3600 * 1000;

/**
 * Reacts to Claude being unavailable (quota exhausted before reset, not logged in) and to job failures:
 * pauses the queue, defers the job, and tells the Telegram group - once per episode, not once per retry.
 */
export class EngineAlerts {
  private readonly now: () => Date;
  constructor(private readonly d: AlertsDeps) {
    this.now = d.now ?? (() => new Date());
  }

  /** Insert-then-send; if sending fails the key is released so the next attempt can alert again. */
  async sendOnce(key: string, text: string, enabled = true): Promise<boolean> {
    if (!enabled) return false;
    const ins = this.d.db.prepare('INSERT OR IGNORE INTO notifications_sent(key, sent_at) VALUES(?, ?)').run(key, this.now().toISOString());
    if (Number(ins.changes) === 0) return false;
    try {
      await this.d.notifier.send(text);
      return true;
    } catch (e) {
      this.d.db.prepare('DELETE FROM notifications_sent WHERE key = ?').run(key);
      this.d.logger.error('alert not delivered', { key, error: e });
      return false;
    }
  }

  async onEngineFailure(job: JobRow, step: string, cls: Extract<Classification, { kind: 'rate_limited' | 'auth_failed' }>): Promise<void> {
    const now = this.now();
    const tz = this.d.timezone;
    const raw = this.d.redact(cls.message).slice(0, 300);

    if (cls.kind === 'auth_failed') {
      this.d.state.pauseManual('auth_failed');
      this.d.queue.deferForEngine(job.id, now, 'engine_auth_failed');
      await this.sendOnce(
        `auth_failed:${Math.floor(now.getTime() / BUCKET_MS)}`,
        [
          '🔐 CLAUDE CHƯA ĐĂNG NHẬP / TOKEN HẾT HẠN',
          `Job #${job.id} dừng ở bước: ${step}.`,
          'Hệ thống đã tạm dừng toàn bộ job. Cần đăng nhập lại Claude trên server (chạy `claude auth login`). Sau khi đăng nhập, hệ thống tự chạy tiếp ở lần kiểm tra kế tiếp (hoặc chạy `agent resume` để chạy ngay).',
          `Thông báo gốc: ${raw}`,
        ].join('\n'),
        this.d.engineAlerts,
      );
      return;
    }

    if (cls.reason === 'credit_balance') {
      this.d.state.pauseManual('credit_balance');
      this.d.queue.deferForEngine(job.id, now, 'engine_credit_balance');
      await this.sendOnce(
        `credit_balance:${Math.floor(now.getTime() / BUCKET_MS)}`,
        [
          '⚠️ CLAUDE BÁO HẾT CREDIT (không tự reset theo giờ)',
          `Job #${job.id} dừng ở bước: ${step}.`,
          'Cần xử lý thủ công: nạp credit hoặc đổi cách xác thực (docs/05), rồi chạy `agent resume`.',
          `Thông báo gốc: ${raw}`,
        ].join('\n'),
        this.d.engineAlerts,
      );
      return;
    }

    // Usage limit before the reset time: wait until reset (or back off if the time is unknown).
    const known = cls.resetAt !== undefined;
    const resumeAt = cls.resetAt ?? new Date(now.getTime() + this.d.backoffMinutes * 60_000);
    this.d.state.pauseUntil(resumeAt, 'rate_limited');
    this.d.queue.deferForEngine(job.id, resumeAt, 'engine_rate_limited');
    const key = known
      ? `rate_limited:${resumeAt.toISOString().slice(0, 16)}`
      : `rate_limited:unknown:${Math.floor(now.getTime() / BUCKET_MS)}`;
    const when = known
      ? `Dự kiến reset: ${formatLocal(resumeAt, tz)} (${tz}), còn khoảng ${formatDuration(resumeAt.getTime() - now.getTime())}.`
      : `Chưa xác định được giờ reset từ thông báo của Claude; hệ thống sẽ thử lại sau ${this.d.backoffMinutes} phút.`;
    await this.sendOnce(
      key,
      [
        '⏳ CLAUDE ĐÃ HẾT HẠN MỨC SỬ DỤNG (chưa tới giờ reset)',
        `Job #${job.id} tạm dừng ở bước: ${step}.`,
        when,
        `Các job đang chờ: ${this.d.queue.waitingCount()}. Hệ thống tự tạm dừng và sẽ tự chạy lại, không cần thao tác.`,
        `Thông báo gốc: ${raw}`,
      ].join('\n'),
      this.d.engineAlerts,
    );
  }

  /** Found by the periodic `claude auth status` check (no job involved). */
  async onLoginLost(): Promise<void> {
    if (!this.d.state.pauseInfo(this.now()).paused) this.d.state.pauseManual('auth_failed');
    await this.sendOnce(
      `auth_failed:${Math.floor(this.now().getTime() / BUCKET_MS)}`,
      ['🔐 CLAUDE ĐÃ ĐĂNG XUẤT / PHIÊN ĐĂNG NHẬP HẾT HẠN', 'Hệ thống tạm dừng các job. Đăng nhập lại trên server bằng `claude auth login`; hệ thống sẽ tự chạy tiếp.'].join('\n'),
      this.d.engineAlerts,
    );
  }

  async onLoginExpiring(expiresAt: Date): Promise<void> {
    const now = this.now();
    const days = Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000));
    await this.sendOnce(
      `login_expiry:${now.toISOString().slice(0, 10)}`,
      [`🕑 Phiên đăng nhập Claude sẽ hết hạn lúc ${formatLocal(expiresAt, this.d.timezone)} (${this.d.timezone}), còn khoảng ${days} ngày.`, 'Hãy đăng nhập lại trước thời điểm này (`claude auth login`) để các job không bị dừng.'].join('\n'),
      this.d.engineAlerts,
    );
  }

  async onProbeFailed(error: string): Promise<void> {
    await this.sendOnce(
      `auth_probe_failed:${this.now().toISOString().slice(0, 10)}`,
      `⚠️ Không đọc được trạng thái đăng nhập Claude (\`claude auth status\`): ${this.d.redact(error).slice(0, 200)}. Kiểm tra đường dẫn CLI (CLAUDE_CLI_PATH).`,
      this.d.engineAlerts,
    );
  }

  /** Call after any successful Claude run; announces recovery once after an incident. */
  async onEngineSuccess(): Promise<void> {
    const pending = this.d.state.recoveryPending();
    if (!pending) return;
    this.d.state.clearRecovery();
    this.d.db.prepare("DELETE FROM notifications_sent WHERE key LIKE 'rate_limited:unknown:%' OR key LIKE 'auth_failed:%' OR key LIKE 'credit_balance:%'").run();
    await this.sendOnce(`recovered:${this.now().toISOString()}`, `✅ Claude đã hoạt động trở lại (sự cố trước đó: ${pending}). Các job đang chờ sẽ được xử lý tiếp.`, this.d.engineAlerts);
  }

  async onJobFailed(job: JobRow, step: string | null, error: string): Promise<void> {
    await this.sendOnce(
      `job_failed:${job.id}:${job.attempts}`,
      [`❌ JOB #${job.id} THẤT BẠI`, `Bước: ${step ?? '(chưa bắt đầu)'}`, `Lỗi: ${this.d.redact(error).slice(0, 500)}`].join('\n'),
      this.d.failureAlerts,
    );
  }
}
