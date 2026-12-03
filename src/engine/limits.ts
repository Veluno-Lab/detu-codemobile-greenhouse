/**
 * Classify a failed Claude Code CLI run: usage-limit exhausted / not logged in / other.
 *
 * IMPORTANT: the exact wording the real CLI prints when a Claude Pro quota is exhausted has NOT been
 * verified on a live machine yet (see docs/05-claude-engine.md, M0). The patterns below are
 * heuristics based on commonly reported messages. When a real message is captured, add it to
 * test/limits.test.ts and to the patterns here. Classification is only attempted when the run
 * actually failed, so Claude's normal answer text mentioning "rate limit" is never misread.
 */

export type EngineFailureKind = 'rate_limited' | 'auth_failed' | 'other';
export type RateLimitReason = 'usage_limit' | 'credit_balance' | 'http_429';
export type ResetSource = 'epoch' | 'iso' | 'clock-text' | 'none';

export type Classification =
  | { kind: 'none' }
  | { kind: 'max_turns'; message: string }
  | { kind: 'other'; message: string }
  | { kind: 'auth_failed'; message: string }
  | { kind: 'rate_limited'; reason: RateLimitReason; message: string; resetAt?: Date; resetSource: ResetSource };

export interface RunOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** Shape of `claude -p --output-format json` as observed on CLI 2.1.332 (fixtures/real-cli). */
export interface CliJson {
  is_error?: boolean;
  result?: unknown;
  subtype?: unknown; // 'success' | 'error_max_turns' | ... (note: 'success' even for "Not logged in")
  terminal_reason?: unknown; // 'completed' | 'max_turns' | 'api_error' | ...
  api_error_status?: unknown; // HTTP status of an API error, null otherwise
  permission_denials?: Array<{ tool_name?: string }>;
  total_cost_usd?: unknown;
  num_turns?: unknown;
  session_id?: unknown;
  error?: unknown;
}

export function parseCliJson(stdout: string): CliJson | undefined {
  const t = stdout.trim();
  if (!t.startsWith('{')) return undefined;
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === 'object' ? (v as CliJson) : undefined;
  } catch {
    return undefined;
  }
}

const CREDIT = /credit balance (is )?too low/i;
const RATE =
  /usage limit|rate[ _-]?limit(ed)?|limit reached|reached your (usage |message )?limit|quota (exceeded|exhausted)|exceeded your (usage|quota)|out of (usage|credits|messages)|too many requests|\b429\b/i;
