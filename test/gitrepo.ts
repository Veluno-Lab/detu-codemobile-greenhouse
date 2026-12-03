import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
export const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();

/** A throw-away local "remote". All content in tests is invented. */
export class TestRepo {
  readonly dir: string;
  constructor(name: string, branch = 'main') {
    this.dir = mkdtempSync(join(tmpdir(), `ghm-${name}-`));
    sh(this.dir, 'init', '-q', '-b', branch);
  }
  /** null content deletes the file. Returns the new commit sha. */
  commit(files: Record<string, string | Buffer | null>, msg: string): string {
    for (const [p, c] of Object.entries(files)) {
      const full = join(this.dir, p);
      if (c === null) rmSync(full, { force: true });
      else {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, c);
      }
    }
    sh(this.dir, 'add', '-A');
    sh(this.dir, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', msg);
    return sh(this.dir, 'rev-parse', 'HEAD');
  }
  git(...args: string[]): string {
    return sh(this.dir, ...args);
  }
  destroy(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
