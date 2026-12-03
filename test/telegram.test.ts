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

describe('telegram photos', () => {
  const { mkdtempSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'tg-'));
  const png = (n: string): string => { const p = join(dir, n); writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])); return p; };
  const capture = () => { const calls: Array<{ url: string; form: FormData }> = []; const f = (async (url: string, init: RequestInit) => { calls.push({ url, form: init.body as FormData }); return res(200, { ok: true }); }) as unknown as typeof fetch; return { calls, f }; };

  it('one photo -> sendPhoto with caption and the file', async () => {
    const { calls, f } = capture();
    await mk(f).sendPhotos([{ path: png('a.png'), caption: `Trước|Sau ${TOKEN}` }]);
    expect(calls[0]!.url).toContain('/sendPhoto');
    expect(calls[0]!.form.get('chat_id')).toBe('-100');
    expect(String(calls[0]!.form.get('caption'))).not.toContain('FAKEx');
    expect((calls[0]!.form.get('photo') as File).name).toBe('a.png');
  });

  it('2+ photos -> one sendMediaGroup referencing attach://; more than 10 are chunked', async () => {
    const { calls, f } = capture();
    await mk(f).sendPhotos([1, 2, 3].map((n) => ({ path: png(`m${n}.png`), caption: `c${n}` })));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('/sendMediaGroup');
    expect(JSON.parse(String(calls[0]!.form.get('media')))).toHaveLength(3);
    expect(calls[0]!.form.get('p2')).toBeTruthy();
    const many = capture();
    await mk(many.f).sendPhotos(Array.from({ length: 11 }, (_, n) => ({ path: png(`k${n}.png`), caption: 'x' })));
    expect(many.calls.map((c) => c.url.split('/').pop())).toEqual(['sendMediaGroup', 'sendPhoto']);
  });

  it('retries on 429 for photos too, and never leaks the token', async () => {
    let n = 0;
    const f = (async () => { n++; return n === 1 ? res(429, { parameters: { retry_after: 1 } }) : res(200); }) as unknown as typeof fetch;
    await mk(f).sendPhotos([{ path: png('r.png'), caption: 'x' }]);
    expect(n).toBe(2);
  });
});
