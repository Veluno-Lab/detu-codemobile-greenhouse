/**
 * Pull one JSON object out of a model reply: the whole text, a ```json fence, or the first balanced {...}.
 * Returns undefined when nothing parses; callers treat that as bad output (and retry), never guess.
 */
export function extractJson(text: string): unknown | undefined {
  const t = text.trim();
  const tryParse = (s: string): unknown | undefined => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(t);
  if (whole !== undefined && typeof whole === 'object') return whole;

  for (const m of t.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)) {
    const v = tryParse(m[1]!);
    if (v !== undefined && typeof v === 'object') return v;
  }

  for (let start = t.indexOf('{'); start !== -1; start = t.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < t.length; i++) {
      const c = t[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        const v = tryParse(t.slice(start, i + 1));
        if (v !== undefined && typeof v === 'object') return v;
        break;
      }
    }
  }
  return undefined;
}
