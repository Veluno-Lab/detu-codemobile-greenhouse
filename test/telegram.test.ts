import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/config/logger.js';
import { createRedactor } from '../src/config/redact.js';
import { splitMessage, TelegramNotifier } from '../src/notify/telegram.js';

const TOKEN = '123456789:FAKExFAKExFAKExFAKExFAKExFAKExFAKE';
const redact = createRedactor([TOKEN]);
const logs: string[] = [];
const logger = createLogger({ level: 'debug', redact, sink: (l) => logs.push(l) });
const mk = (fetchFn: typeof fetch, retries = 2) => new TelegramNotifier({ token: TOKEN, chatId: '-100', maxChars: 50, redact, logger, fetchFn, sleep: async () => {}, retries });
const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

describe('telegram', () => {
  it('splits long text on line boundaries within the limit', () => {
    const parts = splitMessage(['aaaa', 'bbbb', 'cccc'].join('\n'), 9);
    expect(parts).toEqual(['aaaa\nbbbb', 'cccc']);
    expect(splitMessage('x'.repeat(25), 10).every((p) => p.length <= 10)).toBe(true);
  });

  it('sends chat_id and text, redacting secrets in the text', async () => {
    const calls: Array<{ url: string; body: { chat_id: string; text: string } }> = [];
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(init.body as string) }); return res(200, { ok: true }); }) as unknown as typeof fetch;
    await mk(f).send(`hello ${TOKEN}`);
    expect(calls[0]!.url).toContain('/sendMessage');
    expect(calls[0]!.body).toMatchObject({ chat_id: '-100' });
    expect(calls[0]!.body.text).not.toContain('FAKEx');
  });

  it('retries on 429 and on network errors, then succeeds', async () => {
    let n = 0;
    const f = (async () => { n++; if (n === 1) return res(429, { parameters: { retry_after: 1 } }); if (n === 2) throw new Error('network down'); return res(200); }) as unknown as typeof fetch;
    await mk(f).send('x');
    expect(n).toBe(3);
  });

  it('does not retry a 400 and never leaks the token in the error or logs', async () => {
    let n = 0;
    const f = (async () => { n++; return res(400, { description: 'chat not found' }); }) as unknown as typeof fetch;
    await expect(mk(f).send('x')).rejects.toThrow(/chat not found/);
    expect(n).toBe(1);
    expect(logs.join('\n')).not.toContain('FAKEx');
  });
});
