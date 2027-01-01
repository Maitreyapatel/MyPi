import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  cookie,
  errorMessage,
  readJson,
  safeEqual,
  sendJson,
  sha256,
  writeFileAtomic,
} from '@mypi/shared';
import type { DaemonContext } from './main.js';
import { draining, inflight, routeFailure, writeOpen } from './server.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const SECURITY = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};
/**
 * Daemon routes the browser may call (everything else, e.g. shutdown, stays socket-only). Remote
 * use classes each of these once (packages/remote/src/ops.ts); a test checks both lists agree.
 */
export const EXPOSED_ROUTES = [
  'status',
  'home',
  'home/summary',
  // 0.28: Today (what needs you, what runs, what happened).
  'today',
  ...[
    'list',
    'get',
    'search',
    'edit',
    'forget',
    'pin',
    'restore',
    'feedback',
    'undo',
    'journal',
    'last-recall',
    'episodes',
    'settings',
    'review',
    'map',
    'project',
    'project/change',
    'topic/edit',
    'move',
    'curate',
    'curate/undo',
    'private',
    'here',
    'share',
    'team-wide',
    'ok',
    'wrong',
  ].map((r) => `memory/${r}`),
  ...[
    'list',
    'get',
    'snapshot',
    'stop',
    'pause',
    'resume',
    'confirm',
    // 0.35: open a run's pull request. Only at this computer (class `never`).
    'pr',
    'report',
    'log',
    'diff',
    'note',
    'note/retire',
    'mode',
    'agents',
    'lead',
    'budget',
    'playbook',
    'agent-stop',
    'transcript',
    'events',
    'questions',
    'answer',
    'repos',
    'specs',
    'parse-spec',
    // 0.29: the new-run form checks a spec in a copy of the repository before it starts.
    'check',
    'launch',
    // 0.32: goals MyPi can measure in a repository, measured in a copy (mypi try, the first run).
    'goals',
    // 0.32: the sample project in ~/mypi-sample, for a first run with no repository at hand.
    'sample',
    'plan',
    'hosts/list',
    'hosts/test',
    'hosts/add',
    'hosts/remove',
    // 0.30: a project's record of what was tried, as findings.
    'tried',
    // 0.31: watches, a result measured again on a schedule (ADR 0010).
    'watches',
    'watch',
    'watch/now',
    'watch/investigate',
    'watch/remove',
    'watch/accept',
  ].map((r) => `research/${r}`),
  ...['list', 'new', 'lead', 'get', 'send', 'stop', 'undo', 'decide', 'archive'].map(
    (r) => `chat/${r}`,
  ),
  // 0.18: the Pi coding sessions on this computer.
  ...[
    'list',
    'get',
    'output',
    'models',
    'projects',
    'send',
    'stop',
    'notify',
    'approvals',
    'approve',
    'new',
    'continue',
    'end',
    'answer',
  ].map((r) => `sessions/${r}`),
  // 0.33: the evidence of the work in a folder, and its card.
  'evidence/get',
  // 0.33: posting cards on pull requests: the answer, the cards waiting, posting one.
  'evidence/choice',
  // 0.33: Settings' list of the projects with an answer of their own.
  'evidence/choices',
  'evidence/choose',
  'evidence/pending',
  'evidence/post',
  // 0.33: a repeat on a second computer: a pull request's card, and sending what was measured.
  // Both are for the person at this computer only (class `never`); no page calls them.
  'evidence/card',
  'evidence/repeat',
  ...[
    'status',
    'view',
    'sync',
    'invite',
    'conflict',
    'suggestion',
    'dismiss',
    'runs',
    'run',
    'comment',
    'direction',
    'experts',
    // 0.35: a teammate's page.
    'person',
    'digest',
    'handbook',
    'handbook/add',
    // 0.25: merging two projects that both sync (Memories asks first).
    'merge',
    'merge/preview',
    // 0.26: hand-offs to you, and dismissing one (sending one is for this computer's terminal).
    'handoffs',
    'handoff/dismiss',
    'steer',
    // 0.35: Your MyPi: reading it, saving its page, a first draft of the page, and the choices
    // of who gets what, which are for the person at this computer only (class `never`).
    'agent',
    'agent/page',
    'agent/draft',
    'agent/switch',
    'agent/use',
    'agent/allow',
    'agent/disallow',
    'agent/opened',
  ].map((r) => `team/${r}`),
  // 0.35: threads with teammates, through your MyPis. What an agent's tool reads (`threads/read`) is
  // for this computer's socket only.
  ...[
    'list',
    'get',
    'people',
    'answers',
    'ask',
    'request',
    'reply',
    'send',
    'drop',
    'state',
    'takeback',
    'delete',
    'seen',
    // A teammate's request: its plan, and what only the person at this computer does with it.
    'plan',
    'plan/make',
    'plan/save',
    'start',
    'decline',
  ].map((r) => `threads/${r}`),
  // 0.36: a team's board. What an agent reads and proposes (`goals/read`, `goals/propose`) stays on the socket.
  ...['board', 'get', 'add', 'act', 'follow', 'delete', 'proposal', 'start', 'check'].map(
    (r) => `goals/${r}`,
  ),
  // 0.36: names of files for the heads-up: where the person said yes, and that word.
  'files/state',
  'files/yes',
  // 0.38: experts, from the topics of a project (STEP2 of the experts plan).
  ...['experts', 'experts/one', 'experts/change', 'experts/take-out'],
  ...['status', 'screen', 'link', 'me'].map((r) => `cloud/${r}`),
  'agents/status',
  'agents/connect',
  'sources/preview',
  'sources/backfill',
  // 0.40: an import's draft, on this computer's own page only.
  ...['status', 'look', 'start', 'pause', 'preview', 'keep', 'drop', 'forget'].map(
    (r) => `import/${r}`,
  ),
  'notify/test',
];
const EXPOSED = new Set(EXPOSED_ROUTES.map((route) => `/${route}`));
const body = (req: IncomingMessage) => readJson(req);
const json = (res: ServerResponse, status: number, value: unknown) =>
  sendJson(res, status, value, { 'content-security-policy': SECURITY['content-security-policy'] });
