import type { Logger } from '../config/logger.js';
import type { Redactor } from '../config/redact.js';

export interface Notifier {
  send(text: string): Promise<void>;
}

export class TelegramError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'TelegramError';
  }
}

export interface TelegramOptions {
  token: string;
  chatId: string;
  maxChars: number;
  redact: Redactor;
  logger: Logger;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
}

/** Split on line boundaries so each message stays within Telegram's limit. */
export function splitMessage(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (line.length > max) {
      if (cur) { out.push(cur); cur = ''; }
      for (let i = 0; i < line.length; i += max) out.push(line.slice(i, i + max));
      continue;
    }
    if (cur.length + line.length + 1 > max) { out.push(cur); cur = line; }
    else cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}

export class TelegramNotifier implements Notifier {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retries: number;
  constructor(private readonly o: TelegramOptions) {
    this.fetchFn = o.fetchFn ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.retries = o.retries ?? 3;
  }

  async send(text: string): Promise<void> {
    for (const chunk of splitMessage(this.o.redact(text), this.o.maxChars)) await this.post(chunk);
  }

  private async post(text: string): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        // The token is part of the URL: never log or include the URL in errors.
        const res = await this.fetchFn(`https://api.telegram.org/bot${this.o.token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: this.o.chatId, text, disable_web_page_preview: true }),
        });
        if (res.ok) return;
        const body = (await res.json().catch(() => ({}))) as { description?: string; parameters?: { retry_after?: number } };
        const err = new TelegramError(`Telegram HTTP ${res.status}: ${body.description ?? 'error'}`, res.status);
        if (res.status === 429 && attempt < this.retries) {
          await this.sleep(((body.parameters?.retry_after ?? 1) + 0.5) * 1000);
          lastErr = err;
          continue;
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 429) throw err; // not retryable
        lastErr = err;
      } catch (e) {
        if (e instanceof TelegramError && e.status && e.status >= 400 && e.status < 500 && e.status !== 429) throw e;
        lastErr = e;
      }
      if (attempt < this.retries) await this.sleep(500 * 2 ** attempt);
    }
    const msg = this.o.redact(lastErr instanceof Error ? lastErr.message : String(lastErr));
    this.o.logger.error('telegram send failed', { error: msg });
    throw new TelegramError(`Telegram send failed: ${msg}`);
  }
}

/** Used when Telegram is disabled: logs instead of sending. */
export class LogNotifier implements Notifier {
  constructor(private readonly logger: Logger) {}
  async send(text: string): Promise<void> {
    this.logger.info('notification (telegram disabled)', { text });
  }
}
