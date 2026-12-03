import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Copy the agent's CLAUDE.md, subagents, skills and permission settings into the job's mobile clone.
 * They are excluded from git (`.git/info/exclude`) so they can never end up in a PR (decision D-09).
 * Refuses to overwrite instructions the mobile repo already has.
 */
export function syncRuntimeAssets(mobileDir: string, runtimeDir: string): void {
  const claudeMd = join(mobileDir, 'CLAUDE.md');
  const claudeDir = join(mobileDir, '.claude');
  if (existsSync(claudeMd)) throw new Error('mobile repo already has a CLAUDE.md; a merge strategy is needed before the agent can run (docs/05)');
  if (existsSync(claudeDir)) throw new Error('mobile repo already has a .claude/ directory; a merge strategy is needed before the agent can run (docs/05)');

  mkdirSync(claudeDir, { recursive: true });
  cpSync(join(runtimeDir, 'CLAUDE.mobile.md'), claudeMd);
  cpSync(join(runtimeDir, '.claude', 'agents'), join(claudeDir, 'agents'), { recursive: true });
  cpSync(join(runtimeDir, '.claude', 'skills'), join(claudeDir, 'skills'), { recursive: true });
  cpSync(join(runtimeDir, 'claude-settings.mobile.json'), join(claudeDir, 'settings.json'));

  const exclude = join(mobileDir, '.git', 'info', 'exclude');
  const cur = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  const add = ['CLAUDE.md', '.claude/'].filter((l) => !cur.split('\n').includes(l));
  if (add.length) {
    mkdirSync(join(mobileDir, '.git', 'info'), { recursive: true });
    (cur === '' ? writeFileSync : appendFileSync)(exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
  }
}
