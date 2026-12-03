import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingEvent, RepoKey } from '../queue/queue.js';

/** Constant-time check of GitHub's `X-Hub-Signature-256` header against the raw request body. */
export function verifySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface RepoMap {
  be: string; // "owner/name"
  fe: string;
  branch: string; // tracked branch, e.g. "main"
}

/** "git@host:owner/name.git" | "https://github.com/owner/name.git" -> "owner/name" */
export function repoFullName(url: string): string {
  const m = url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/);
  if (!m) throw new Error(`Cannot derive owner/name from repo url: ${url}`);
  return m[1]!;
}

export type Parsed =
  | { kind: 'event'; event: IncomingEvent }
  | { kind: 'ignored'; reason: string }
  | { kind: 'pong' };

const ZERO = /^0+$/;

interface PushPayload {
  ref?: string; before?: string; after?: string; deleted?: boolean;
  repository?: { full_name?: string };
}
interface PrPayload {
  action?: string;
  repository?: { full_name?: string };
  pull_request?: { merged?: boolean; merge_commit_sha?: string | null; base?: { ref?: string; sha?: string } };
}

function repoKeyOf(fullName: string | undefined, map: RepoMap): RepoKey | undefined {
  if (!fullName) return undefined;
  const n = fullName.toLowerCase();
  if (n === map.be.toLowerCase()) return 'be';
  if (n === map.fe.toLowerCase()) return 'fe';
  return undefined;
}

/**
 * Turn a (signature-verified) GitHub payload into a queue event.
 * Only the tracked branch of the two Web repos is accepted; everything else is ignored, never an error.
 * Note: for a merged PR, `before` is the PR base sha at event time, which can differ from the true previous head;
 * the workspace step computes the real diff base from the last processed head per repo.
 */
export function parseGithubEvent(eventName: string | undefined, deliveryId: string | undefined, payload: unknown, map: RepoMap): Parsed {
  if (eventName === 'ping') return { kind: 'pong' };
  const wantRef = `refs/heads/${map.branch}`;

  if (eventName === 'push') {
    const p = payload as PushPayload;
    const repo = repoKeyOf(p.repository?.full_name, map);
    if (!repo) return { kind: 'ignored', reason: 'repository not tracked' };
    if (p.ref !== wantRef) return { kind: 'ignored', reason: `ref ${p.ref ?? '?'} is not ${wantRef}` };
    if (p.deleted || !p.after || ZERO.test(p.after)) return { kind: 'ignored', reason: 'branch deleted' };
    const before = p.before && !ZERO.test(p.before) ? p.before : null;
    return { kind: 'event', event: { deliveryId, repo, ref: p.ref, beforeSha: before, headSha: p.after, kind: 'push' } };
  }

  if (eventName === 'pull_request') {
    const p = payload as PrPayload;
    const repo = repoKeyOf(p.repository?.full_name, map);
    if (!repo) return { kind: 'ignored', reason: 'repository not tracked' };
    const pr = p.pull_request;
    if (p.action !== 'closed' || !pr?.merged) return { kind: 'ignored', reason: 'pull request not merged' };
    if (pr.base?.ref !== map.branch) return { kind: 'ignored', reason: `PR base is not ${map.branch}` };
    if (!pr.merge_commit_sha) return { kind: 'ignored', reason: 'merged PR without merge_commit_sha' };
    return {
      kind: 'event',
      event: { deliveryId, repo, ref: wantRef, beforeSha: pr.base?.sha ?? null, headSha: pr.merge_commit_sha, kind: 'pr_merged' },
    };
  }

  return { kind: 'ignored', reason: `event ${eventName ?? '(none)'} not handled` };
}
