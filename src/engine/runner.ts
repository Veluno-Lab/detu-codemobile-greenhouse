import { spawn } from 'node:child_process';
import type { AgentConfig, Secrets } from '../config/schema.js';
import { classifyEngineFailure, parseCliJson, type Classification } from './limits.js';

export interface EngineRequest {
  jobId: number;
  step: string;
  cwd: string;
  prompt: string;
  allowedTools: string[];
  disallowedTools: string[];
  maxTurns: number;
  timeoutMs: number;
  appendSystemPrompt?: string;
  /** dontAsk: anything not in allowedTools is denied without prompting (analysis steps). acceptEdits: file edits allowed (coding steps). */
  permissionMode?: 'dontAsk' | 'acceptEdits' | 'plan';
  agent?: string; // subagent name from <cwd>/.claude/agents
  addDirs?: string[]; // extra readable directories (e.g. the web repos)
}

export interface RawRun {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
  durationMs: number;
}

const ENV_ALLOW = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'TZ', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME'];
const MAX_CAPTURE = 10 * 1024 * 1024;

/** Build argv from config flags. The flag spelling is configurable because it is unverified (docs/05). */
export function buildArgs(req: EngineRequest, flags: AgentConfig['claude']['cli_flags']): string[] {
  // Variadic CLI options swallow following positionals, so every variadic flag is followed by another flag
  // and the prompt always comes right after a value-taking scalar flag (--max-turns).
  const a: string[] = [...flags.print, ...flags.output];
  for (const d of req.addDirs ?? []) a.push(flags.add_dir, d);
  if (req.agent) a.push(flags.agent, req.agent);
  if (req.allowedTools.length) a.push(flags.allowed_tools, req.allowedTools.join(','));
  if (req.disallowedTools.length) a.push(flags.disallowed_tools, req.disallowedTools.join(','));
  a.push(flags.permission_mode, req.permissionMode ?? 'dontAsk');
  a.push(flags.max_turns, String(req.maxTurns));
  if (req.appendSystemPrompt) a.push(flags.append_system_prompt, req.appendSystemPrompt);
  a.push(req.prompt);
  return a;
}

/**
 * Allow-list environment for the child. Notably removes ANTHROPIC_API_KEY unless auth_mode=api_key
 * (it would silently switch a subscription to pay-as-you-go billing) and never forwards our own secrets.
 */
export function buildEnv(base: NodeJS.ProcessEnv, mode: AgentConfig['claude']['auth_mode'], secrets: Secrets): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ENV_ALLOW) if (base[k] !== undefined) env[k] = base[k];
  env.NO_COLOR = '1';
  if (mode === 'subscription_token' && secrets.claudeOauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = secrets.claudeOauthToken;
  if (mode === 'api_key' && secrets.anthropicApiKey) env.ANTHROPIC_API_KEY = secrets.anthropicApiKey;
  return env;
}

export interface RunOptions {
  cliPath: string;
  flags: AgentConfig['claude']['cli_flags'];
  authMode: AgentConfig['claude']['auth_mode'];
  secrets: Secrets;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface SpawnOptions {
  cmd: string;
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

/** Spawn without a shell, stdin closed, enforce the timeout on the whole process group, capture bounded output. */
export function spawnCapture(o: SpawnOptions): Promise<RawRun> {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const done = (r: Omit<RawRun, 'durationMs' | 'stdout' | 'stderr' | 'timedOut'>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...r, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };

    const child = spawn(o.cmd, o.args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const killGroup = (sig: NodeJS.Signals): void => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 5000).unref();
    }, o.timeoutMs);

    child.stdout.on('data', (b: Buffer) => { if (stdout.length < MAX_CAPTURE) stdout += b.toString('utf8'); });
    child.stderr.on('data', (b: Buffer) => { if (stderr.length < MAX_CAPTURE) stderr += b.toString('utf8'); });
    child.on('error', (e) => done({ exitCode: null, signal: null, spawnError: e.message }));
    child.on('close', (code, signal) => done({ exitCode: code, signal }));
  });
}

export function runClaude(req: EngineRequest, o: RunOptions): Promise<RawRun> {
  return spawnCapture({ cmd: o.cliPath, args: buildArgs(req, o.flags), cwd: req.cwd, env: buildEnv(o.baseEnv ?? process.env, o.authMode, o.secrets), timeoutMs: req.timeoutMs });
}

export type EngineFailure = 'timeout' | 'rate_limited' | 'auth_failed' | 'max_turns' | 'nonzero_exit' | 'spawn_error';

export interface EngineResult {
  ok: boolean;
  failure?: EngineFailure;
  classification: Classification;
  text?: string; // the CLI's `result` field when JSON output was parsed, else raw stdout
  /** Tools Claude tried to use but was not allowed to (CLI `permission_denials`): surfaced, never hidden. */
  permissionDenials: string[];
  meta: { costUsd?: number; turns?: number; sessionId?: string };
  raw: RawRun;
}

function metaOf(raw: RawRun): Pick<EngineResult, 'permissionDenials' | 'meta'> {
  const j = parseCliJson(raw.stdout);
  return {
    permissionDenials: (j?.permission_denials ?? []).map((d) => d.tool_name ?? '?'),
    meta: {
      costUsd: typeof j?.total_cost_usd === 'number' ? j.total_cost_usd : undefined,
      turns: typeof j?.num_turns === 'number' ? j.num_turns : undefined,
      sessionId: typeof j?.session_id === 'string' ? j.session_id : undefined,
    },
  };
}

/** Thrown to the worker for failures that mean "Claude is unavailable", not "this job is broken". */
export class EngineUnavailableError extends Error {
  constructor(readonly classification: Extract<Classification, { kind: 'rate_limited' | 'auth_failed' }>, readonly step: string) {
    super(`engine unavailable: ${classification.kind}`);
    this.name = 'EngineUnavailableError';
  }
}

export async function executeEngine(req: EngineRequest, o: RunOptions, now: () => Date, assumeTimezone: string): Promise<EngineResult> {
  const raw = await runClaude(req, o);
  const extra = metaOf(raw);
  if (raw.spawnError) {
    return { ok: false, failure: 'spawn_error', classification: { kind: 'other', message: raw.spawnError }, raw, ...extra };
  }
  if (raw.timedOut) {
    return { ok: false, failure: 'timeout', classification: { kind: 'other', message: `timeout after ${req.timeoutMs} ms` }, raw, ...extra };
  }
  const cls = classifyEngineFailure(raw, now(), assumeTimezone);
  if (cls.kind === 'rate_limited') return { ok: false, failure: 'rate_limited', classification: cls, raw, ...extra };
  if (cls.kind === 'auth_failed') return { ok: false, failure: 'auth_failed', classification: cls, raw, ...extra };
  if (cls.kind === 'max_turns') return { ok: false, failure: 'max_turns', classification: cls, raw, ...extra };
  if (cls.kind === 'other') return { ok: false, failure: 'nonzero_exit', classification: cls, raw, ...extra };
  const json = parseCliJson(raw.stdout);
  return { ok: true, classification: cls, text: typeof json?.result === 'string' ? json.result : raw.stdout, raw, ...extra };
}

/** executeEngine, but throws EngineUnavailableError when the quota is exhausted or login is gone. */
export async function executeEngineOrThrow(req: EngineRequest, o: RunOptions, now: () => Date, tz: string): Promise<EngineResult> {
  const r = await executeEngine(req, o, now, tz);
  if (r.classification.kind === 'rate_limited' || r.classification.kind === 'auth_failed') {
    throw new EngineUnavailableError(r.classification, req.step);
  }
  return r;
}
