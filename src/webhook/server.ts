import Fastify, { type FastifyInstance } from 'fastify';
import type { JobQueue } from '../queue/queue.js';
import type { EngineState } from '../engine/state.js';
import type { Logger } from '../config/logger.js';
import { parseGithubEvent, verifySignature, type RepoMap } from './github.js';

export interface WebhookDeps {
  queue: JobQueue;
  engine: EngineState;
  logger: Logger;
  secret: string;
  path: string;
  maxBodyBytes: number;
  repos: RepoMap;
  now?: () => Date;
  /** Last result of the periodic `claude auth status` check, for /healthz. */
  authInfo?: () => unknown;
}

export function buildServer(deps: WebhookDeps): FastifyInstance {
  const app = Fastify({ bodyLimit: deps.maxBodyBytes, logger: false });
  const now = deps.now ?? (() => new Date());

  // Keep the raw bytes: the HMAC must be computed over exactly what GitHub sent.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.get('/healthz', async () => {
    const pause = deps.engine.pauseInfo(now());
    return {
      ok: true,
      queue: deps.queue.stats(),
      engine: { paused: pause.paused, until: pause.until?.toISOString() ?? null, reason: pause.reason ?? null },
      claude: deps.authInfo?.() ?? null,
    };
  });

  app.post(deps.path, async (req, reply) => {
    const raw = req.body as Buffer;
    const sig = req.headers['x-hub-signature-256'];
    if (!Buffer.isBuffer(raw) || !verifySignature(raw, typeof sig === 'string' ? sig : undefined, deps.secret)) {
      // Never log the payload or headers of an unauthenticated request.
      deps.logger.warn('webhook rejected: bad signature');
      return reply.code(401).send({ error: 'invalid signature' });
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      return reply.code(400).send({ error: 'invalid json' });
    }
    const eventName = headerString(req.headers['x-github-event']);
    const deliveryId = headerString(req.headers['x-github-delivery']);
    const parsed = parseGithubEvent(eventName, deliveryId, payload, deps.repos);

    if (parsed.kind === 'pong') return reply.code(200).send({ status: 'pong' });
    if (parsed.kind === 'ignored') {
      deps.logger.info('webhook ignored', { event: eventName, reason: parsed.reason });
      return reply.code(202).send({ status: 'ignored', reason: parsed.reason });
    }
    const res = deps.queue.enqueueEvent(parsed.event);
    if (!res.accepted) {
      deps.logger.info('webhook duplicate', { reason: res.reason, repo: parsed.event.repo, sha: parsed.event.headSha });
      return reply.code(200).send({ status: 'duplicate', reason: res.reason });
    }
    deps.logger.info('webhook queued', { repo: parsed.event.repo, sha: parsed.event.headSha, jobId: res.jobId, merged: res.merged });
    return reply.code(202).send({ status: 'queued', jobId: res.jobId, merged: res.merged });
  });

  return app;
}

function headerString(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}
