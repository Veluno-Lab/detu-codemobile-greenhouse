import type { ChangedFile } from './diff.js';

export type WebRepo = 'be' | 'fe';
export type ChangeKind = 'api-contract' | 'db-schema' | 'auth' | 'business-rule' | 'ui' | 'infra' | 'docs' | 'test' | 'other';

export interface ClassifiedFile extends ChangedFile {
  repo: WebRepo;
  module: string; // M01..M12 | cross-cutting | unknown
  kind: ChangeKind;
  webOnlyHint: boolean;
}

const MODULE_RE = /^(M(0[1-9]|1[0-2])|unknown|cross-cutting)$/;

/** Glob (`**` any depth, `*` within a segment, `?` one char) -> anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++; // "**/" also matches zero directories
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export interface CompiledMap {
  entries: Array<{ re: RegExp; module: string; weight: number }>;
}

export function compileModuleMap(map: Record<string, string>): CompiledMap {
  return {
    entries: Object.entries(map).map(([glob, module]) => ({
      re: globToRegExp(glob),
      module: MODULE_RE.test(module) ? module : 'unknown',
      weight: glob.replace(/\*|\?/g, '').length, // longer literal part = more specific
    })),
  };
}

export function moduleOf(map: CompiledMap, path: string): string {
  let best: { module: string; weight: number } | undefined;
  for (const e of map.entries) if (e.re.test(path) && (!best || e.weight > best.weight)) best = e;
  return best?.module ?? 'unknown';
}

const TEST_RE = /(^|\/)(test|tests|__tests__)\/|\.(spec|test)\.[cm]?[jt]sx?$/;
const DOCS_RE = /(^|\/)docs?\/|\.(md|mdx|txt)$|(^|\/)(README|CHANGELOG|LICENSE)/i;
const INFRA_RE = /(^|\/)(Dockerfile|docker-compose[^/]*|nginx\.conf|deploy|\.github|\.gitlab-ci\.yml)(\/|$)|(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|vite\.config\.[cm]?ts|nest-cli\.json|\.env\.example)$/;
const AUTH_RE = /(^|\/)auth(\/|\.)|permission|(^|\/)roles?\.ts$|\.guard\.ts$|(^|\/)jwt|session/i;
const API_BE_RE = /\.controller\.ts$|(^|\/)dto\/|\.dto\.ts$/;
const DB_BE_RE = /(^|\/)(schemas?|entities|migrations)\/|\.schema\.ts$|\.enum\.ts$/;
const RULE_BE_RE = /\.service\.ts$|(^|\/)domain\/|state-?machine|\.events?\.ts$|\.cron\.ts$|(^|\/)events\//;

/** Rule-based kind of change. Order matters: tests/docs/infra first, then the more specific BE meanings. */
export function kindOf(repo: WebRepo, path: string): ChangeKind {
  if (TEST_RE.test(path)) return 'test';
  if (DOCS_RE.test(path)) return 'docs';
  if (INFRA_RE.test(path)) return 'infra';
  if (repo === 'be') {
    if (AUTH_RE.test(path)) return 'auth';
    if (API_BE_RE.test(path)) return 'api-contract';
    if (DB_BE_RE.test(path)) return 'db-schema';
    if (RULE_BE_RE.test(path)) return 'business-rule';
    return 'other';
  }
  // FE web
  if (/(^|\/)src\/api\//.test(path)) return AUTH_RE.test(path) ? 'auth' : 'api-contract';
  if (/(^|\/)src\/(pages|components|styles)\//.test(path)) return 'ui';
  if (/(^|\/)src\/lib\//.test(path)) return 'business-rule';
  return 'other';
}

export interface ClassifyConfig {
  moduleMap: Record<WebRepo, CompiledMap>;
  webOnly: RegExp[];
}

export function buildClassifyConfig(module_map: { be: Record<string, string>; fe: Record<string, string> }, webOnlyHints: string[]): ClassifyConfig {
  return {
    moduleMap: { be: compileModuleMap(module_map.be), fe: compileModuleMap(module_map.fe) },
    webOnly: webOnlyHints.map(globToRegExp),
  };
}

export function classifyFiles(repo: WebRepo, files: ChangedFile[], cfg: ClassifyConfig): ClassifiedFile[] {
  return files.map((f) => ({
    ...f,
    repo,
    module: moduleOf(cfg.moduleMap[repo], f.path),
    kind: kindOf(repo, f.path),
    webOnlyHint: cfg.webOnly.some((re) => re.test(f.path)),
  }));
}

export interface ChangeSummary {
  totalFiles: number;
  byModule: Record<string, number>;
  byKind: Partial<Record<ChangeKind, number>>;
  flags: { apiContract: boolean; dbSchema: boolean; auth: boolean; ui: boolean };
}

export function summarize(files: ClassifiedFile[]): ChangeSummary {
  const byModule: Record<string, number> = {};
  const byKind: Partial<Record<ChangeKind, number>> = {};
  for (const f of files) {
    byModule[f.module] = (byModule[f.module] ?? 0) + 1;
    byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
  }
  return {
    totalFiles: files.length,
    byModule,
    byKind,
    flags: { apiContract: !!byKind['api-contract'], dbSchema: !!byKind['db-schema'], auth: !!byKind.auth, ui: !!byKind.ui },
  };
}

/** Order for prompts: what most likely changes the mobile contract goes first. */
const PRIORITY: ChangeKind[] = ['api-contract', 'auth', 'db-schema', 'business-rule', 'ui', 'other', 'infra', 'docs', 'test'];
export function byPriority(files: ClassifiedFile[]): ClassifiedFile[] {
  return [...files].sort((a, b) => PRIORITY.indexOf(a.kind) - PRIORITY.indexOf(b.kind) || a.path.localeCompare(b.path));
}

/** Compact table for the {{file_classification}} prompt variable. */
export function renderFileClassification(files: ClassifiedFile[]): string {
  if (!files.length) return '(không có tệp thay đổi)';
  return byPriority(files)
    .map((f) => `${f.repo}\t${f.module}\t${f.kind}\t${f.status}\t+${f.additions ?? '?'}/-${f.deletions ?? '?'}\t${f.webOnlyHint ? 'web-only-hint\t' : ''}${f.path}`)
    .join('\n');
}
