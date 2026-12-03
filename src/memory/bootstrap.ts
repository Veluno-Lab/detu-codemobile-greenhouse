import { z } from 'zod';
import type { Logger } from '../config/logger.js';
import type { AgentConfig } from '../config/schema.js';
import { extractJson } from '../engine/json.js';
import { loadPrompt, renderPrompt } from '../engine/prompt.js';
import type { EngineRequest, EngineResult } from '../engine/runner.js';
import type { MemoryStore } from './store.js';
import { syncRuntimeAssets } from '../workflow/runtime-assets.js';

const noteSchema = z.object({
  path: z.string().regex(/^(project|scenarios)\/[a-z0-9][a-z0-9-]*\.md$/),
  status: z.enum(['inferred', 'needs-human']),
  modules: z.array(z.string().regex(/^M(0[1-9]|1[0-2])$/)).max(12),
  source: z.string().min(1).max(300),
  body: z.string().min(20).max(4000),
});
export const bootstrapReplySchema = z.object({ notes: z.array(noteSchema).min(1).max(20) });

export interface BootstrapDeps {
  store: MemoryStore;
  runEngine: (req: EngineRequest) => Promise<EngineResult>;
  runtimeDir: string;
  dirs: { docs: string; be: string; fe: string; mobile: string };
  cwd: string;
  config: Pick<AgentConfig, 'claude'>;
  logger: Logger;
}

/**
 * One-off: ask Claude (read-only) to write the initial knowledge notes from the project docs and code.
 * Everything it writes is stored as inferred/needs-human; confirmed notes are never overwritten.
 */
export async function bootstrapMemory(d: BootstrapDeps): Promise<{ proposed: string[]; rejected: Array<{ path: string; reason: string }>; costUsd: number }> {
  syncRuntimeAssets(d.cwd, d.runtimeDir); // the subagent definitions live in <cwd>/.claude (cwd = a mobile clone)
  const existing = d.store.list();
  const prompt = renderPrompt(loadPrompt(d.runtimeDir, '06-memory-bootstrap.md'), {
    docs_dir: d.dirs.docs, be_dir: d.dirs.be, fe_dir: d.dirs.fe, mobile_dir: d.dirs.mobile,
    existing_notes: existing.length ? existing.map((n) => `- ${n.path} [${n.status}]`).join('\n') : '(chưa có)',
  });
  const c = d.config.claude;
  let feedback = '';
  let cost = 0;
  for (let attempt = 1; attempt <= 1 + c.retry.bad_output; attempt++) {
    const res = await d.runEngine({
      jobId: 0, step: 'memory-bootstrap', cwd: d.cwd, prompt: feedback ? `${prompt}\n\n---\n${feedback}` : prompt,
      agent: 'domain-analyzer', addDirs: Object.values(d.dirs),
      allowedTools: ['Read', 'Glob', 'Grep'], disallowedTools: ['Edit', 'Write', 'Bash'],
      permissionMode: 'dontAsk', maxTurns: 80, timeoutMs: c.timeouts_ms.analyze * 2,
    });
    cost += res.meta.costUsd ?? 0;
    if (!res.ok) {
      const why = res.classification.kind === 'other' ? res.classification.message : res.failure;
      throw new Error(`memory bootstrap failed (${res.failure}): ${String(why).slice(0, 300)} ${res.raw.stderr.slice(0, 300)}`.trim());
    }
    const json = extractJson(res.text ?? '');
    const parsed = bootstrapReplySchema.safeParse(json);
    if (!parsed.success) {
      feedback = `Lần trước KHÔNG hợp lệ: ${parsed.error.issues.slice(0, 6).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}. Trả lại chỉ JSON hợp lệ.`;
      d.logger.warn('memory bootstrap reply invalid', { attempt });
      continue;
    }
    const proposed: string[] = [];
    const rejected: Array<{ path: string; reason: string }> = [];
    for (const n of parsed.data.notes) {
      try {
        await d.store.propose({ path: n.path, status: n.status, source: n.source, modules: n.modules, body: n.body }, `Bootstrap ${n.path}`);
        proposed.push(n.path);
      } catch (e) {
        rejected.push({ path: n.path, reason: (e as Error).message });
      }
    }
    return { proposed, rejected, costUsd: cost };
  }
  throw new Error('memory bootstrap: no valid reply');
}
