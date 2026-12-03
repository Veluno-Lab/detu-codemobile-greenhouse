import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class LockHeldError extends Error {
  constructor(readonly pid: number) {
    super(`workspace is locked by running process ${pid}`);
    this.name = 'LockHeldError';
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Exclusive lock file for the whole mobile workspace. A lock left by a dead process is taken over. */
export function acquireWorkspaceLock(root: string, now: () => Date = () => new Date()): () => void {
  mkdirSync(root, { recursive: true });
  const file = join(root, '.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, at: now().toISOString() }), { flag: 'wx' });
      return () => {
        try {
          unlinkSync(file);
        } catch {
          /* already gone */
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0;
      try {
        pid = (JSON.parse(readFileSync(file, 'utf8')) as { pid?: number }).pid ?? 0;
      } catch {
        /* unreadable lock: treat as stale */
      }
      if (pid && alive(pid)) throw new LockHeldError(pid);
      try {
        unlinkSync(file);
      } catch {
        /* raced with another cleaner */
      }
    }
  }
  throw new LockHeldError(0);
}
