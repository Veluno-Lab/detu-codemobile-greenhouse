import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const ajv = new Ajv2020.default({ allErrors: true, strict: false });
(addFormats as unknown as { default: (a: unknown) => void }).default(ajv);

function load(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../schemas/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

const impact = ajv.compile(load('impact-analysis.schema.json'));
const report = ajv.compile(load('job-report.schema.json'));

export interface Validation {
  ok: boolean;
  errors: string[];
}
const run = (fn: typeof impact, v: unknown): Validation => {
  const ok = fn(v) as boolean;
  return { ok, errors: ok ? [] : (fn.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message ?? ''}`.trim()) };
};

export const validateImpact = (v: unknown): Validation => run(impact, v);
export const validateJobReport = (v: unknown): Validation => run(report, v);
