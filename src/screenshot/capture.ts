import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

export interface RouteSpec {
  name: string;
  path: string;
}

export interface CaptureResult {
  name: string;
  path: string;
  file?: string;
  error?: string;
}

/** Real Chromium, mobile-sized viewport. Per-route failures are reported, never thrown (one bad page must not hide the others). */
export async function capturePages(o: { baseUrl: string; routes: RouteSpec[]; viewport: { width: number; height: number }; outDir: string; prefix: string; timeoutMs?: number }): Promise<CaptureResult[]> {
  mkdirSync(o.outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: o.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'vi-VN', reducedMotion: 'reduce' });
    const results: CaptureResult[] = [];
    for (const r of o.routes) {
      const page = await ctx.newPage();
      try {
        await page.goto(new URL(r.path, o.baseUrl).toString(), { waitUntil: 'load', timeout: o.timeoutMs ?? 30_000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
        await page.waitForTimeout(500);
        const file = join(o.outDir, `${o.prefix}-${r.name}.png`);
        await page.screenshot({ path: file, animations: 'disabled', fullPage: false });
        results.push({ name: r.name, path: r.path, file });
      } catch (e) {
        results.push({ name: r.name, path: r.path, error: (e as Error).message.split('\n')[0] });
      } finally {
        await page.close();
      }
    }
    return results;
  } finally {
    await browser.close();
  }
}
