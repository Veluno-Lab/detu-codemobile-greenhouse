import { describe, expect, it } from 'vitest';
import { classifyEngineFailure, extractResetTime, formatLocal, nextClockTime } from '../src/engine/limits.js';

/**
 * ALL MESSAGES BELOW ARE SYNTHETIC examples of commonly reported wording. They are NOT captured from the
 * real CLI (unverified, see docs/05). Replace/add real captured messages here when available.
 */
const NOW = new Date('2026-12-03T02:00:00Z'); // 09:00 in Asia/Ho_Chi_Minh
const TZ = 'Asia/Ho_Chi_Minh';
const run = (stdout: string, stderr = '', exitCode: number | null = 1) => classifyEngineFailure({ stdout, stderr, exitCode }, NOW, TZ);

describe('classifyEngineFailure (synthetic messages)', () => {
  it('a successful run is never classified, even if the answer talks about rate limits', () => {
    const out = JSON.stringify({ is_error: false, result: 'Added a rate limit and usage limit check to the API' });
    expect(run(out, '', 0)).toEqual({ kind: 'none' });
  });

  it('usage limit with epoch reset time', () => {
    const epoch = Math.floor(new Date('2026-12-03T08:00:00Z').getTime() / 1000);
    const c = run(`Claude AI usage limit reached|${epoch}`);
    expect(c.kind).toBe('rate_limited');
    if (c.kind !== 'rate_limited') return;
    expect(c.reason).toBe('usage_limit');
    expect(c.resetAt?.toISOString()).toBe('2026-12-03T08:00:00.000Z');
    expect(c.resetSource).toBe('epoch');
  });

  it('usage limit given as JSON error with clock text and explicit time zone', () => {
    const c = run(JSON.stringify({ is_error: true, result: "You've reached your usage limit. Your limit will reset at 3pm (Asia/Ho_Chi_Minh)" }), '', 0);
    expect(c.kind).toBe('rate_limited');
    if (c.kind !== 'rate_limited') return;
    expect(c.resetAt?.toISOString()).toBe('2026-12-03T08:00:00.000Z'); // 15:00 +07:00
    expect(c.resetSource).toBe('clock-text');
  });

  it('clock text that has already passed today rolls to tomorrow', () => {
    const c = run('usage limit reached. resets 8am', '');
    if (c.kind !== 'rate_limited') throw new Error('expected rate_limited');
    expect(c.resetAt?.toISOString()).toBe('2026-12-03T01:00:00.000Z'.replace('03T01', '04T01')); // 08:00 +07 tomorrow
  });

  it('usage limit without any reset time -> rate_limited with unknown reset', () => {
    const c = run('', 'Error: usage limit reached');
    expect(c).toMatchObject({ kind: 'rate_limited', reason: 'usage_limit', resetSource: 'none' });
    expect((c as { resetAt?: Date }).resetAt).toBeUndefined();
  });

  it('credit balance too low is its own reason (does not reset by itself)', () => {
    expect(run('Credit balance is too low')).toMatchObject({ kind: 'rate_limited', reason: 'credit_balance' });
  });

  it('http 429 is rate limited', () => {
    expect(run('', 'API Error: 429 Too Many Requests')).toMatchObject({ kind: 'rate_limited', reason: 'http_429' });
  });

  it('not logged in / invalid token -> auth_failed', () => {
    expect(run('', 'Not logged in · Please run /login').kind).toBe('auth_failed');
    expect(run('', 'OAuth token has expired').kind).toBe('auth_failed');
  });

  it('unrelated failure -> other', () => {
    expect(run('', 'TypeError: x is not a function').kind).toBe('other');
  });
});

describe('reset time parsing', () => {
  it('rejects times in the past or absurdly far away', () => {
    expect(extractResetTime('limit reached|1000000000', NOW, TZ)).toBeUndefined();
    expect(extractResetTime(`limit reached|${Math.floor(NOW.getTime() / 1000) + 30 * 86400}`, NOW, TZ)).toBeUndefined();
  });
  it('parses ISO after "resets"', () => {
    expect(extractResetTime('resets at 2026-12-03T10:30:00Z', NOW, TZ)?.at.toISOString()).toBe('2026-12-03T10:30:00.000Z');
  });
  it('ignores bare numbers that are not clock times', () => {
    expect(extractResetTime('resets 3 times', NOW, TZ)).toBeUndefined();
  });
  it('invalid time zone name falls back to the configured zone', () => {
    expect(extractResetTime('resets 3pm (Mars/Olympus)', NOW, TZ)?.at.toISOString()).toBe('2026-12-03T08:00:00.000Z');
  });
  it('nextClockTime and formatLocal agree', () => {
    const d = nextClockTime(15, 0, TZ, NOW)!;
    expect(formatLocal(d, TZ)).toBe('15:00 03/12/2026');
  });
});

// ---- REAL outputs captured from Claude Code 2.1.332 on 2026-12-03 (fixtures/real-cli) ----
import { readFileSync } from 'node:fs';
const real = (n: string): string => JSON.stringify(JSON.parse(readFileSync(`fixtures/real-cli/${n}.json`, 'utf8')));

describe('classifyEngineFailure with REAL CLI output', () => {
  it('"Not logged in" (exit 1, is_error, subtype=success!) -> auth_failed', () => {
    expect(run(real('not-logged-in'), '', 1).kind).toBe('auth_failed');
  });
  it('error_max_turns -> max_turns (a job problem, not an engine outage)', () => {
    expect(run(real('max-turns'), '', 1).kind).toBe('max_turns');
  });
  it('a permission denial is a normal successful run', () => {
    expect(run(real('dontask-denied-write'), '', 0)).toEqual({ kind: 'none' });
    expect(run(real('acceptedits-write-ok'), '', 0)).toEqual({ kind: 'none' });
  });
});

describe('structured signals (shape from the real CLI; the 429 value itself is UNVERIFIED)', () => {
  it('api_error_status 429 -> rate_limited even if the wording is unknown', () => {
    const c = run(JSON.stringify({ is_error: true, terminal_reason: 'api_error', api_error_status: 429, result: 'Something went wrong' }), '', 1);
    expect(c).toMatchObject({ kind: 'rate_limited', reason: 'http_429' });
  });
  it('api_error_status 401 -> auth_failed', () => {
    expect(run(JSON.stringify({ is_error: true, api_error_status: 401, result: 'x' }), '', 1).kind).toBe('auth_failed');
  });
});
