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
    // Poll mode: ask GitHub (git ls-remote) for new commits on the tracked branch instead of waiting for a webhook.
    // Needs no public URL and no admin rights on the web repos: the easy way to run on a laptop.
    poll: z.object({ enabled: z.boolean().default(false), interval_seconds: z.number().int().min(15).default(60) }).default({}),
    max_body_bytes: z.number().int().positive().default(1_048_576),
    pr: z
      .object({
        dry_run: z.boolean().default(true),
        branch_prefix: z.string().default('agent/'),
        labels: z.array(z.string()).default(['agent-generated']),
        draft: z.boolean().default(true), // PRs are opened as drafts; the agent never merges
        // Files that the build regenerates (new hashes every run): restored to HEAD instead of being committed.
        generated_paths: z.array(z.string()).default(['apps/zalo-mini-app/app-config.json']),
        commit_author: z.object({ name: z.string().default('GreenHouse Mobile Agent'), email: z.string().default('greenhouse-mobile-agent@users.noreply.github.com') }).default({}),
        allowed_paths: z.array(z.string()).min(1),
      })
      .default({ allowed_paths: ['apps/zalo-mini-app/**', 'apps/mobile/**', 'packages/shared/**'], dry_run: true, branch_prefix: 'agent/', labels: ['agent-generated'], draft: true, generated_paths: ['apps/zalo-mini-app/app-config.json'], commit_author: { name: 'GreenHouse Mobile Agent', email: 'greenhouse-mobile-agent@users.noreply.github.com' } }),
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
      code_allowed_tools: z.array(z.string()).default(['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(npm run typecheck*)', 'Bash(npm run build*)', 'Bash(npm test*)', 'Bash(git status*)', 'Bash(git diff*)']),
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
          // Zalo Mini App is ALWAYS coded (web app: easy to test locally, no emulator/build farm). `enabled` may only be true.
          zalo: z
            .object({
              enabled: z.literal(true, { errorMap: () => ({ message: 'Zalo Mini App là bắt buộc: workflow.platforms.zalo.enabled phải là true' }) }).default(true),
              path: z.string().default('apps/zalo-mini-app'),
            })
            .default({}),
          // Native (React Native) coding is OPTIONAL. true + apps/mobile not initialised yet => skipped with a note, never a failure.
          native: z.object({ enabled: z.boolean().default(false), path: z.string().default('apps/mobile') }).default({}),
        })
        .default({}),
    })
    .default({}),
  module_map: z.object({ be: z.record(z.string()).default({}), fe: z.record(z.string()).default({}) }).default({}),
  web_only_hints: z.array(z.string()).default([]),
  testing: z
    .object({
      zalo: z
        .object({
          commands: z
            .array(
              z.object({
                name: z.string(),
                run: z.string().refine((s) => !/[;|&<>$`\n]/.test(s), 'lệnh test không được chứa ký tự shell (; | & < > $ `): được chạy không qua shell'),
                required: z.boolean().default(true),
                timeout_seconds: z.number().positive().default(900),
              }),
            )
            .default([
              { name: 'Zalo typecheck', run: 'npm run typecheck', required: true, timeout_seconds: 900 },
              { name: 'Zalo build', run: 'npm run build', required: true, timeout_seconds: 900 },
            ]),
        })
        .default({}),
      contract_check: z.object({ enabled: z.boolean().default(true) }).default({}),
      // docker mode (auto-start BE + Mongo) is NOT implemented yet: use `external` with a test environment, or `none`.
      real_env: z.object({ mode: z.enum(['none', 'external']).default('none'), external_base_url: z.string().default('') }).default({}),
      native: z
        .object({
          android_build: z.object({ enabled: z.boolean().default(false), run: z.string().default('') }).default({}),
          ios_build: z.object({ enabled: z.boolean().default(false), note: z.string().default('Linux không build được iOS') }).default({}),
        })
        .default({}),
    })
    .default({}),
  screenshots: z
    .object({
      enabled: z.boolean().default(true),
      viewport: z.object({ width: z.number().int().positive().default(390), height: z.number().int().positive().default(844) }).default({}),
      environment_label: z.string().default('Trình duyệt giả lập di động (không phải Zalo/thiết bị thật)'),
      // Only routes that need no login are captured (login automation is not supported).
      routes: z.array(z.object({ name: z.string().regex(/^[a-z0-9-]+$/), path: z.string().startsWith('/'), module: z.string().optional() })).default([]),
      dev_server: z.object({ command: z.string().default('npx vite --host 127.0.0.1 --port {port} --strictPort'), base_port: z.number().int().default(3901), ready_timeout_seconds: z.number().positive().default(90) }).default({}),
      change_threshold_pixels: z.number().int().min(1).default(30), // fewer differing pixels than this => "no visual change" (absolute, see compare.ts)
    })
    .default({}),
  memory: z
    .object({
      dir: z.string().default('./data/memory'), // live memory (own git history). ./memory in this repo only holds the seed notes
      seed_dir: z.string().default('./memory'),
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
