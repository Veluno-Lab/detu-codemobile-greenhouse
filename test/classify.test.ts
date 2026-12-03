import { describe, expect, it } from 'vitest';
import { buildClassifyConfig, byPriority, classifyFiles, globToRegExp, kindOf, moduleOf, compileModuleMap, renderFileClassification, summarize } from '../src/analysis/classify.js';
import { loadConfig } from '../src/config/load.js';

describe('globToRegExp', () => {
  it('matches ** across directories and * within a segment', () => {
    expect(globToRegExp('src/modules/orders/**').test('src/modules/orders/dto/order.dto.ts')).toBe(true);
    expect(globToRegExp('src/modules/orders/**').test('src/modules/orders')).toBe(false);
    expect(globToRegExp('src/*.ts').test('src/a.ts')).toBe(true);
    expect(globToRegExp('src/*.ts').test('src/x/a.ts')).toBe(false);
    expect(globToRegExp('**/*.spec.ts').test('a/b/c.spec.ts')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false); // dot is literal
  });
});

describe('moduleOf', () => {
  const m = compileModuleMap({ 'src/core/**': 'M01', 'src/core/notifications/**': 'M01', 'src/common/**': 'cross-cutting', 'src/x/**': 'BAD' });
  it('maps by glob; unknown otherwise; invalid module values become unknown', () => {
    expect(moduleOf(m, 'src/core/auth/a.ts')).toBe('M01');
    expect(moduleOf(m, 'src/common/db/x.ts')).toBe('cross-cutting');
    expect(moduleOf(m, 'src/elsewhere/a.ts')).toBe('unknown');
    expect(moduleOf(m, 'src/x/a.ts')).toBe('unknown');
  });
  it('prefers the more specific pattern', () => {
    const m2 = compileModuleMap({ 'src/**': 'M01', 'src/modules/orders/**': 'M04' });
    expect(moduleOf(m2, 'src/modules/orders/a.ts')).toBe('M04');
  });
});

describe('kindOf (paths mirror the real Backend/Frontend layout)', () => {
  const be: Array<[string, string]> = [
    ['src/modules/orders/orders.controller.ts', 'api-contract'],
    ['src/modules/orders/dto/order.dto.ts', 'api-contract'],
    ['src/modules/orders/schemas/order.schema.ts', 'db-schema'],
    ['src/modules/orders/orders.service.ts', 'business-rule'],
    ['src/modules/orders/domain/order-state.ts', 'business-rule'],
    ['src/common/auth/permissions.ts', 'auth'],
    ['src/common/auth/permission.guard.ts', 'auth'],
    ['src/core/auth/auth.controller.ts', 'auth'],
    ['test/unit/orders.spec.ts', 'test'],
    ['src/modules/orders/orders.service.spec.ts', 'test'],
    ['README.md', 'docs'],
    ['docs/api.md', 'docs'],
    ['Dockerfile', 'infra'],
    ['package.json', 'infra'],
    ['deploy/k8s.yaml', 'infra'],
    ['src/seed/seed.ts', 'other'],
  ];
  it.each(be)('BE %s -> %s', (p, k) => expect(kindOf('be', p)).toBe(k));

  const fe: Array<[string, string]> = [
    ['src/pages/orders/OrderList.tsx', 'ui'],
    ['src/components/Table.tsx', 'ui'],
    ['src/styles/app.css', 'ui'],
    ['src/api/client.ts', 'api-contract'],
    ['src/api/session.tsx', 'auth'],
    ['src/lib/status.ts', 'business-rule'],
    ['nginx.conf', 'infra'],
  ];
  it.each(fe)('FE %s -> %s', (p, k) => expect(kindOf('fe', p)).toBe(k));
});

describe('classifyFiles with the shipped example config', () => {
  const { config } = loadConfig('config/agent.config.example.yaml', {});
  const cfg = buildClassifyConfig(config.module_map, config.web_only_hints);
  const files = classifyFiles(
    'be',
    [
      { status: 'M', path: 'src/modules/orders/dto/order.dto.ts', additions: 3, deletions: 0 },
      { status: 'M', path: 'src/modules/reports/reports.service.ts', additions: 9, deletions: 2 },
      { status: 'A', path: 'src/common/auth/roles.ts', additions: 1, deletions: 0 },
      { status: 'M', path: 'src/brand-new/thing.ts', additions: 1, deletions: 1 },
    ],
    cfg,
  );
  it('assigns module, kind and the web-only hint', () => {
    expect(files.map((f) => [f.module, f.kind, f.webOnlyHint])).toEqual([
      ['M04', 'api-contract', false],
      ['M12', 'business-rule', true],
      ['cross-cutting', 'auth', false],
      ['unknown', 'other', false],
    ]);
  });
  it('FE shared libs (status/format/api) are cross-cutting, not unknown', () => {
    const fe = classifyFiles('fe', [
      { status: 'M', path: 'src/lib/status.ts', additions: 1, deletions: 0 },
      { status: 'M', path: 'src/api/client.ts', additions: 1, deletions: 0 },
    ], cfg);
    expect(fe.map((f) => f.module)).toEqual(['cross-cutting', 'cross-cutting']);
  });
  it('summarizes flags and orders by priority for prompts', () => {
    const s = summarize(files);
    expect(s.flags).toEqual({ apiContract: true, dbSchema: false, auth: true, ui: false });
    expect(s.byModule).toMatchObject({ M04: 1, M12: 1, 'cross-cutting': 1, unknown: 1 });
    expect(byPriority(files)[0]!.kind).toBe('api-contract');
    expect(renderFileClassification(files)).toContain('web-only-hint');
  });
});
