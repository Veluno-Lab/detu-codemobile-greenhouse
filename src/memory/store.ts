import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Redactor } from '../config/redact.js';
import type { GitRunner } from '../workspace/git.js';

export type NoteStatus = 'confirmed' | 'inferred' | 'needs-human';

export interface Note {
  path: string; // relative to the memory dir, e.g. project/architecture.md
  status: NoteStatus;
  source: string;
  modules: string[];
  updated: string;
  body: string;
}

export class MemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryError';
  }
}

const AREAS = ['project', 'scenarios', 'lessons'];
const MAX_BODY = 4000;
const FM = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

export interface MemoryDeps {
  dir: string;
  seedDir?: string;
  git: GitRunner;
  redact: Redactor;
  now?: () => Date;
}

/** Markdown knowledge base with its own git history (= versions + restore). */
export class MemoryStore {
  private readonly now: () => Date;
  private readonly dir: string;
  constructor(private readonly d: MemoryDeps) {
    this.dir = resolve(d.dir);
    this.now = d.now ?? (() => new Date());
  }

  /** Create the directory, copy seed notes when empty, init git. Idempotent. */
  async ensure(): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    const fresh = readdirSync(this.dir).filter((f) => f !== '.git').length === 0;
    if (fresh && this.d.seedDir && existsSync(this.d.seedDir)) cpSync(this.d.seedDir, this.dir, { recursive: true });
    for (const a of AREAS) mkdirSync(join(this.dir, a), { recursive: true });
    if (!existsSync(join(this.dir, '.git'))) {
      await this.git(['init', '-q', '-b', 'main']);
      await this.commit('Initial memory');
    }
  }

  private git(args: string[]): Promise<string> {
    return this.d.git(['-c', 'user.name=GreenHouse Mobile Agent', '-c', 'user.email=agent@invalid.local', '-c', 'commit.gpgsign=false', ...args], { cwd: this.dir });
  }

  private async commit(message: string): Promise<boolean> {
    await this.git(['add', '-A']);
    const dirty = (await this.git(['status', '--porcelain'])).trim();
    if (!dirty && (await this.git(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => ''))) return false;
    await this.git(['commit', '-q', '--allow-empty', '-m', message]);
    return true;
  }

  private safePath(rel: string): string {
    const full = resolve(this.dir, rel);
    const inside = full.startsWith(this.dir + sep);
    const area = rel.split('/')[0] ?? '';
    if (!inside || !AREAS.includes(area) || !rel.endsWith('.md') || rel.includes('..')) {
      throw new MemoryError(`invalid memory path: ${rel} (must be <${AREAS.join('|')}>/….md inside the memory dir)`);
    }
    return full;
  }

  list(): Note[] {
    const out: Note[] = [];
    const walk = (d: string): void => {
      for (const name of readdirSync(d)) {
        if (name === '.git') continue;
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.md') && name !== 'README.md') {
          const n = this.parse(relative(this.dir, p), readFileSync(p, 'utf8'));
          if (n) out.push(n);
        }
      }
    };
    walk(this.dir);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private parse(path: string, text: string): Note | undefined {
    const m = FM.exec(text);
    if (!m) return undefined;
    let fm: Record<string, unknown>;
    try {
      fm = (parseYaml(m[1]!) ?? {}) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const status = fm.status as NoteStatus;
    if (!['confirmed', 'inferred', 'needs-human'].includes(status)) return undefined;
    return {
      path,
      status,
      source: String(fm.source ?? ''),
      modules: Array.isArray(fm.modules) ? fm.modules.map(String) : [],
      updated: fm.updated instanceof Date ? fm.updated.toISOString().slice(0, 10) : String(fm.updated ?? ''),
      body: m[2]!.trim(),
    };
  }

  private serialize(n: Note): string {
    return `---\n${stringifyYaml({ status: n.status, source: n.source, modules: n.modules, updated: n.updated }, { lineWidth: 0 }).trim()}\n---\n${n.body.trim()}\n`;
  }

  /**
   * Most relevant notes for a job: module match dominates, then keywords, then confidence.
   * Bounded by note count and characters so memory can never flood the prompt.
   */
  retrieve(o: { modules: string[]; keywords?: string[]; maxNotes: number; maxChars: number }): Note[] {
    const mods = new Set(o.modules.filter((m) => /^M\d\d$/.test(m)));
    const kws = (o.keywords ?? []).map((k) => k.toLowerCase()).filter((k) => k.length >= 3);
    const weight: Record<NoteStatus, number> = { confirmed: 2, inferred: 1, 'needs-human': 0 };
    const scored = this.list()
      .map((n) => {
        const hay = `${n.path} ${n.body}`.toLowerCase();
        const modScore = n.modules.filter((m) => mods.has(m)).length * 3;
        const kwScore = kws.filter((k) => hay.includes(k)).length;
        const general = n.path.startsWith('project/') && n.modules.length === 0 ? 1 : 0;
        return { n, score: modScore + kwScore + general + (modScore + kwScore > 0 ? weight[n.status] : 0) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.n.path.localeCompare(b.n.path));
    const picked: Note[] = [];
    let used = 0;
    for (const { n } of scored) {
      if (picked.length >= o.maxNotes) break;
      const room = o.maxChars - used;
      if (room < 200) break;
      const body = n.body.length > room ? `${n.body.slice(0, room - 40)}\n[... đã cắt ...]` : n.body;
      picked.push({ ...n, body });
      used += body.length + n.path.length + 40;
    }
    return picked;
  }

  /** Text block for the {{memory_notes}} prompt variable. Every note carries its confirmation status. */
  render(notes: Note[], lessons: string[] = []): string {
    if (!notes.length && !lessons.length) return '(chưa có ghi chú Memory liên quan)';
    const parts = notes.map((n) => `### ${n.path} [${n.status}]${n.modules.length ? ` (${n.modules.join(', ')})` : ''}\n${n.body}`);
    if (lessons.length) parts.push(`### Bài học gần đây từ các job trước\n${lessons.map((l) => `- ${l}`).join('\n')}`);
    return parts.join('\n\n');
  }

  /**
   * Save a note proposed by the AI or by code. The AI can never create or upgrade to `confirmed`;
   * notes containing secret-looking text are refused.
   */
  async propose(p: { path: string; status: Exclude<NoteStatus, 'confirmed'>; source: string; modules: string[]; body: string }, message?: string): Promise<Note> {
    if ((p.status as string) === 'confirmed') throw new MemoryError('only a human may mark a note confirmed (agent memory confirm)');
    const full = this.safePath(p.path);
    if (p.body.length > MAX_BODY) throw new MemoryError(`note too long (${p.body.length} > ${MAX_BODY} characters)`);
    if (this.d.redact(p.body) !== p.body || this.d.redact(p.source) !== p.source) throw new MemoryError('note looks like it contains a secret; refused');
    const existing = existsSync(full) ? this.parse(p.path, readFileSync(full, 'utf8')) : undefined;
    if (existing?.status === 'confirmed') throw new MemoryError(`${p.path} is confirmed by a human; an automatic proposal may not overwrite it`);
    const note: Note = { path: p.path, status: p.status, source: p.source, modules: p.modules, updated: this.now().toISOString().slice(0, 10), body: p.body };
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, this.serialize(note));
    await this.commit(message ?? `Propose ${p.path} (${p.status})`);
    return note;
  }

  /** Human action (CLI): promote a note to confirmed. */
  async confirm(path: string): Promise<Note> {
    const full = this.safePath(path);
    const n = existsSync(full) ? this.parse(path, readFileSync(full, 'utf8')) : undefined;
    if (!n) throw new MemoryError(`no such note: ${path}`);
    const next: Note = { ...n, status: 'confirmed', updated: this.now().toISOString().slice(0, 10) };
    writeFileSync(full, this.serialize(next));
    await this.commit(`Confirm ${path}`);
    return next;
  }

  async history(max = 20): Promise<Array<{ commit: string; date: string; subject: string }>> {
    const out = await this.git(['log', `--max-count=${max}`, '--format=%H%x1f%aI%x1f%s']);
    return out.split('\n').filter(Boolean).map((l) => {
      const [commit = '', date = '', subject = ''] = l.split('\x1f');
      return { commit, date, subject };
    });
  }

  /** Make the working files equal to an older version, recorded as a NEW commit (history is never rewritten). */
  async restore(commit: string): Promise<void> {
    if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new MemoryError('invalid commit id');
    await this.git(['rev-parse', '--verify', `${commit}^{commit}`]);
    await this.git(['rm', '-r', '-q', '--ignore-unmatch', '.']);
    await this.git(['checkout', commit, '--', '.']);
    await this.commit(`Restore memory to ${commit.slice(0, 7)}`);
  }
}