const AUTH =
  /not logged in|please (run )?\/?login|run `?claude (auth )?login|invalid (api[- ]?key|x-api-key|bearer|token)|authentication[_ ]?(error|failed)|oauth token (has )?(expired|revoked)|unauthorized/i;

export function classifyEngineFailure(out: RunOutput, now: Date, assumeTimezone: string): Classification {
  const json = parseCliJson(out.stdout);
  const failed = out.exitCode !== 0 || json?.is_error === true;
  if (!failed) return { kind: 'none' };

  // Structured signals first (observed on the real CLI): they are more reliable than message wording.
  if (json?.subtype === 'error_max_turns' || json?.terminal_reason === 'max_turns') {
    return { kind: 'max_turns', message: 'Claude đạt giới hạn số lượt (--max-turns) trước khi hoàn thành' };
  }

  const parts: string[] = [out.stderr];
  if (json) {
    for (const v of [json.result, json.subtype, json.error]) if (typeof v === 'string') parts.push(v);
  } else {
    parts.push(out.stdout.slice(0, 2000), out.stdout.slice(-2000));
  }
  const text = parts.join('\n').trim();
  const message = text.replace(/\s+/g, ' ').slice(0, 400);

  const status = typeof json?.api_error_status === 'number' ? json.api_error_status : undefined;
  if (status === 429) {
    const reset = extractResetTime(text, now, assumeTimezone);
    return { kind: 'rate_limited', reason: 'http_429', message, resetAt: reset?.at, resetSource: reset?.source ?? 'none' };
  }
  if ((status === 401 || status === 403) && !CREDIT.test(text)) return { kind: 'auth_failed', message };

  if (CREDIT.test(text)) return { kind: 'rate_limited', reason: 'credit_balance', message, resetSource: 'none' };
  if (RATE.test(text)) {
    const reset = extractResetTime(text, now, assumeTimezone);
    return {
      kind: 'rate_limited',
      reason: /\b429\b|too many requests/i.test(text) && !/usage limit/i.test(text) ? 'http_429' : 'usage_limit',
      message,
      resetAt: reset?.at,
      resetSource: reset?.source ?? 'none',
    };
  }
  if (AUTH.test(text)) return { kind: 'auth_failed', message };
  return { kind: 'other', message };
}

const MAX_RESET_AHEAD_MS = 8 * 24 * 3600 * 1000;

export function extractResetTime(text: string, now: Date, tz: string): { at: Date; source: ResetSource } | undefined {
  const sane = (d: Date | undefined): Date | undefined =>
    d && !Number.isNaN(d.getTime()) && d.getTime() > now.getTime() && d.getTime() - now.getTime() <= MAX_RESET_AHEAD_MS ? d : undefined;

  // 1) "...limit reached|1764756000" or "reset(s) at 1764756000" (seconds or milliseconds)
  const ep = text.match(/limit reached\|(\d{10,13})\b/i) ?? text.match(/reset[s_ ]*(?:at|time)?["':=\s|]*(\d{10,13})\b/i);
  if (ep) {
    const n = Number(ep[1]);
    const d = sane(new Date(ep[1]!.length >= 13 ? n : n * 1000));
    if (d) return { at: d, source: 'epoch' };
  }
  // 2) ISO timestamp after the word reset
  const iso = text.match(/reset[s]?(?:\s+at)?\s*[:=]?\s*(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/i);
  if (iso) {
    const d = sane(new Date(/Z|[+-]\d{2}:?\d{2}$/.test(iso[1]!) ? iso[1]! : iso[1]! + 'Z'));
    if (d) return { at: d, source: 'iso' };
  }
  // 3) Clock text: "resets 3pm", "resets at 3:30 pm (Asia/Saigon)", "resets at 15:00"
  const ck = text.match(/resets?\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z_+-]+){1,2})\))?/i);
  if (ck && (ck[2] !== undefined || ck[3] !== undefined)) {
    let h = Number(ck[1]);
    const m = ck[2] ? Number(ck[2]) : 0;
    const ap = ck[3]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h <= 23 && m <= 59) {
      const d = sane(nextClockTime(h, m, ck[4] ?? tz, now) ?? (ck[4] ? nextClockTime(h, m, tz, now) : undefined));
      if (d) return { at: d, source: 'clock-text' };
    }
  }
  return undefined;
}

function tzOffsetMs(tz: string, at: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Next instant (> now) at which the wall clock in `tz` reads hour:minute. undefined if tz is invalid. */
export function nextClockTime(hour: number, minute: number, tz: string, now: Date): Date | undefined {
  try {
    const off = tzOffsetMs(tz, now);
    const local = new Date(now.getTime() + off);
    for (let i = 0; i < 2; i++) {
      const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + i, hour, minute, 0);
      let utc = guess - tzOffsetMs(tz, new Date(guess - off));
      utc = guess - tzOffsetMs(tz, new Date(utc));
      if (utc > now.getTime()) return new Date(utc);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** "HH:mm dd/MM/yyyy" in the given IANA zone. */
export function formatLocal(date: Date, tz: string): string {
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(date)
        .map((x) => [x.type, x.value]),
    );
    return `${p.hour}:${p.minute} ${p.day}/${p.month}/${p.year}`;
  } catch {
    return date.toISOString();
  }
}

export function formatDuration(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h} giờ ${m} phút` : `${m} phút`;
}
