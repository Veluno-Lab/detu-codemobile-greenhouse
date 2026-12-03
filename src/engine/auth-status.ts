import type { AgentConfig, Secrets } from '../config/schema.js';
import { buildEnv, spawnCapture } from './runner.js';

/** Only non-identifying fields are kept: the CLI also prints an e-mail and an organisation id, which we never store or log. */
export interface ClaudeAuthStatus {
  loggedIn: boolean;
  authMethod?: string;
  subscriptionType?: string;
  loginExpiresAt?: Date;
}

export type AuthProbe = { ok: true; status: ClaudeAuthStatus } | { ok: false; error: string };

/** `claude auth status` (verified on CLI 2.1.332): free, no model call, JSON on stdout. */
export async function readAuthStatus(o: {
  cliPath: string;
  authMode: AgentConfig['claude']['auth_mode'];
  secrets: Secrets;
  baseEnv?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<AuthProbe> {
  const raw = await spawnCapture({
    cmd: o.cliPath,
    args: ['auth', 'status'],
    env: buildEnv(o.baseEnv ?? process.env, o.authMode, o.secrets),
    timeoutMs: o.timeoutMs ?? 20_000,
  });
  if (raw.spawnError) return { ok: false, error: raw.spawnError };
  if (raw.timedOut) return { ok: false, error: 'claude auth status timed out' };
  try {
    const j = JSON.parse(raw.stdout) as Record<string, unknown>;
    const exp = typeof j.loginExpiresAt === 'string' ? new Date(j.loginExpiresAt) : undefined;
    return {
      ok: true,
      status: {
        loggedIn: j.loggedIn === true,
        authMethod: typeof j.authMethod === 'string' ? j.authMethod : undefined,
        subscriptionType: typeof j.subscriptionType === 'string' ? j.subscriptionType : undefined,
        loginExpiresAt: exp && !Number.isNaN(exp.getTime()) ? exp : undefined,
      },
    };
  } catch {
    return { ok: false, error: `unexpected output from claude auth status (exit ${raw.exitCode})` };
  }
}