/**
 * One-time links to the browser UI. A link is printed in a terminal or handed to the browser,
 * and the session it opens lasts 7 days: so each ticket works once, and only for a few minutes
 * (at most 15, the link `mypi try` prints, 0.32). It sits in the fragment, never sent in a request.
 */
export class Tickets {
  private readonly expires = new Map<string, number>();
  constructor(private readonly now = () => Date.now()) {}
  /** A new ticket that works for `minutes` (1 to 15, default 5). */
  add(minutes = 5): string {
    const ticket = randomBytes(24).toString('base64url');
    const ms = Math.min(15, Math.max(1, Math.round(minutes))) * 60_000;
    this.expires.set(ticket, this.now() + ms);
    setTimeout(() => this.expires.delete(ticket), ms).unref();
    return ticket;
  }
  /** Whether a ticket is good now. It is used up either way. */
  take(ticket: string): boolean {
    const until = this.expires.get(ticket);
    this.expires.delete(ticket);
    return until !== undefined && until > this.now();
  }
}
/** The browser UI on 127.0.0.1: one-time ticket → HttpOnly session cookie + CSRF header. */
/** Secrets a page never needs: the phone-alert token is shown as set or not, never its value. */
export function forBrowser(route: string, result: unknown): unknown {
  if (route !== '/memory/settings' || !result || typeof result !== 'object') return result;
  const settings = result as Record<string, unknown>;
  return settings.ntfyToken ? { ...settings, ntfyToken: '(set)' } : result;
}
export function webServer(d: DaemonContext) {
  let server: Server | undefined;
  let port = 0;
  const tickets = new Tickets();
  // Browser sessions survive restarts (hashed on disk, 7 days from the last visit), and the address
  // stays the same, so a bookmarked tab keeps working while MyPi runs.
  const where = join(d.context.dirs.state, 'web.json');
  const sessionsFile = join(d.context.dirs.state, 'web-sessions.json');
  const WEEK = 7 * 86_400_000;
  const read = <T>(path: string, fallback: T): T => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch {
      return fallback;
    }
  };
  let sessions = read<Record<string, { csrf: string; expires: number }>>(sessionsFile, {});
  const hash = sha256;
  const csrfFor = (id: string) => {
    const s = id ? sessions[hash(id)] : undefined;
    return s && s.expires > Date.now() ? s.csrf : undefined;
  };
  const remember = (id: string, csrf: string) => {
    sessions = Object.fromEntries(
      Object.entries(sessions).filter(([, s]) => s.expires > Date.now()),
    );
    sessions[hash(id)] = { csrf, expires: Date.now() + WEEK };
    void writeFileAtomic(sessionsFile, JSON.stringify(sessions)).catch(() => {});
  };
  const cookieFor = (id: string) =>
    `mypi_ui=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${WEEK / 1000}`;
  let streams = 0;
  const dist = fileURLToPath(new URL('./dist/', import.meta.resolve('@mypi/web/package.json')));
  // Open event streams, ended when this daemon stops (the page reconnects to the next one).
  const open = new Set<ServerResponse>();
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (draining.on) res.setHeader('connection', 'close');
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
      return json(res, 403, { error: { message: 'Wrong host.' } });
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`)
      return json(res, 403, { error: { message: 'Wrong origin.' } });
    const path = (req.url ?? '/').split('?')[0]!;
    if (req.method === 'POST' && path === '/session') {
      const input = await body(req).catch(() => ({}) as Record<string, unknown>);
      const current = cookie(req, 'mypi_ui');
      const existing = csrfFor(current);
      if (existing) {
        remember(current, existing);
        res.setHeader('set-cookie', cookieFor(current));
        return json(res, 200, { csrf: existing });
      }
      const ticket = typeof input.ticket === 'string' ? input.ticket : '';
      if (!tickets.take(ticket))
        return json(res, 401, { error: { message: 'This link has expired. Run mypi ui again.' } });
      const id = randomBytes(24).toString('base64url');
      const csrf = randomBytes(24).toString('base64url');
      remember(id, csrf);
      res.setHeader('set-cookie', cookieFor(id));
      return json(res, 200, { csrf });
    }
    if (path.startsWith('/api/')) {
      const csrf = csrfFor(cookie(req, 'mypi_ui'));
      if (!csrf)
        return json(res, 401, { error: { message: 'Session expired. Run mypi ui again.' } });
      d.touch();
      if (req.method === 'GET' && path === '/api/events') return stream(req, res);
      if (req.method === 'GET' && path === '/api/feed') return feed(req, res);
      if (req.method !== 'POST' || !safeEqual(String(req.headers['x-mypi-csrf'] ?? ''), csrf))
        return json(res, 403, { error: { message: 'Missing CSRF token.' } });
      const route = path.slice(4);
      const handler = EXPOSED.has(route) ? d.routes.get(route) : undefined;
      if (!handler) return json(res, 404, { error: { message: 'Not found.' } });
      // A page's request is work in progress: a hand-over to a new release waits for it.
      inflight.count++;
      res.once('close', () => inflight.count--);
      try {
        return json(res, 200, forBrowser(route, await handler(await body(req))));
      } catch (error) {
        const reply = routeFailure(`web ${route}`, error, d.log);
        return json(res, reply.status, reply.value);
      }
    }
    if (req.method !== 'GET') return json(res, 405, { error: { message: 'Method not allowed.' } });
    const file = path === '/' ? 'index.html' : normalize(path.slice(1));
    if (
      file.startsWith('..') ||
      !(file === 'index.html' || file.startsWith('assets/') || file === 'favicon.svg')
    )
      return json(res, 404, { error: { message: 'Not found.' } });
    try {
      const data = await readFile(join(dist, file));
      res.writeHead(200, {
        ...SECURITY,
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      });
      res.end(data);
    } catch {
      json(res, 404, { error: { message: 'The web UI is not built. Run pnpm build.' } });
    }
  };
  /**
   * Server-sent events. Durable research events carry `id:` (their sequence number), so a
   * reconnecting browser gets what it missed via Last-Event-ID.
   */
  const stream = async (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, {
      ...SECURITY,
      'content-type': 'text/event-stream',
      connection: 'keep-alive',
    });
    res.write('retry: 3000\n: connected\n\n');
    const query = new URL(req.url ?? '/', 'http://local').searchParams;
    const since = Number(req.headers['last-event-id'] ?? query.get('since') ?? NaN);
    let last = Number.isFinite(since) ? since : -1;
    type Sent = Record<string, unknown> & { seq?: number };
    const send = (event: Sent) =>
      writeOpen(
        res,
        `${event.seq !== undefined ? `id: ${event.seq}\n` : ''}data: ${JSON.stringify(event)}\n\n`,
      );
    const pending: Sent[] = [];
    let replaying = Number.isFinite(since);
    const off = d.events.on((event) => {
      if (replaying) return void pending.push(event);
      if (event.seq !== undefined) {
        if (event.seq <= last) return;
        last = event.seq;
      }
      send(event);
    });
    streams++;
    open.add(res);
    const keepalive = setInterval(() => writeOpen(res, ': ping\n\n'), 25_000);
    req.on('close', () => {
      off();
      streams--;
      open.delete(res);
      clearInterval(keepalive);
    });
    if (replaying) {
      const history = d.routes.get('/research/events');
      const result = history
        ? ((await history({ since, limit: 1001 })) as {
            events: { seq: number; task: string | null; type: string; at: number; data: object }[];
          })
        : { events: [] };
      if (result.events.length > 1000) send({ type: 'reset' });
      else
        for (const e of result.events) {
          send({ ...e.data, type: e.type, task: e.task, at: e.at, seq: e.seq });
          last = e.seq;
        }
      replaying = false;
      for (const event of pending.splice(0)) {
        if (event.seq !== undefined) {
          if (event.seq <= last) continue;
          last = event.seq;
        }
        send(event);
      }
    }
  };
  /**
   * One feed other than the events (0.18: `?topic=session&session=…&since=…`), as server-sent
   * events. This page is at the computer, so nothing is masked; it ends with `{type: "ended"}`.
   */
  const feed = async (req: IncomingMessage, res: ServerResponse) => {
    const args: Record<string, unknown> = Object.fromEntries(
      new URL(req.url ?? '/', 'http://local').searchParams,
    );
    const provider = d.topics.get(String(args.topic ?? ''));
    if (!provider) return json(res, 404, { error: { message: 'No such feed.' } });
    res.writeHead(200, {
      ...SECURITY,
      'content-type': 'text/event-stream',
      connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    let live = true;
    const send = (event: Record<string, unknown>) => {
      if (live) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    let stop: () => void = () => {};
    streams++;
    open.add(res);
    const keepalive = setInterval(() => writeOpen(res, ': ping\n\n'), 25_000);
    req.on('close', () => {
      live = false;
      stop();
      streams--;
      open.delete(res);
      clearInterval(keepalive);
    });
    try {
      stop = await provider.start(args, send, (message) => {
        send({ type: 'ended', message });
        live = false;
        res.end();
      });
      if (!live) stop();
    } catch (error) {
      send({ type: 'ended', message: (error as Error).message });
      res.end();
    }
  };
  /** Listen once, on the port used last time (or the ui-port setting) when it is free. */
  let starting: Promise<void> | undefined;
  const start = () =>
    (starting ??= (async () => {
      server = createServer((req, res) => {
        handle(req, res).catch((error) => {
          d.log(`web error: ${errorMessage(error)}`);
          if (!res.headersSent) json(res, 500, { error: { message: 'Internal error.' } });
        });
      });
      const preferred =
        Number((d.memory.settings() as { uiPort?: number }).uiPort) ||
        read<{ port?: number }>(where, {}).port ||
        0;
      const listen = (p: number) =>
        new Promise<void>((resolve, reject) => {
          server!.once('error', reject);
          server!.listen(p, '127.0.0.1', () => {
            server!.off('error', reject);
            resolve();
          });
        });
      await listen(preferred).catch(() => listen(0));
      port = (server.address() as { port: number }).port;
      await writeFileAtomic(where, JSON.stringify({ port }));
      d.addAlive(() => streams > 0);
      // On stop: end the event streams, keep answering for a second (each reply closes its
      // connection), then take no new connections and let requests in flight finish (up to 15 s)
      // before the memory closes.
      d.onStop(async () => {
        const web = server!;
        for (const res of open) res.end();
        await sleep(1_000);
        const closed = new Promise<void>((resolve) => web.close(() => resolve()));
        const idle = setInterval(() => web.closeIdleConnections(), 100);
        const cap = setTimeout(() => web.closeAllConnections(), 15_000);
        web.closeIdleConnections();
        await closed;
        clearInterval(idle);
        clearTimeout(cap);
      });
    })());
  // After a restart, open the remembered address again so bookmarked tabs reconnect.
  // Once leading: during a hand-over the old daemon still holds the port.
  if (existsSync(where))
    d.lead(() => void start().catch((error) => d.log(`web: ${errorMessage(error)}`)));
  /**
   * Start (once) and return a fresh one-time URL: to Today, or to one page (`/research/ID`, 0.32),
   * which keeps the ticket after it so the page opens there.
   */
  return async function open(options: { page?: string; minutes?: number } = {}): Promise<string> {
    await start();
    const ticket = tickets.add(options.minutes);
    return options.page
      ? `http://127.0.0.1:${port}/#${options.page}?ticket=${ticket}`
      : `http://127.0.0.1:${port}/#ticket=${ticket}`;
  };
}
