import type { ClassifiedFile } from './classify.js';

export interface ShaRange {
  base: string | null;
  head: string | null;
}
export interface Range {
  be: ShaRange;
  fe: ShaRange;
}

export interface Prescreen {
  skipAi: boolean;
  reason?: string;
}

/**
 * Cheap, deterministic decision made BEFORE spending any Claude quota: when every changed file is
 * docs/tests, or sits in a feature that is intentionally web-only, no mobile change can be required.
 * Everything else (including infra/config) still goes to the AI analyzer.
 */
export function prescreen(files: ClassifiedFile[]): Prescreen {
  if (files.length === 0) return { skipAi: true, reason: 'Không có tệp thay đổi trong khoảng commit.' };
  if (files.every((f) => f.kind === 'docs' || f.kind === 'test')) {
    return { skipAi: true, reason: 'Chỉ thay đổi tài liệu và/hoặc test.' };
  }
  if (files.every((f) => f.webOnlyHint)) {
    return { skipAi: true, reason: 'Chỉ thay đổi ở chức năng được xác định là chỉ-web (web_only_hints).' };
  }
  return { skipAi: false };
}

/** Schema-valid ImpactAnalysis for a change that needs no mobile work; no AI involved. */
export function buildSkippedImpact(jobId: number, range: Range, files: ClassifiedFile[], reason: string) {
  const groups = new Map<string, ClassifiedFile[]>();
  for (const f of files) {
    const k = `${f.repo}|${f.module}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  return {
    job_id: jobId,
    range: {
      be: { base: range.be.base, head: range.be.head },
      fe: { base: range.fe.base, head: range.fe.head },
    },
    summary: `${reason} (kết luận theo quy tắc, không dùng AI)`,
    mobile_change_required: false,
    changes: files.map((f) => ({ file: `${f.repo === 'be' ? 'web-be' : 'web-fe'}: ${f.path}`, module: f.module, kind: f.kind, description: `${f.status} (${f.kind}, phân loại theo quy tắc)` })),
    impacts: [...groups.entries()].map(([key, fs]) => {
      const [repo, module] = key.split('|') as [string, string];
      return {
        module,
        web_change: `${fs.length} tệp ${repo === 'be' ? 'Backend' : 'Frontend'}: ${[...new Set(fs.map((x) => x.kind))].join(', ')}`,
        mobile_impact: 'no' as const,
        platforms: [] as Array<'zalo' | 'native'>,
        action: 'Không cần thay đổi mobile',
        confidence: 'inferred' as const,
        evidence: fs.slice(0, 5).map((x) => `${repo === 'be' ? 'web-be' : 'web-fe'}: ${x.path}`),
      };
    }),
    needs_human: [] as Array<{ question: string; reason: string }>,
  };
}
