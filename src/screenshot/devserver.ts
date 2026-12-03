import { spawn } from 'node:child_process';

export interface DevServerOptions {
  cwd: string;
  command: string; // e.g. "npx vite --host 127.0.0.1 --port {port} --strictPort"; run WITHOUT a shell
  port: number;
  env: NodeJS.ProcessEnv;
  readyTimeoutMs: number;
  fetchFn?: typeof fetch;
}

export class DevServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DevServerError';
  }
}

/** Start a dev server, wait until it answers HTTP, run `fn(baseUrl)`, then always kill the whole process group. */
export async function withDevServer<T>(o: DevServerOptions, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const [cmd, ...args] = o.command.replace(/\{port\}/g, String(o.port)).trim().split(/\s+/);
  if (!cmd) throw new DevServerError('empty dev server command');
  let log = '';
  const child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout.on('data', (b: Buffer) => { if (log.length < 8000) log += b.toString(); });
  child.stderr.on('data', (b: Buffer) => { if (log.length < 8000) log += b.toString(); });
  let exited = false;
  child.on('exit', () => { exited = true; });
  const kill = (): void => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* gone */
    }
    setTimeout(() => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 3000).unref();
  };
  const baseUrl = `http://127.0.0.1:${o.port}`;
  try {
    const f = o.fetchFn ?? fetch;
    const deadline = Date.now() + o.readyTimeoutMs;
    for (;;) {
      if (exited) throw new DevServerError(`dev server exited early: ${log.slice(-600)}`);
      try {
        const r = await f(baseUrl, { signal: AbortSignal.timeout(2000) });
        if (r.status < 500) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new DevServerError(`dev server not ready after ${o.readyTimeoutMs} ms: ${log.slice(-600)}`);
      await new Promise((r) => setTimeout(r, 400));
    }
    return await fn(baseUrl);
  } finally {
    kill();
  }
}
