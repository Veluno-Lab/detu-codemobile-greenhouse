import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, validateRuntime } from './config/load.js';
import { createLogger, type Logger } from './config/logger.js';
import { createRedactor, secretValuesOf, type Redactor } from './config/redact.js';
import type { AgentConfig, Secrets } from './config/schema.js';
import { openDb, type Db } from './db/index.js';
import { EngineAlerts } from './engine/alerts.js';
import { EngineState } from './engine/state.js';
import { LogNotifier, TelegramNotifier, type Notifier } from './notify/telegram.js';
import { JobQueue } from './queue/queue.js';
import { RepoHeads } from './queue/repo-heads.js';
import { createGit, type GitRunner } from './workspace/git.js';
import { MemoryStore } from './memory/store.js';
import { Lessons } from './memory/lessons.js';
import { WorkspaceManager } from './workspace/manager.js';

export interface App {
  config: AgentConfig;
  secrets: Secrets;
  redact: Redactor;
  logger: Logger;
  db: Db;
  state: EngineState;
  queue: JobQueue;
  notifier: Notifier;
  alerts: EngineAlerts;
  git: GitRunner;
  heads: RepoHeads;
  workspace: WorkspaceManager;
  memory: MemoryStore;
  lessons: Lessons;
  runtimeDir: string;
  schemaDir: string;
  problems: string[];
  dataDir: string;
}

export function bootstrap(env: NodeJS.ProcessEnv = process.env): App {
  const configPath = env.AGENT_CONFIG ?? 'config/agent.config.yaml';
  const { config, secrets } = loadConfig(configPath, env);
  const problems = validateRuntime(config, secrets);
  const redact = createRedactor(secretValuesOf({ ...secrets }));
  const dataDir = env.DATA_DIR ?? './data';
  const logger = createLogger({ level: (env.LOG_LEVEL as AgentConfig['logging']['level'] | undefined) ?? config.logging.level, redact, dir: join(dataDir, 'logs') });
  const db = openDb(join(dataDir, 'agent.db'));
  const state = new EngineState(db);
  const queue = new JobQueue(db, state, {
    batchWindowSeconds: config.workflow.batch_window_seconds,
    leaseSeconds: config.workflow.lease_seconds,
    maxAttempts: config.workflow.max_attempts,
  });
  const notifier: Notifier =
    config.telegram.enabled && secrets.telegramBotToken && secrets.telegramChatId
      ? new TelegramNotifier({ token: secrets.telegramBotToken, chatId: secrets.telegramChatId, maxChars: config.telegram.max_message_chars, redact, logger })
      : new LogNotifier(logger);
  const alerts = new EngineAlerts({
    db, state, queue, notifier, logger, redact,
    backoffMinutes: config.claude.rate_limit.backoff_minutes,
    timezone: config.claude.rate_limit.assume_timezone,
    engineAlerts: config.telegram.send_engine_alerts,
    failureAlerts: config.telegram.send_failure_alerts,
  });
  const git = createGit(redact);
  const heads = new RepoHeads(db);
  const workspace = new WorkspaceManager({
    root: env.DATA_DIR ? join(dataDir, 'workspaces') : config.workspace.root,
    repos: config.github.repos,
    git, heads, logger,
  });
  const memory = new MemoryStore({ dir: env.DATA_DIR ? join(dataDir, 'memory') : config.memory.dir, seedDir: config.memory.seed_dir, git, redact });
  const lessons = new Lessons(db);
  const runtimeDir = fileURLToPath(new URL('../runtime', import.meta.url));
  const schemaDir = fileURLToPath(new URL('../schemas', import.meta.url));
  return { config, secrets, redact, logger, db, state, queue, notifier, alerts, git, heads, workspace, memory, lessons, runtimeDir, schemaDir, problems, dataDir };
}
