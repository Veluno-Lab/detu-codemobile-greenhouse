import { join } from 'node:path';
import type { App } from './bootstrap.js';
import { executeEngineOrThrow, type EngineRequest } from './engine/runner.js';
import { createPipeline } from './workflow/pipeline.js';
import { Worker } from './workflow/worker.js';

/** The real pipeline with real dependencies (Claude CLI, git, npm, Chromium, GitHub). */
export function realPipeline(app: App) {
  const runOpts = { cliPath: app.config.claude.cli_path, flags: app.config.claude.cli_flags, authMode: app.config.claude.auth_mode, secrets: app.secrets };
  const tz = app.config.claude.rate_limit.assume_timezone;
  return createPipeline({
    db: app.db, queue: app.queue, config: app.config, secrets: app.secrets, logger: app.logger, redact: app.redact, memory: app.memory, lessons: app.lessons,
    heads: app.heads, workspace: app.workspace, git: app.git, notifier: app.notifier, runtimeDir: app.runtimeDir, schemaDir: app.schemaDir, dataDir: app.dataDir,
    runEngine: (req: EngineRequest) => executeEngineOrThrow(req, runOpts, () => new Date(), tz),
  });
}

export function realWorker(app: App, workerId: string): Worker {
  return new Worker({
    queue: app.queue, state: app.state, alerts: app.alerts, logger: app.logger, handler: realPipeline(app), workerId,
    retryDelaySeconds: app.config.workflow.retry_delay_seconds, heartbeatMs: Math.max(1000, (app.config.workflow.lease_seconds * 1000) / 3), maxJobsPerDay: app.config.claude.rate_limit.max_jobs_per_day,
  });
}

export const reportDir = (app: App, jobId: number): string => join(app.dataDir, 'reports', String(jobId));
