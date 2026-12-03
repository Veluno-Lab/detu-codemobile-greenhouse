import { ConfigError, describeConfig } from '../config/load.js';
import { bootstrap } from '../bootstrap.js';
import { formatLocal } from '../engine/limits.js';

const USAGE = `agent <command>
  status            trạng thái hàng đợi + engine
  jobs              20 job gần nhất
  job <id>          chi tiết một job
  retry <id>        xếp lại job failed/partial/cancelled
  pause | resume    tạm dừng / chạy tiếp toàn bộ job (resume cũng gỡ tạm dừng do Claude hết hạn mức/đăng nhập)
  config check      kiểm tra cấu hình và secret (không in giá trị secret)
  config show       in cấu hình (che secret)
  test-telegram     gửi một tin thử vào group`;

async function run(argv: string[]): Promise<number> {
  const [cmd, arg] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(USAGE); return 0; }
  const app = bootstrap();
  const tz = app.config.claude.rate_limit.assume_timezone;
  switch (cmd) {
    case 'status': {
      const p = app.state.pauseInfo(new Date());
      console.log(JSON.stringify({
        queue: app.queue.stats(),
        engine: { paused: p.paused, reason: p.reason ?? null, until: p.until ? `${formatLocal(p.until, tz)} (${tz})` : null },
      }, null, 2));
      return 0;
    }
    case 'jobs':
      for (const j of app.queue.list()) console.log(`#${j.id}\t${j.status}\t${j.step ?? '-'}\tattempts=${j.attempts}\t${j.created_at}\t${j.last_failure ?? ''}`);
      return 0;
    case 'job': {
      const j = app.queue.get(Number(arg));
      if (!j) { console.error('không có job'); return 1; }
      console.log(JSON.stringify(j, null, 2));
      return 0;
    }
    case 'retry':
      if (!app.queue.retry(Number(arg))) { console.error('không retry được (job không ở trạng thái failed/partial/cancelled)'); return 1; }
      console.log('đã xếp lại');
      return 0;
    case 'pause': app.state.pauseManual('manual'); console.log('đã tạm dừng'); return 0;
    case 'resume': {
      app.state.resume();
      const n = app.queue.releaseEngineDeferred();
      console.log(`đã chạy tiếp (${n} job đang chờ giờ reset được thả ngay)`);
      return 0;
    }
    case 'config':
      if (arg === 'show') { console.log(JSON.stringify(describeConfig(app.config, app.secrets), null, 2)); return 0; }
      if (app.problems.length) { app.problems.forEach((p) => console.error(`- ${p}`)); return 1; }
      console.log('cấu hình hợp lệ');
      return 0;
    case 'test-telegram':
      await app.notifier.send('✅ Tin thử từ GreenHouse Mobile Agent.');
      console.log('đã gửi (hoặc đã log nếu Telegram tắt)');
      return 0;
    default:
      console.error(USAGE);
      return 2;
  }
}

run(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
  console.error(e instanceof ConfigError ? e.message : e);
  process.exit(1);
});
