import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Fill {{name}} placeholders in ONE pass: a value that itself contains "{{x}}" (e.g. inside a diff)
 * is never expanded again. A placeholder without a value is an error, not an empty string.
 */
export function renderPrompt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new Error(`prompt variable not provided: ${name}`);
    return String(v);
  });
}

export function loadPrompt(runtimeDir: string, file: string): string {
  return readFileSync(join(runtimeDir, 'prompts', file), 'utf8');
}
