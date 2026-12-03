import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export interface Comparison {
  name: string;
  width: number;
  height: number;
  changedPixels: number;
  percent: number; // share of changed pixels, 0..100
  changed: boolean; // above the configured threshold
  compositePath: string; // before | after | diff side by side
  diffPath: string;
}

function padTo(img: PNG, w: number, h: number): PNG {
  if (img.width === w && img.height === h) return img;
  const out = new PNG({ width: w, height: h });
  out.data.fill(255); // white background
  PNG.bitblt(img, out, 0, 0, img.width, img.height, 0, 0);
  return out;
}

/** Pixel comparison of two screenshots, plus one side-by-side image for people. */
/**
 * `thresholdPixels`: minimum number of differing pixels to call a page "changed". It is an absolute count on purpose:
 * a changed label on a phone-sized page is ~0.1% of its pixels, so a percentage threshold would hide real changes,
 * while rendering in one browser is deterministic (identical renders differ by 0 pixels).
 */
export function compareImages(beforePath: string, afterPath: string, outDir: string, name: string, thresholdPixels: number): Comparison {
  mkdirSync(outDir, { recursive: true });
  const b = PNG.sync.read(readFileSync(beforePath));
  const a = PNG.sync.read(readFileSync(afterPath));
  const w = Math.max(a.width, b.width);
  const h = Math.max(a.height, b.height);
  const bp = padTo(b, w, h);
  const ap = padTo(a, w, h);
  const diff = new PNG({ width: w, height: h });
  const changedPixels = pixelmatch(bp.data, ap.data, diff.data, w, h, { threshold: 0.1, includeAA: false });
  const percent = (changedPixels / (w * h)) * 100;

  const gap = 12;
  const comp = new PNG({ width: w * 3 + gap * 2, height: h });
  comp.data.fill(235);
  PNG.bitblt(bp, comp, 0, 0, w, h, 0, 0);
  PNG.bitblt(ap, comp, 0, 0, w, h, w + gap, 0);
  PNG.bitblt(diff, comp, 0, 0, w, h, (w + gap) * 2, 0);
  const diffPath = join(outDir, `${name}-diff.png`);
  const compositePath = join(outDir, `${name}-compare.png`);
  writeFileSync(diffPath, PNG.sync.write(diff));
  writeFileSync(compositePath, PNG.sync.write(comp));
  return { name, width: w, height: h, changedPixels, percent, changed: changedPixels >= Math.max(1, thresholdPixels), compositePath, diffPath };
}
