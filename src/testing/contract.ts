import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface MobileEndpoint {
  method: HttpMethod;
  path: string; // normalised, e.g. /orders/:p/decide
  file: string;
  line: number;
}
export interface BackendRoute {
  method: HttpMethod;
  path: string; // normalised, e.g. /orders/:id/decide
  file: string;
}

function walk(dir: string, accept: (f: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'www' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, accept, out);
    else if (accept(p)) out.push(p);
  }
  return out;
}

const PH = '\u0000';

/** "/orders/${id}/cancel?x=1" -> "/orders/:p/cancel". Returns undefined when a segment mixes variables and text (not checkable). */
export function normalizeMobilePath(raw: string): string | undefined {
  const noQuery = raw.split('?')[0]!.replace(/\$\{[^}]*\}/g, PH);
  const segs = noQuery.split('/');
  const out: string[] = [];
  for (const s of segs) {
    if (s === '') { out.push(''); continue; }
    if (s === PH) out.push(':p');
    else if (s.includes(PH)) return undefined; // e.g. `${id}${path}` or `abc${x}`: unknowable statically
    else out.push(s);
  }
  const p = out.join('/').replace(/\/+$/, '');
  return p === '' ? '/' : p;
}

// get/post/put/patch (our client) and useGet (query hook); not preceded by "." or a word char so map.get('/x') is ignored
const CALL = /(?<![.\w])(useGet|get|post|put|patch)\s*(?:<[^()]*>)?\(\s*(`[^`]*`|'[^']*'|"[^"]*")/g;
const METHOD: Record<string, HttpMethod> = { useGet: 'GET', get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH' };

export function extractMobileEndpoints(srcDir: string): { endpoints: MobileEndpoint[]; skippedDynamic: number } {
  const endpoints: MobileEndpoint[] = [];
  let skippedDynamic = 0;
  for (const file of walk(srcDir, (f) => /\.(ts|tsx)$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(CALL)) {
      const lit = m[2]!;
      const raw = lit.slice(1, -1);
      if (!raw.startsWith('/')) continue;
      const path = normalizeMobilePath(raw);
      if (path === undefined) { skippedDynamic++; continue; }
      endpoints.push({ method: METHOD[m[1]!]!, path, file: relative(srcDir, file), line: text.slice(0, m.index).split('\n').length });
    }
  }
  return { endpoints, skippedDynamic };
}

const CONTROLLER = /@Controller\(\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)?\s*\)/g;
const ROUTE = /@(Get|Post|Put|Patch|Delete)\(\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)?\s*\)/g;

/** Routes declared with NestJS decorators. The global `/api/v1` prefix is not included (the mobile base URL carries it). */
export function extractBackendRoutes(beSrcDir: string): BackendRoute[] {
  const routes: BackendRoute[] = [];
  for (const file of walk(beSrcDir, (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('@Controller')) continue;
    const ctrls = [...text.matchAll(CONTROLLER)].map((m) => ({ at: m.index!, prefix: m[1] ?? m[2] ?? m[3] ?? '' }));
    for (const m of text.matchAll(ROUTE)) {
      const owner = [...ctrls].reverse().find((c) => c.at < m.index!);
      if (!owner) continue;
      const sub = m[2] ?? m[3] ?? m[4] ?? '';
      const path = '/' + [owner.prefix, sub].map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
      routes.push({ method: m[1]!.toUpperCase() as HttpMethod, path: path === '/' ? '/' : path, file: relative(beSrcDir, file) });
    }
  }
  return routes;
}

function segMatch(mob: string, be: string): boolean {
  return be.startsWith(':') || mob === ':p' || mob === be;
}

export function routeMatches(ep: MobileEndpoint, r: BackendRoute): boolean {
  if (ep.method !== r.method) return false;
  const a = ep.path.split('/');
  const b = r.path.split('/');
  return a.length === b.length && a.every((s, i) => segMatch(s, b[i]!));
}

export interface ContractResult {
  checked: number;
  skippedDynamic: number;
  backendRoutes: number;
  missing: MobileEndpoint[];
}

/** Every endpoint the mobile app calls must still exist (method + path shape) in the Backend at the target commit. */
export function checkContract(mobileSrcDir: string, beSrcDir: string): ContractResult {
  const { endpoints, skippedDynamic } = extractMobileEndpoints(mobileSrcDir);
  const routes = extractBackendRoutes(beSrcDir);
  const seen = new Set<string>();
  const missing: MobileEndpoint[] = [];
  for (const ep of endpoints) {
    if (routes.some((r) => routeMatches(ep, r))) continue;
    const key = `${ep.method} ${ep.path}`;
    if (!seen.has(key)) { seen.add(key); missing.push(ep); }
  }
  return { checked: endpoints.length, skippedDynamic, backendRoutes: routes.length, missing };
}
