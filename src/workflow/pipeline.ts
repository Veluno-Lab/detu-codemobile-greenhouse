import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AnalysisError, analyzeChanges, type AnalysisOutcome, type AnalyzerDeps } from '../analysis/analyzer.js';
import type { Logger } from '../config/logger.js';
import type { Redactor } from '../config/redact.js';
import type { AgentConfig, Secrets } from '../config/schema.js';
import type { Db } from '../db/index.js';
import { extractJson } from '../engine/json.js';
import { loadPrompt, renderPrompt } from '../engine/prompt.js';
import { EngineUnavailableError, type EngineRequest, type EngineResult } from '../engine/runner.js';
import type { Lessons } from '../memory/lessons.js';
import { writeJobNote } from '../memory/lessons.js';
import type { MemoryStore } from '../memory/store.js';
import { buildPrContent } from '../pr/content.js';
import { publish as defaultPublish, GitHubApi, PublishError, type PublishResult } from '../pr/publish.js';
import type { RepoHeads } from '../queue/repo-heads.js';
import type { JobQueue, JobRow } from '../queue/queue.js';
import { applyWriterText, buildReport, manualTestsFor, type JobReport } from '../report/build.js';
import { formatReport } from '../report/format.js';
import { computeStatus, type JobStatus } from '../report/status.js';
import { runScreenshots as defaultScreenshots, type ScreenshotRun } from '../screenshot/engine.js';
import { recordTests, runSuite as defaultRunSuite, runSuiteWithRepair, type SuiteInput, type TestOutcome } from '../testing/suite.js';
import type { Notifier } from '../notify/telegram.js';
import type { GitRunner } from '../workspace/git.js';
import type { WorkspaceManager } from '../workspace/manager.js';
import { guardAndCommit, installDeps as defaultInstall, platformState, runCoder, type CodingDeps, type CodingResult, type GuardResult } from './coding.js';
import { prepareJob } from './prepare.js';
import { runStep } from './step-runs.js';
import type { HandlerResult, JobHandler } from './worker.js';

export class JobTimeoutError extends Error {
  constructor(minutes: number) {
    super(`job vượt quá thời gian tối đa ${minutes} phút`);
    this.name = 'JobTimeoutError';
  }
}

export interface PipelineDeps {
  db: Db;
  queue: JobQueue;
  config: AgentConfig;
  secrets: Secrets;
  logger: Logger;
  redact: Redactor;
  memory: MemoryStore;
  lessons: Lessons;
  heads: RepoHeads;
  workspace: WorkspaceManager;
  git: GitRunner;
  notifier: Notifier;
  runtimeDir: string;
  schemaDir: string;
  dataDir: string;
  now?: () => Date;
  // Replaceable for tests; the defaults are the real implementations.
  runEngine: (req: EngineRequest) => Promise<EngineResult>;
  install?: (appDir: string) => Promise<{ ok: boolean; output: string }>;
  runSuite?: (i: SuiteInput) => Promise<TestOutcome[]>;
  screenshots?: typeof defaultScreenshots;
  publishFn?: typeof defaultPublish;
  githubApi?: GitHubApi;
}

const STATUS_TO_RESULT: Record<JobStatus, HandlerResult['status']> = { SUCCESS: 'succeeded', PARTIAL_SUCCESS: 'partial', FAILED: 'failed', NO_MOBILE_CHANGE: 'no_mobile_change' };

