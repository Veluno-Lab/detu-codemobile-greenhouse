import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderFileClassification } from './classify.js';
import type { Range } from './prescreen.js';
import type { Logger } from '../config/logger.js';
import type { Redactor } from '../config/redact.js';
import type { AgentConfig } from '../config/schema.js';
import { extractJson } from '../engine/json.js';
import { loadPrompt, renderPrompt } from '../engine/prompt.js';
import type { EngineRequest, EngineResult } from '../engine/runner.js';
import type { JobRow } from '../queue/queue.js';
import { validateImpact } from '../schemas.js';
import type { PrepareResult } from '../workflow/prepare.js';
import { syncRuntimeAssets } from '../workflow/runtime-assets.js';
import { readFileSync } from 'node:fs';

export type ImpactAnalysis = { mobile_change_required: boolean; impacts: Array<{ mobile_impact: 'yes' | 'no' | 'unsure' }> } & Record<string, unknown>;

export class AnalysisError extends Error {
  constructor(message: string, readonly kind: 'engine_failed' | 'bad_output') {
    super(message);
    this.name = 'AnalysisError';
  }
}

export interface AnalyzerDeps {
  /** Throws EngineUnavailableError for quota/login problems (real runner); tests inject fakes. */
  runEngine: (req: EngineRequest) => Promise<EngineResult>;
  runtimeDir: string;
  schemaPath: string;
  jobDataDir: string; // <data>/jobs/<id>: prompt + raw replies are kept for debugging
  config: Pick<AgentConfig, 'claude'>;
  logger: Logger;
  redact: Redactor;
  memoryNotes?: string;
  mockImpact?: unknown; // used only when config.claude.mode === 'mock'
}

export interface AnalysisOutcome {
  impact: ImpactAnalysis;
  source: 'rules' | 'claude' | 'mock';
  attempts: number;
  meta: { costUsd: number; turns: number };
}

/** Untrusted text (diff, file names, commit subjects) must not be able to close the <diff_data> block early. */
export const neutralizeTags = (s: string): string => s.replace(/<\s*\/?\s*(diff_data|schema)\s*>/gi, (m) => m.replace('<', '‹').replace('>', '›'));

const fmtRange = (r: { base: string | null; head: string | null }): string => (r.head ? `${r.base?.slice(0, 7) ?? '(gốc)'}..${r.head.slice(0, 7)}` : '(không đổi)');

/**
 * Step "analyze". Rules decide first (docs/test/web-only -> no Claude call at all). Otherwise Claude's reply must
 * parse and pass the JSON schema; invalid replies are retried with the validation errors, never patched up.
 * Facts we already know (job id, SHA range) and the yes/no rollup are set by code, not trusted from the model.
 */
export async function analyzeChanges(job: JobRow, prep: PrepareResult, d: AnalyzerDeps): Promise<AnalysisOutcome> {
  if (prep.skipped) return { impact: prep.skipped.impact as ImpactAnalysis, source: 'rules', attempts: 0, meta: { costUsd: 0, turns: 0 } };

  if (d.config.claude.mode === 'mock') {
    const base = (d.mockImpact ?? {}) as Record<string, unknown>;
    return { impact: finalize({ ...base, job_id: job.id, range: prep.range }, d.logger), source: 'mock', attempts: 0, meta: { costUsd: 0, turns: 0 } };
  }

  syncRuntimeAssets(prep.workspace.mobileDir, d.runtimeDir);
  mkdirSync(d.jobDataDir, { recursive: true });
  const schema = JSON.stringify(JSON.parse(readFileSync(d.schemaPath, 'utf8')));
  const prompt = renderPrompt(loadPrompt(d.runtimeDir, '01-analyze.md'), {
    job_id: job.id,
    be_range: fmtRange(prep.range.be),
    fe_range: fmtRange(prep.range.fe),
    file_classification: neutralizeTags(renderFileClassification(prep.files)),
    memory_notes: d.memoryNotes ?? '(chưa có ghi chú Memory liên quan)',
    diff_summary: neutralizeTags(prep.diffSummary || '(không có nội dung diff)'),
    impact_schema: schema,
  });
  writeFileSync(join(d.jobDataDir, 'analyze-prompt.md'), d.redact(prompt));

  const c = d.config.claude;
  const maxAttempts = 1 + c.retry.bad_output;
  const total = { costUsd: 0, turns: 0 };
  let feedback = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await d.runEngine({
      jobId: job.id,
      step: 'analyze',
      cwd: prep.workspace.mobileDir,
      prompt: feedback ? `${prompt}\n\n---\n${feedback}` : prompt,
      agent: 'change-analyzer',
      addDirs: [prep.workspace.be?.dir, prep.workspace.fe?.dir].filter((x): x is string => !!x),
      allowedTools: c.analyze_allowed_tools,
      disallowedTools: ['Edit', 'Write', 'Bash(git push *)'],
      permissionMode: 'dontAsk',
      maxTurns: c.max_turns.analyze,
      timeoutMs: c.timeouts_ms.analyze,
    });
    total.costUsd += res.meta.costUsd ?? 0;
    total.turns += res.meta.turns ?? 0;
    writeFileSync(join(d.jobDataDir, `analyze-reply-${attempt}.txt`), d.redact(res.text ?? res.raw.stdout.slice(0, 20000)));
    if (res.permissionDenials.length) d.logger.warn('analyzer was denied tools', { denied: res.permissionDenials });
    if (!res.ok) throw new AnalysisError(`Claude không hoàn thành bước phân tích (${res.failure}): ${res.classification.kind === 'other' ? res.classification.message : res.failure}`, 'engine_failed');

    const parsed = extractJson(res.text ?? '');
    if (parsed === undefined || typeof parsed !== 'object' || Array.isArray(parsed)) {
      feedback = 'Lần trả lời trước KHÔNG có khối JSON hợp lệ. Trả lại **chỉ** một khối JSON theo schema.';
      d.logger.warn('analysis reply has no JSON', { attempt });
      continue;
    }
    const candidate = { ...(parsed as Record<string, unknown>), job_id: job.id, range: prep.range as Range };
    const v = validateImpact(candidate);
    if (!v.ok) {
      feedback = `Lần trả lời trước KHÔNG hợp lệ theo schema: ${v.errors.slice(0, 10).join('; ')}. Trả lại **chỉ** một khối JSON hợp lệ.`;
      d.logger.warn('analysis reply failed schema', { attempt, errors: v.errors.slice(0, 5) });
      continue;
    }
    const impact = finalize(candidate, d.logger);
    writeFileSync(join(d.jobDataDir, 'impact.json'), JSON.stringify(impact, null, 2));
    return { impact, source: 'claude', attempts: attempt, meta: total };
  }
  throw new AnalysisError(`Claude không trả về JSON hợp lệ sau ${maxAttempts} lần thử`, 'bad_output');
}

/** The rollup is computed here: mobile work is required iff at least one impact is a confirmed "yes". */
function finalize(raw: Record<string, unknown>, logger: Logger): ImpactAnalysis {
  const impacts = (raw.impacts ?? []) as Array<{ mobile_impact: 'yes' | 'no' | 'unsure' }>;
  const required = impacts.some((i) => i.mobile_impact === 'yes');
  if (raw.mobile_change_required !== required) logger.warn('mobile_change_required corrected from impacts', { model: raw.mobile_change_required, computed: required });
  return { ...raw, mobile_change_required: required } as ImpactAnalysis;
}
