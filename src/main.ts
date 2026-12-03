import { ConfigError } from './config/load.js';
import { repoFullName } from './webhook/github.js';
import { buildServer } from './webhook/server.js';
import { bootstrap } from './bootstrap.js';
import { Worker } from './workflow/worker.js';
import { readAuthStatus, type AuthProbe } from './engine/auth-status.js';
import { monitorOnce } from './engine/auth-monitor.js';

async function main(): Promise<void> {
  const app = bootstrap();
  if (app.problems.length) {
    for (const p of app.problems) console.error(`CONFIG: ${p}`);
    process.exit(1);
  }
  const { config, secrets, logger, queue, state } = app;
  let lastAuth: AuthProbe | undefined;
  const server = buildServer({
    authInfo: () => (lastAuth?.ok ? { loggedIn: lastAuth.status.loggedIn, subscription: lastAuth.status.subscriptionType ?? null, loginExpiresAt: lastAuth.status.loginExpiresAt?.toISOString() ?? null } : lastAuth ? { error: lastAuth.error } : null),
    queue, engine: state, logger,
    secret: secrets.webhookSecret!,
    path: config.github.webhook_path,
    maxBodyBytes: config.github.max_body_bytes,
    repos: {
      be: repoFullName(config.github.repos.be.url),
      fe: repoFullName(config.github.repos.fe.url),
      branch: config.github.repos.be.branch,
    },
  });
  const port = Number(process.env.PORT ?? 8787);
  await server.listen({ port, host: '0.0.0.0' });
  logger.info('webhook listening', { port });

  let timer: NodeJS.Timeout | undefined;
  if (config.workflow.worker_enabled) {
    // The real pipeline handler arrives with M3–M8. Until then the worker must stay off (default).
    logger.warn('worker_enabled=true but no pipeline handler is wired yet; jobs will fail with a clear message');
    const worker = new Worker({
      queue, state, alerts: app.alerts, logger, workerId: `w-${process.pid}`,
      retryDelaySeconds: config.workflow.retry_delay_seconds,
      handler: async () => ({ status: 'failed', error: 'pipeline not implemented yet (milestones M3–M8)' }),
    });
    let busy = false;
    timer = setInterval(() => {
      if (busy) return;
      busy = true;
      worker.tick().catch((e) => logger.error('worker tick failed', { error: e })).finally(() => { busy = false; });
    }, config.workflow.poll_interval_seconds * 1000);
  }

  let authTimer: NodeJS.Timeout | undefined;
  if (config.claude.auth_mode === 'subscription_login') {
    const check = (): void => {
      monitorOnce({
        probe: () => readAuthStatus({ cliPath: config.claude.cli_path, authMode: config.claude.auth_mode, secrets }),
        alerts: app.alerts, state, queue, logger, warnDays: config.claude.login_expiry_warn_days,
      }).then((p) => { lastAuth = p; }).catch((e) => logger.error('auth monitor failed', { error: e }));
    };
    check();
    authTimer = setInterval(check, config.claude.auth_check_interval_minutes * 60_000);
  }

  const stop = async (): Promise<void> => {
    if (timer) clearInterval(timer);
    if (authTimer) clearInterval(authTimer);
    await server.close();
    app.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}

main().catch((e) => {
  console.error(e instanceof ConfigError ? e.message : e);
  process.exit(1);
});
