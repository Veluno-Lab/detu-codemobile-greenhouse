import { z } from 'zod';

const repo = z.object({
  url: z.string().min(1),
  branch: z.string().default('main'),
  base_branch: z.string().optional(),
  access: z.enum(['read-only', 'pr-only']),
});

export const configSchema = z.object({
  github: z.object({
    repos: z.object({ be: repo, fe: repo, mobile: repo }),
    webhook_path: z.string().startsWith('/').default('/webhooks/github'),
    max_body_bytes: z.number().int().positive().default(1_048_576),
    pr: z
      .object({
        dry_run: z.boolean().default(true),
        branch_prefix: z.string().default('agent/'),
        labels: z.array(z.string()).default(['agent-generated']),
        allowed_paths: z.array(z.string()).min(1),
      })
      .default({ allowed_paths: ['apps/zalo-mini-app/**', 'apps/mobile/**', 'packages/shared/**'] }),
  }),
  claude: z
    .object({
      auth_mode: z.enum(['subscription_login', 'subscription_token', 'api_key']).default('subscription_login'),
      cli_path: z.string().default('claude'),
      max_concurrent_sessions: z.number().int().min(1).default(1),
      timeouts_ms: z
        .object({
          analyze: z.number().int().positive().default(600_000),
          code: z.number().int().positive().default(1_800_000),
          diagnose: z.number().int().positive().default(900_000),
          summarize: z.number().int().positive().default(300_000),
        })
        .default({}),
      max_turns: z
        .object({
          analyze: z.number().int().positive().default(30),
          code: z.number().int().positive().default(80),
          diagnose: z.number().int().positive().default(40),
          summarize: z.number().int().positive().default(10),
        })
        .default({}),
      retry: z
        .object({ bad_output: z.number().int().min(0).default(2), nonzero_exit: z.number().int().min(0).default(1) })
        .default({}),
      rate_limit: z
        .object({
          backoff_minutes: z.number().positive().default(30),
          max_jobs_per_day: z.number().int().positive().default(20),
          // Used only when the CLI message gives a clock time without a time zone. UNVERIFIED heuristic.
          assume_timezone: z.string().default('Asia/Ho_Chi_Minh'),
        })
        .default({}),
      // Flag spelling verified against Claude Code 2.1.332 (docs/05). `--max-turns` works but is not listed in --help.
      auth_check_interval_minutes: z.number().positive().default(60), // `claude auth status` poll (subscription_login only)
      login_expiry_warn_days: z.number().positive().default(3),
      analyze_allowed_tools: z.array(z.string()).default(['Read', 'Glob', 'Grep', 'Bash(git diff *)', 'Bash(git show *)', 'Bash(git log *)']),
      mode: z.enum(['claude', 'mock']).default('claude'), // mock: canned output for tests only; reports must say so
      cli_flags: z
        .object({
          print: z.array(z.string()).default(['-p']),
          output: z.array(z.string()).default(['--output-format', 'json', '--no-session-persistence']),
          permission_mode: z.string().default('--permission-mode'),
          agent: z.string().default('--agent'),
          add_dir: z.string().default('--add-dir'),
          allowed_tools: z.string().default('--allowedTools'),
          disallowed_tools: z.string().default('--disallowedTools'),
          max_turns: z.string().default('--max-turns'),
          append_system_prompt: z.string().default('--append-system-prompt'),
        })
        .default({}),
    })
    .default({}),
  workflow: z
    .object({
      worker_enabled: z.boolean().default(false), // stays false until the full pipeline exists (M6+)
      batch_window_seconds: z.number().int().min(0).default(120),
      job_timeout_minutes: z.number().positive().default(90),
      lease_seconds: z.number().int().positive().default(120),
      max_attempts: z.number().int().min(1).default(3),
      retry_delay_seconds: z.number().int().min(0).default(60),
      poll_interval_seconds: z.number().positive().default(5),
      platforms: z
        .object({
          zalo: z.object({ enabled: z.boolean().default(true), path: z.string().default('apps/zalo-mini-app') }).default({}),
          native: z.object({ enabled: z.boolean().default(false), path: z.string().default('apps/mobile') }).default({}),
        })
        .default({}),
    })
    .default({}),
  module_map: z.object({ be: z.record(z.string()).default({}), fe: z.record(z.string()).default({}) }).default({}),
  web_only_hints: z.array(z.string()).default([]),
  testing: z.record(z.unknown()).default({}),
  screenshots: z.record(z.unknown()).default({}),
  memory: z
    .object({
      dir: z.string().default('./memory'),
      retrieval: z
        .object({ max_notes: z.number().int().positive().default(8), max_chars: z.number().int().positive().default(12_000) })
        .passthrough()
        .default({}),
    })
    .default({}),
  telegram: z
    .object({
      enabled: z.boolean().default(true),
      send_screenshots: z.boolean().default(true),
      send_failure_alerts: z.boolean().default(true),
      send_engine_alerts: z.boolean().default(true), // Claude usage-limit / auth alerts
      max_message_chars: z.number().int().min(200).max(4096).default(3800),
    })
    .default({}),
  logging: z
    .object({
      level: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
      dir: z.string().default('./data/logs'),
      retention_days: z.number().int().positive().default(30),
    })
    .default({}),
  workspace: z
    .object({ root: z.string().default('./data/workspaces'), reports_dir: z.string().default('./data/reports') })
    .default({}),
});

export type AgentConfig = z.infer<typeof configSchema>;

export interface Secrets {
  webhookSecret?: string;
  githubToken?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  claudeOauthToken?: string;
  anthropicApiKey?: string;
}