/** The whole job: prepare -> analyze -> (code -> test+repair -> commit -> screenshots -> PR) -> memory -> report. */
export function createPipeline(d: PipelineDeps): JobHandler {
  const now = d.now ?? (() => new Date());
  const cfg = d.config;

  return async (job: JobRow, ctx) => {
    const started = now();
    const deadline = started.getTime() + cfg.workflow.job_timeout_minutes * 60_000;
    const jobDataDir = join(d.dataDir, 'jobs', String(job.id));
    mkdirSync(jobDataDir, { recursive: true });
    const log = d.logger.child({ jobId: job.id });
    const step = <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      if (now().getTime() > deadline) throw new JobTimeoutError(cfg.workflow.job_timeout_minutes);
      ctx.heartbeat();
      return runStep(d.db, d.queue, job.id, name, fn, now);
    };

    const prep = await prepareJob(job, { db: d.db, queue: d.queue, workspace: d.workspace, git: d.git, config: cfg, now });
    const mobileDir = prep.workspace.mobileDir;
    const shas = [prep.range.be.head, prep.range.fe.head].filter((x): x is string => !!x);
    const repos = ([prep.range.be.head && 'be', prep.range.fe.head && 'fe'] as Array<'be' | 'fe' | false | null>).filter((x): x is 'be' | 'fe' => !!x);

    // ---- memory + analysis
    await d.memory.ensure();
    const modules = [...new Set(prep.files.map((f) => f.module))];
    const keywords = prep.files.map((f) => f.path.split('/').pop()!.replace(/\..*$/, ''));
    const memoryNotes = d.memory.render(
      d.memory.retrieve({ modules, keywords, maxNotes: cfg.memory.retrieval.max_notes, maxChars: cfg.memory.retrieval.max_chars }),
      d.lessons.recent(modules),
    );
    const analyzerDeps: AnalyzerDeps = {
      runEngine: d.runEngine, runtimeDir: d.runtimeDir, schemaPath: join(d.schemaDir, 'impact-analysis.schema.json'), jobDataDir,
      config: cfg, logger: log, redact: d.redact, memoryNotes,
    };
    const analysis: AnalysisOutcome = await step('analyze', () => analyzeChanges(job, prep, analyzerDeps));
    const impact = analysis.impact;
    const engineMode: 'claude' | 'mock' = analysis.source === 'mock' || cfg.claude.mode === 'mock' ? 'mock' : 'claude';
    let engineUsed = analysis.source === 'claude';
    const needsHuman = ((impact.needs_human ?? []) as unknown[]).length;
    const rows = (impact.impacts ?? []) as unknown as Array<{ mobile_impact: string; platforms: string[]; ui_change?: boolean; module: string }>;
    const extraIssues: string[] = [...prep.notes];

    let coding: CodingResult | undefined;
    let nativeCoding: CodingResult | undefined;
    let tests: TestOutcome[] = [];
    let guard: GuardResult | undefined;
    let shots: ScreenshotRun | undefined;
    let publishResult: PublishResult | undefined;
    let repairRounds = 0;

    const native = platformState(cfg, mobileDir, 'native');

    if (impact.mobile_change_required) {
      const coderDeps: CodingDeps = { runEngine: d.runEngine, git: d.git, config: cfg, runtimeDir: d.runtimeDir, jobDataDir, logger: log, redact: d.redact, memoryNotes, secrets: d.secrets };
      const install = d.install ?? ((dir: string) => defaultInstall(dir, { secrets: d.secrets, logger: log }));
      const zaloDir = join(mobileDir, cfg.workflow.platforms.zalo.path);

      await step('install-zalo', async () => {
        const r = await install(zaloDir);
        if (!r.ok) throw new Error(`npm ci cho Zalo Mini App thất bại: ${d.redact(r.output).slice(-400)}`);
      });
      coding = await step('code-zalo', () => runCoder('zalo', job, prep, impact, coderDeps));
      engineUsed = true;

      const nativeWanted = rows.some((r) => r.mobile_impact === 'yes' && r.platforms.includes('native'));
      if (native.state === 'ready' && nativeWanted) {
        await step('install-native', async () => {
          const r = await install(join(mobileDir, native.path));
          if (!r.ok) throw new Error(`npm ci cho native thất bại: ${d.redact(r.output).slice(-400)}`);
        });
        nativeCoding = await step('code-native', () => runCoder('native', job, prep, impact, coderDeps));
      } else if (nativeWanted) {
        extraIssues.push(`Có thay đổi cần cho native nhưng bước native bị bỏ qua (${native.state === 'disabled' ? 'tắt trong cấu hình' : 'apps/mobile chưa khởi tạo'})`);
      }

      // ---- tests with repair loop (Claude fixes product code, never the tests)
      const suiteRun = d.runSuite ?? defaultRunSuite;
      const suiteInput: SuiteInput = {
        mobileDir, zaloPath: cfg.workflow.platforms.zalo.path, beDir: prep.workspace.be?.dir, testing: cfg.testing,
        nativeEnabled: cfg.workflow.platforms.native.enabled, nativeReady: native.state === 'ready', nativePath: native.path, secrets: d.secrets, redact: d.redact,
      };
      const diagnoseTemplate = loadPrompt(d.runtimeDir, '04-diagnose-test.md');
      const res = await step('test', () =>
        runSuiteWithRepair(
          () => suiteRun(suiteInput),
          async (failures, round) => {
            ctx.heartbeat();
            const r = await d.runEngine({
              jobId: job.id, step: 'diagnose', cwd: mobileDir, agent: 'qa-tester',
              prompt: renderPrompt(diagnoseTemplate, { job_id: job.id, attempt: round, failure_log: failures.map((f) => `### ${f.name}\n${f.outputTail ?? f.note ?? ''}`).join('\n\n').slice(0, 12000) }),
              addDirs: [prep.workspace.be?.dir, prep.workspace.fe?.dir].filter((x): x is string => !!x),
              allowedTools: cfg.claude.code_allowed_tools, disallowedTools: ['Bash(git push*)', 'Bash(git commit*)', 'Bash(git checkout*)', 'Bash(git reset*)', 'Bash(curl*)'],
              permissionMode: 'acceptEdits', maxTurns: cfg.claude.max_turns.diagnose, timeoutMs: cfg.claude.timeouts_ms.diagnose,
            });
            if (!r.ok) log.warn('diagnose step did not complete', { failure: r.failure });
          },
          3,
        ),
      );
      tests = res.outcomes;
      repairRounds = res.rounds;
      recordTests(d.db, job.id, tests);
      if (repairRounds) extraIssues.push(`Đã chạy ${repairRounds} vòng tự sửa lỗi kiểm thử`);

      // ---- scope guard + commit (the engine commits, not Claude)
      const be7 = prep.range.be.head?.slice(0, 7);
      const fe7 = prep.range.fe.head?.slice(0, 7);
      guard = await step('commit', () =>
        guardAndCommit({
          git: d.git, mobileDir, allowedPaths: cfg.github.pr.allowed_paths, generatedPaths: cfg.github.pr.generated_paths, author: cfg.github.pr.commit_author, redact: d.redact,
          message: `Sync with web ${[be7 && `BE ${be7}`, fe7 && `FE ${fe7}`].filter(Boolean).join(' ')}\n\n${(coding?.reply.summary || 'Đồng bộ Zalo Mini App với thay đổi Web').slice(0, 800)}\n\nGenerated by GreenHouse Mobile Agent, job ${job.id}.`,
        }),
      );
      for (const f of guard.outOfScope) extraIssues.push(`Đã hoàn tác sửa ngoài phạm vi: ${f}`);
      for (const f of guard.deletedTests) extraIssues.push(`Đã khôi phục test bị xóa: ${f}`);
      for (const f of guard.dependencyFilesChanged) extraIssues.push(`Có thay đổi dependency: ${f} (cần review kỹ)`);
      for (const f of guard.testsModified) extraIssues.push(`Có sửa nội dung test hiện có: ${f}`);
      if (guard.secretHits.length) extraIssues.push('Diff có nội dung giống secret: commit bị chặn');
      for (const c of [coding, nativeCoding]) {
        if (!c) continue;
        for (const q of c.reply.open_questions) extraIssues.push(`Câu hỏi từ bước code ${c.platform}: ${q}`);
        if (c.permissionDenials.length) extraIssues.push(`Claude bị từ chối công cụ: ${[...new Set(c.permissionDenials)].join(', ')}`);
      }

      // ---- screenshots (only when the Zalo UI changed and a commit exists)
      const uiChanged = rows.some((r) => r.mobile_impact === 'yes' && r.platforms.includes('zalo') && r.ui_change);
      if (guard.committed && uiChanged) {
        const shotsFn = d.screenshots ?? defaultScreenshots;
        shots = await step('screenshots', async () => {
          try {
            return await shotsFn({
              git: d.git, mobileDir, appPath: cfg.workflow.platforms.zalo.path, baseRef: cfg.github.repos.mobile.base_branch ?? cfg.github.repos.mobile.branch,
              config: cfg, outDir: join(d.dataDir, 'reports', String(job.id), 'screens'), workDir: join(prep.workspace.dir, 'shots'), secrets: d.secrets, logger: log,
            });
          } catch (e) {
            log.error('screenshots failed', { error: e });
            return { environment: cfg.screenshots.environment_label, items: [], note: `Chụp ảnh lỗi: ${d.redact((e as Error).message).slice(0, 200)}` } as ScreenshotRun;
          }
        });
      }
    }

    const reviewFlags: string[] = [];
    if (repairRounds) reviewFlags.push(`Kiểm thử chỉ đạt sau ${repairRounds} vòng Claude tự sửa: cần review kỹ`);
    for (const f of guard?.testsModified ?? []) reviewFlags.push(`Có sửa nội dung test hiện có: ${f} (cần review: không được sửa test cho khớp lỗi)`);
    for (const f of guard?.dependencyFilesChanged ?? []) reviewFlags.push(`Có thay đổi dependency: ${f}`);

    // ---- verdict (code decides, from facts)
    const dryRun = cfg.github.pr.dry_run;
    const manual = manualTestsFor(impact);
    const requiredFailed = tests.some((t) => t.required && t.result === 'fail');
    const committed = guard?.committed ?? false;
    const verdictFor = (prOpened: boolean) =>
      computeStatus({
        mobileChangeRequired: !!impact.mobile_change_required, needsHuman, engineMode, analysisSource: analysis.source, committed, codingFailed: false,
        secretBlocked: (guard?.secretHits.length ?? 0) > 0, tests, manualTests: manual.length, reviewFlags, guardViolations: (guard?.outOfScope.length ?? 0) + (guard?.deletedTests.length ?? 0), prOpened, dryRun,
      });

    // ---- publish (draft PR; dry_run keeps everything local)
    let prUrl: string | null = null;
    if (committed) {
      const pre = verdictFor(false);
      const draft = buildReport({
        jobId: job.id, status: pre.status, engineMode, repos, shas, detectedAt: new Date(job.created_at), finishedAt: now(), impact,
        zalo: { summary: coding?.reply.summary ?? '', changedFiles: guard!.files, ran: true }, native: { state: native.state, summary: nativeCoding?.reply.summary },
        tests, screenshots: shots, extraIssues, prUrl: null,
      });
      const content = buildPrContent(draft, pre.reasons, { checksFailed: requiredFailed, be: prep.range.be.head ?? undefined, fe: prep.range.fe.head ?? undefined });
      try {
        const api = d.githubApi ?? (d.secrets.githubToken ? new GitHubApi({ token: d.secrets.githubToken, redact: d.redact }) : undefined);
        publishResult = await step('publish', () =>
          (d.publishFn ?? defaultPublish)({
            git: d.git, mobileDir, remoteUrl: cfg.github.repos.mobile.url, branch: prep.workspace.branch, baseBranch: cfg.github.repos.mobile.base_branch ?? cfg.github.repos.mobile.branch,
            prefix: cfg.github.pr.branch_prefix, dryRun, draft: cfg.github.pr.draft, labels: [...cfg.github.pr.labels, ...(requiredFailed ? ['checks-failed'] : [])], content, api, logger: log,
          }),
        );
        if (!publishResult.dryRun) {
          prUrl = publishResult.prUrl;
          d.db.prepare('UPDATE jobs SET branch = ?, pr_url = ? WHERE id = ?').run(publishResult.branch, publishResult.prUrl, job.id);
        } else d.db.prepare('UPDATE jobs SET branch = ? WHERE id = ?').run(publishResult.branch, job.id);
      } catch (e) {
        if (e instanceof EngineUnavailableError) throw e;
        extraIssues.push(`Chưa tạo được Pull Request: ${d.redact((e as Error).message).slice(0, 240)} (workspace được giữ lại: ${prep.workspace.dir})`);
        log.error('publish failed', { error: e });
        if (!(e instanceof PublishError)) log.error('unexpected publish error');
      }
    }

    const verdict = verdictFor(!!prUrl);
    for (const r of verdict.reasons) if (verdict.status !== 'NO_MOBILE_CHANGE' && !extraIssues.includes(r) && (r.startsWith('Kiểm tra bắt buộc') || r.startsWith('Kiểm thử chỉ đạt'))) extraIssues.push(r);

    // ---- report (facts first; Claude may only improve the wording of text fields)
    let report: JobReport = buildReport({
      jobId: job.id, status: verdict.status, engineMode, repos, shas, detectedAt: new Date(job.created_at), finishedAt: now(), impact,
      zalo: { summary: coding?.reply.summary ?? '', changedFiles: guard?.files ?? [], ran: !!coding }, native: { state: native.state, summary: nativeCoding?.reply.summary },
      tests, screenshots: shots, extraIssues, prUrl,
    });
    if (engineMode === 'claude' && report.business_changes.length) {
      try {
        const r = await d.runEngine({
          jobId: job.id, step: 'summarize-report', cwd: mobileDir, agent: 'report-writer', allowedTools: [], disallowedTools: ['Edit', 'Write', 'Bash'], permissionMode: 'dontAsk',
          maxTurns: cfg.claude.max_turns.summarize, timeoutMs: cfg.claude.timeouts_ms.summarize,
          prompt: renderPrompt(loadPrompt(d.runtimeDir, '05-summarize-report.md'), { job_id: job.id, report_facts_json: JSON.stringify({ business_changes: report.business_changes, mobile: report.mobile_results.zalo }, null, 1) }),
        });
        const w = r.ok ? (extractJson(r.text ?? '') as Parameters<typeof applyWriterText>[1] | undefined) : undefined;
        if (w) report = applyWriterText(report, w);
      } catch (e) {
        log.warn('report-writer skipped; using rule-based wording', { error: (e as Error).message });
      }
    }
    mkdirSync(join(d.dataDir, 'reports', String(job.id)), { recursive: true });
    writeFileSync(join(d.dataDir, 'reports', String(job.id), 'report.json'), JSON.stringify({ report, reasons: verdict.reasons }, null, 2));
    const text = formatReport(report, verdict.reasons, cfg.claude.rate_limit.assume_timezone);
    writeFileSync(join(d.dataDir, 'reports', String(job.id), 'report.txt'), text);

    let reported = false;
    try {
      await d.notifier.send(text);
      reported = true;
      if (cfg.telegram.send_screenshots && d.notifier.sendPhotos && shots) {
        const photos = shots.items.filter((s) => s.status === 'changed' && s.comparison).map((s) => ({ path: s.comparison!.compositePath, caption: `Job #${job.id} · ${s.name}: Trước | Sau | Khác biệt\n${shots!.environment}` }));
        if (photos.length) await d.notifier.sendPhotos(photos);
      }
    } catch (e) {
      log.error('could not deliver the report (kept on disk; use "agent report <id> --send")', { error: e });
    }

    // ---- memory, sync pointer, cleanup
    try {
      for (const t of tests.filter((x) => x.result === 'fail')) d.lessons.add({ jobId: job.id, module: modules.find((m) => /^M\d\d$/.test(m)) ?? null, kind: 'error', summary: `${t.name}: ${t.note ?? 'fail'}${repairRounds ? ` (đã thử ${repairRounds} vòng sửa)` : ''}` });
      if (repairRounds && !requiredFailed) d.lessons.add({ jobId: job.id, module: modules.find((m) => /^M\d\d$/.test(m)) ?? null, kind: 'fix', summary: `Kiểm thử đã được sửa sau ${repairRounds} vòng tự sửa` });
      for (const f of guard?.outOfScope ?? []) d.lessons.add({ jobId: job.id, module: null, kind: 'pattern', summary: `Claude từng sửa ngoài phạm vi (${f}); bị hoàn tác` });
      await writeJobNote(d.memory, {
        jobId: job.id, date: started.toISOString().slice(0, 10), modules: modules.filter((m) => /^M\d\d$/.test(m)), shas, outcome: verdict.status,
        summary: `${(impact.summary as string | undefined) ?? ''}\n\nTệp đã đổi trên mobile: ${(guard?.files ?? []).join(', ') || '(không)'}`.slice(0, 3500),
      });
    } catch (e) {
      log.error('memory update failed', { error: e });
    }
    const noChangeConcluded = !impact.mobile_change_required && needsHuman === 0;
    if (noChangeConcluded || prUrl) for (const key of repos) d.heads.set(key, key === 'be' ? prep.range.be.head! : prep.range.fe.head!, job.id);
    if (prUrl || (!impact.mobile_change_required && verdict.status === 'NO_MOBILE_CHANGE')) await d.workspace.cleanup(job.id);

    const err = verdict.status === 'FAILED' ? verdict.reasons.join('; ') : undefined;
    const costUsd = analysis.meta.costUsd + (coding?.meta.costUsd ?? 0) + (nativeCoding?.meta.costUsd ?? 0);
    log.info('job finished', { status: verdict.status, pr: prUrl, dryRun, claudeCostUsdReference: Number(costUsd.toFixed(2)), claudeTurns: analysis.meta.turns + (coding?.meta.turns ?? 0) });
    return { status: STATUS_TO_RESULT[verdict.status], prUrl: prUrl ?? undefined, error: err, engineUsed, reported };
  };
}

export { AnalysisError };
