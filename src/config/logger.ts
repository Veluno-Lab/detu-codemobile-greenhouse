import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Redactor } from './redact.js';

export type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level: Level;
  redact: Redactor;
  dir?: string; // when set, also append JSON lines to <dir>/agent-YYYY-MM-DD.log
  sink?: (line: string) => void; // for tests
  now?: () => Date;
}

export function createLogger(opts: LoggerOptions, base: Record<string, unknown> = {}): Logger {
  const now = opts.now ?? (() => new Date());
  const sink = opts.sink ?? ((l: string) => process.stdout.write(l + '\n'));
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });

  const emit = (level: Level, msg: string, fields?: Record<string, unknown>): void => {
    if (ORDER[level] < ORDER[opts.level]) return;
    const ts = now();
    const line = opts.redact(JSON.stringify({ ts: ts.toISOString(), level, msg, ...base, ...fields }, errorReplacer));
    sink(line);
    if (opts.dir) appendFileSync(join(opts.dir, `agent-${ts.toISOString().slice(0, 10)}.log`), line + '\n');
  };

  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: (f) => createLogger(opts, { ...base, ...f }),
  };
}

function errorReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
  return value;
}
