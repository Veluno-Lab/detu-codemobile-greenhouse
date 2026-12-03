import { execFile } from 'node:child_process';
import type { Redactor } from '../config/redact.js';

export class GitError extends Error {
  constructor(message: string, readonly args: string[], readonly code?: number | string | null) {
    super(message);
    this.name = 'GitError';
  }
}

export const SHA_RE = /^[0-9a-f]{7,40}$/;
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export function assertSha(sha: string): string {
  if (!SHA_RE.test(sha)) throw new GitError(`not a commit sha: ${JSON.stringify(sha).slice(0, 60)}`, []);
  return sha;
}

export interface GitRunner {
  (args: string[], opts?: { cwd?: string; gitDir?: string; timeoutMs?: number; allowFail?: boolean }): Promise<string>;
}

/**
 * git without a shell: arguments are an array, prompts are disabled, errors are redacted
 * (a remote URL may contain a token). Callers must validate any value that came from outside.
 */
export function createGit(redact: Redactor, baseEnv: NodeJS.ProcessEnv = process.env): GitRunner {
  return (args, opts = {}) =>
    new Promise((resolve, reject) => {
      const full = opts.gitDir ? [`--git-dir=${opts.gitDir}`, ...args] : args;
      execFile(
        'git',
        full,
        {
          cwd: opts.cwd,
          timeout: opts.timeoutMs ?? 300_000,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...baseEnv, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', LC_ALL: 'C' },
        },
        (err, stdout, stderr) => {
          if (err) {
            if (opts.allowFail) return resolve('');
            const detail = redact(`${stderr || (err as Error).message}`.trim()).slice(0, 800);
            return reject(new GitError(`git ${redact(args[0] ?? '')} failed: ${detail}`, args.map((a) => redact(a)), (err as { code?: number | string }).code));
          }
          resolve(stdout);
        },
      );
    });
}
