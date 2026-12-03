import { ConfigError, describeConfig } from '../config/load.js';
import { bootstrap } from '../bootstrap.js';
import { formatLocal } from '../engine/limits.js';
import { buildClassifyConfig, classifyFiles, renderFileClassification, summarize } from '../analysis/classify.js';
import { changedFiles, commitLog } from '../analysis/diff.js';
import { prescreen } from '../analysis/prescreen.js';
import { EMPTY_TREE } from '../workspace/git.js';
import { readAuthStatus } from '../engine/auth-status.js';
import { analyzeChanges, AnalysisError } from '../analysis/analyzer.js';
import { executeEngineOrThrow, EngineUnavailableError } from '../engine/runner.js';
import { prepareJob } from '../workflow/prepare.js';
import { bootstrapMemory } from '../memory/bootstrap.js';
import { MemoryError } from '../memory/store.js';
import { join } from 'node:path';

const USAGE = `agent <command>
  status            trạng thái hàng đợi + engine
  jobs              20 job gần nhất
  job <id>          chi tiết một job
  retry <id>        xếp lại job failed/partial/cancelled
  pause | resume    tạm dừng / chạy tiếp toàn bộ job (resume cũng gỡ tạm dừng do Claude hết hạn mức/đăng nhập)
  config check      kiểm tra cấu hình và secret (không in giá trị secret)
  config show       in cấu hình (che secret)
  diff <be|fe> [base] [head]  (chỉ đọc) fetch repo web, phân loại thay đổi theo module/loại, in kết quả
  analyze --be <base>..<head> [--fe <base>..<head>]  chạy thật bước chuẩn bị + phân tích Claude cho một khoảng commit (gọi Claude, tốn hạn mức; không sửa/đẩy gì)
  memory list|show <path>|confirm <path>|history|restore <commit>|retrieve --modules M04,M11|bootstrap --docs <dir>  quản lý Memory (bootstrap gọi Claude, tốn hạn mức)
  claude-status     kiểm tra đăng nhập Claude (claude auth status; không tốn hạn mức, không in e-mail)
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
    case 'diff': {
      if (arg !== 'be' && arg !== 'fe') { console.error('dùng: agent diff <be|fe> [base] [head]'); return 2; }
      const cache = await app.workspace.syncCache(arg);
      const head = argv[3] ?? (await app.git(['rev-parse', `refs/heads/${app.config.github.repos[arg].branch}`], { gitDir: cache })).trim();
      const base = argv[2] ?? (await app.workspace.resolveBase(arg, cache, head, null)).base;
      const files = classifyFiles(arg, await changedFiles(app.git, cache, base ?? EMPTY_TREE, head), buildClassifyConfig(app.config.module_map, app.config.web_only_hints));
      console.log(`# ${arg} ${base?.slice(0, 7) ?? '(root)'}..${head.slice(0, 7)}`);
      if (base) for (const c of await commitLog(app.git, cache, base, head, 10)) console.log(`commit ${c.sha.slice(0, 7)} ${c.subject}`);
      console.log(renderFileClassification(files));
      console.log(JSON.stringify({ summary: summarize(files), prescreen: prescreen(files) }, null, 2));
      return 0;
    }
    case 'analyze': {
      const flag = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
      const ranges = { be: flag('--be'), fe: flag('--fe') };
      if (!ranges.be && !ranges.fe) { console.error('dùng: agent analyze --be <base>..<head> [--fe <base>..<head>]'); return 2; }
      for (const key of ['be', 'fe'] as const) {
        const r = ranges[key];
        if (!r) continue;
        const [base, head] = r.split('..');
        if (!base || !head) { console.error(`--${key} cần dạng <base>..<head>`); return 2; }
        const res = app.queue.enqueueEvent({ repo: key, ref: `refs/heads/${app.config.github.repos[key].branch}`, beforeSha: base, headSha: head, kind: 'push' });
        if (!res.accepted) { console.error(`${key}: ${res.reason} (commit này đã có trong DB; dùng DATA_DIR khác để chạy lại)`); return 1; }
      }
      const job = app.queue.claimJob(app.queue.list(1)[0]!.id, 'cli-analyze');
      if (!job) { console.error('không claim được job'); return 1; }
      const runOpts = { cliPath: app.config.claude.cli_path, flags: app.config.claude.cli_flags, authMode: app.config.claude.auth_mode, secrets: app.secrets };
      try {
        const prep = await prepareJob(job, { db: app.db, queue: app.queue, workspace: app.workspace, git: app.git, config: app.config });
        console.error(`workspace: ${prep.workspace.dir}  nhánh mobile: ${prep.workspace.branch}`);
        for (const n of prep.notes) console.error(`note: ${n}`);
        await app.memory.ensure();
        const mods = [...new Set(prep.files.map((f) => f.module))];
        const memoryNotes = app.memory.render(app.memory.retrieve({ modules: mods, keywords: prep.files.map((f) => f.path.split('/').pop()!.replace(/\..*$/, '')), maxNotes: app.config.memory.retrieval.max_notes, maxChars: app.config.memory.retrieval.max_chars }), app.lessons.recent(mods));
        const out = await analyzeChanges(job, prep, {
          memoryNotes,
          runEngine: (req) => executeEngineOrThrow(req, runOpts, () => new Date(), tz),
          runtimeDir: app.runtimeDir, schemaPath: join(app.schemaDir, 'impact-analysis.schema.json'),
          jobDataDir: join(app.dataDir, 'jobs', String(job.id)), config: app.config, logger: app.logger, redact: app.redact,
        });
        console.log(JSON.stringify({ source: out.source, attempts: out.attempts, meta: out.meta, impact: out.impact }, null, 2));
        app.queue.complete(job.id, 'cancelled', { error: 'analyze-only debug run' });
        return 0;
      } catch (e) {
        if (e instanceof EngineUnavailableError) { await app.alerts.onEngineFailure(app.queue.get(job.id)!, e.step, e.classification); console.error(`Claude không dùng được: ${e.classification.kind} - ${e.classification.message}`); return 3; }
        app.queue.complete(job.id, 'failed', { error: (e as Error).message });
        console.error(e instanceof AnalysisError ? `phân tích thất bại (${e.kind}): ${e.message}` : e);
        return 1;
      }
    }
    case 'memory': {
      await app.memory.ensure();
      const m = arg;
      try {
        if (m === 'list') { for (const n of app.memory.list()) console.log(`${n.status.padEnd(11)} ${n.path}\t${n.modules.join(',')}`); return 0; }
        if (m === 'show') { const n = app.memory.list().find((x) => x.path === argv[2]); if (!n) { console.error('không có ghi chú'); return 1; } console.log(app.memory.render([n])); return 0; }
        if (m === 'confirm') { const n = await app.memory.confirm(argv[2] ?? ''); console.log(`đã xác nhận ${n.path}`); return 0; }
        if (m === 'history') { for (const h of await app.memory.history()) console.log(`${h.commit.slice(0, 7)} ${h.date} ${h.subject}`); return 0; }
        if (m === 'restore') { await app.memory.restore(argv[2] ?? ''); console.log('đã khôi phục (commit mới)'); return 0; }
        if (m === 'retrieve') {
          const mods = (argv[argv.indexOf('--modules') + 1] ?? '').split(',').filter(Boolean);
          console.log(app.memory.render(app.memory.retrieve({ modules: mods, maxNotes: app.config.memory.retrieval.max_notes, maxChars: app.config.memory.retrieval.max_chars }), app.lessons.recent(mods)));
          return 0;
        }
        if (m === 'bootstrap') {
          const docs = argv[argv.indexOf('--docs') + 1];
          if (!docs || docs.startsWith('--')) { console.error('dùng: agent memory bootstrap --docs <thư mục review-docs>'); return 2; }
          const dirs = await app.workspace.checkoutHeads(join(app.dataDir, 'workspaces', 'bootstrap'));
          const runOpts = { cliPath: app.config.claude.cli_path, flags: app.config.claude.cli_flags, authMode: app.config.claude.auth_mode, secrets: app.secrets };
          const r = await bootstrapMemory({
            store: app.memory, runtimeDir: app.runtimeDir, cwd: dirs.mobile, config: app.config, logger: app.logger,
            dirs: { docs, be: dirs.be, fe: dirs.fe, mobile: dirs.mobile },
            runEngine: (req) => executeEngineOrThrow(req, runOpts, () => new Date(), tz),
          });
          console.log(JSON.stringify(r, null, 2));
          return 0;
        }
      } catch (e) {
        if (e instanceof EngineUnavailableError) { console.error(`Claude không dùng được: ${e.classification.kind}`); return 3; }
        if (e instanceof MemoryError) { console.error(e.message); return 1; }
        throw e;
      }
      console.error('dùng: agent memory list|show|confirm|history|restore|retrieve|bootstrap');
      return 2;
    }
    case 'claude-status': {
      const p = await readAuthStatus({ cliPath: app.config.claude.cli_path, authMode: app.config.claude.auth_mode, secrets: app.secrets });
      console.log(JSON.stringify(p.ok ? { ...p.status, loginExpiresAt: p.status.loginExpiresAt?.toISOString() ?? null } : p, null, 2));
      return p.ok && p.status.loggedIn ? 0 : 1;
    }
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
