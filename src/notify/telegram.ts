import type { Logger } from '../config/logger.js';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Redactor } from '../config/redact.js';

export interface Photo {
  path: string;
  caption: string;
}

export interface Notifier {
  send(text: string): Promise<void>;
  /** Optional: send images (one photo, or a media group of 2-10). */
  sendPhotos?(photos: Photo[]): Promise<void>;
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

  async sendPhotos(photos: Photo[]): Promise<void> {
    for (let i = 0; i < photos.length; i += 10) {
      const chunk = photos.slice(i, i + 10);
      if (chunk.length === 1) {
        await this.call('sendPhoto', () => {
          const f = new FormData();
          f.set('chat_id', this.o.chatId);
          f.set('caption', this.o.redact(chunk[0]!.caption).slice(0, 1000));
          f.set('photo', new Blob([readFileSync(chunk[0]!.path)], { type: 'image/png' }), basename(chunk[0]!.path));
          return f;
        });
      } else {
        await this.call('sendMediaGroup', () => {
          const f = new FormData();
          f.set('chat_id', this.o.chatId);
          f.set('media', JSON.stringify(chunk.map((p, n) => ({ type: 'photo', media: `attach://p${n}`, caption: this.o.redact(p.caption).slice(0, 1000) }))));
          chunk.forEach((p, n) => f.set(`p${n}`, new Blob([readFileSync(p.path)], { type: 'image/png' }), basename(p.path)));
          return f;
        });
      }
    }
  }

  private post(text: string): Promise<void> {
    return this.call('sendMessage', () => JSON.stringify({ chat_id: this.o.chatId, text, disable_web_page_preview: true }));
  }

  /** One Telegram API call with retry/backoff. The token is part of the URL: it is never logged or put in errors. */
  private async call(method: string, makeBody: () => string | FormData): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const body = makeBody();
        const res = await this.fetchFn(`https://api.telegram.org/bot${this.o.token}/${method}`, {
          method: 'POST',
          ...(typeof body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}),
          body,
        });
        if (res.ok) return;
        const err = await this.failure(res);
        if (res.status === 429 && attempt < this.retries) {
          await this.sleep(((err.retryAfter ?? 1) + 0.5) * 1000);
          lastErr = err.error;
          continue;
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 429) throw err.error; // not retryable
        lastErr = err.error;
      } catch (e) {
        if (e instanceof TelegramError && e.status && e.status >= 400 && e.status < 500 && e.status !== 429) throw e;
        lastErr = e;
      }
      if (attempt < this.retries) await this.sleep(500 * 2 ** attempt);
    }
    const msg = this.o.redact(lastErr instanceof Error ? lastErr.message : String(lastErr));
    this.o.logger.error('telegram send failed', { method, error: msg });
    throw new TelegramError(`Telegram send failed: ${msg}`);
  }

  private async failure(res: Response): Promise<{ error: TelegramError; retryAfter?: number }> {
    const body = (await res.json().catch(() => ({}))) as { description?: string; parameters?: { retry_after?: number } };
    return { error: new TelegramError(`Telegram HTTP ${res.status}: ${body.description ?? 'error'}`, res.status), retryAfter: body.parameters?.retry_after };
  }
}

export interface SeenChat {
  id: number;
  type: string;
  title: string;
}

/** `getUpdates`: the chats that recently talked to the bot. Needs at least one message sent to the bot/group after it was added. */
export async function listChats(token: string, redact: Redactor, fetchFn: typeof fetch = fetch): Promise<SeenChat[]> {
  let res: Response;
  try {
    res = await fetchFn(`https://api.telegram.org/bot${token}/getUpdates`, { signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new TelegramError(`Không gọi được Telegram: ${redact((e as Error).message)}`);
  }
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: Array<Record<string, { chat?: { id: number; type: string; title?: string; username?: string; first_name?: string } }>> };
  if (!res.ok || !j.ok) throw new TelegramError(`Telegram từ chối (HTTP ${res.status}): ${j.description ?? 'token sai?'}`, res.status);
  const seen = new Map<number, SeenChat>();
  for (const u of j.result ?? []) {
    for (const k of ['message', 'channel_post', 'my_chat_member', 'edited_message']) {
      const c = u[k]?.chat;
      if (c) seen.set(c.id, { id: c.id, type: c.type, title: c.title ?? c.username ?? c.first_name ?? '(không tên)' });
    }
  }
  return [...seen.values()];
}

/** Used when Telegram is disabled: logs instead of sending. */
export class LogNotifier implements Notifier {
  constructor(private readonly logger: Logger) {}
  async send(text: string): Promise<void> {
    this.logger.info('notification (telegram disabled)', { text });
  }
  async sendPhotos(photos: Photo[]): Promise<void> {
    this.logger.info('photos (telegram disabled)', { photos: photos.map((p) => ({ path: p.path, caption: p.caption })) });
  }
}
