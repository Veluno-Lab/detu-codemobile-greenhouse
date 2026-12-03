import { readFileSync, existsSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { configSchema, type AgentConfig, type Secrets } from './schema.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface Loaded {
  config: AgentConfig;
  secrets: Secrets;
}

export function loadConfig(configPath: string, env: NodeJS.ProcessEnv = process.env): Loaded {
  if (!existsSync(configPath)) {
    throw new ConfigError(
      `Không tìm thấy file cấu hình: ${configPath}. Sao chép config/agent.config.example.yaml thành config/agent.config.yaml.`,
    );
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(configPath, 'utf8'));
  } catch (e) {
    throw new ConfigError(`YAML không hợp lệ (${configPath}): ${(e as Error).message}`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ConfigError(`Cấu hình không hợp lệ:\n${lines.join('\n')}`);
  }
  const secrets: Secrets = {
    webhookSecret: nonEmpty(env.GITHUB_WEBHOOK_SECRET),
    githubToken: nonEmpty(env.GITHUB_TOKEN),
    telegramBotToken: nonEmpty(env.TELEGRAM_BOT_TOKEN),
    telegramChatId: nonEmpty(env.TELEGRAM_CHAT_ID),
    claudeOauthToken: nonEmpty(env.CLAUDE_CODE_OAUTH_TOKEN),
    anthropicApiKey: nonEmpty(env.ANTHROPIC_API_KEY),
  };
  // The CLI is often not on PATH for a service user (or lives in an IDE extension folder): allow an env override.
  const cliOverride = nonEmpty(env.CLAUDE_CLI_PATH);
  if (cliOverride) parsed.data.claude.cli_path = cliOverride;
  // Operator switches that should not need a YAML edit (used by run.sh). "1"/"0" only; anything else is ignored.
  const flag = (k: string): boolean | undefined => (env[k] === '1' ? true : env[k] === '0' ? false : undefined);
  if (flag('AGENT_POLL') !== undefined) parsed.data.github.poll.enabled = flag('AGENT_POLL')!;
  if (flag('AGENT_WORKER') !== undefined) parsed.data.workflow.worker_enabled = flag('AGENT_WORKER')!;
  if (flag('AGENT_DRY_RUN') !== undefined) parsed.data.github.pr.dry_run = flag('AGENT_DRY_RUN')!;
  if (flag('AGENT_TELEGRAM') !== undefined) parsed.data.telegram.enabled = flag('AGENT_TELEGRAM')!;
  return { config: parsed.data, secrets };
}

function nonEmpty(v: string | undefined): string | undefined {
  return v && v.trim() !== '' ? v.trim() : undefined;
}

/** Problems that prevent running the service for real. Empty array = ready. */
export function validateRuntime(config: AgentConfig, secrets: Secrets): string[] {
  const problems: string[] = [];
  if (!config.github.poll.enabled && (!secrets.webhookSecret || secrets.webhookSecret === 'change-me-long-random')) {
    problems.push('GITHUB_WEBHOOK_SECRET chưa đặt (hoặc còn giá trị mẫu). Bật github.poll.enabled (AGENT_POLL=1) nếu không dùng webhook.');
  }
  if (config.telegram.enabled && (!secrets.telegramBotToken || !secrets.telegramChatId)) {
    problems.push('Telegram bật nhưng thiếu TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID.');
  }
  const mode = config.claude.auth_mode;
  if (mode === 'subscription_token' && !secrets.claudeOauthToken) problems.push('auth_mode=subscription_token nhưng thiếu CLAUDE_CODE_OAUTH_TOKEN.');
  if (mode === 'api_key' && !secrets.anthropicApiKey) problems.push('auth_mode=api_key nhưng thiếu ANTHROPIC_API_KEY.');
  if ((mode === 'subscription_login' || mode === 'subscription_token') && secrets.anthropicApiKey) {
    problems.push('ANTHROPIC_API_KEY đang được đặt nhưng auth_mode dùng gói thuê bao: biến này sẽ bị bỏ khỏi môi trường của Claude, hãy xóa nó khỏi .env để tránh nhầm lẫn.');
  }
  if (config.github.pr.dry_run === false && !secrets.githubToken) problems.push('dry_run=false cần GITHUB_TOKEN để mở PR.');
  return problems;
}

/** Safe-to-print view of config + which secrets are present (never their values). */
export function describeConfig(config: AgentConfig, secrets: Secrets): unknown {
  return {
    config,
    secrets_present: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, !!v])),
  };
}
