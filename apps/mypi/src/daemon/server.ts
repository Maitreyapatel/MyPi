import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import {
  lineChannel,
  UserError,
  errorMessage,
  type Channel,
  type DaemonEvent,
  type FeedProvider,
} from '@mypi/shared';

export type Handler = (body: Record<string, unknown>) => unknown | Promise<unknown>;
/** Takes a two-way channel opened with `Upgrade: <kind>` (0.18: `mypi-live`, `mypi-host`). */
export type Upgrade = (channel: Channel) => void;
/** Events about sessions and chats carry their text: never on the stream every Pi process reads. */
const PRIVATE = ['chat.', 'sessions.'];
const MAX_BODY = 4 * 1024 * 1024;

/**
 * Write to an open stream, and nothing once it was ended. An ended stream is still there until its reader took the
 * rest (think of a tab the browser put to sleep), and nobody catches the error of a late write: it would stop MyPi.
 */
export function writeOpen(res: ServerResponse, text: string): void {
  if (!res.writableEnded) res.write(text);
}
/** Fan-out of daemon events to NDJSON subscribers (the extension, the web UI). */
export class Events {
  private subscribers = new Set<ServerResponse>();
  get listeners() {
    return this.subscribers.size;
  }
  emit(type: string, data: Record<string, unknown> = {}) {
    const event: DaemonEvent = { type, at: Date.now(), ...data };
    const line = `${JSON.stringify(event)}\n`;
    // Chats and sessions are for the browser only, and so is what is only for the page on this
    // computer; every Pi process reads the shared stream.
    if (!event.here && !PRIVATE.some((prefix) => type.startsWith(prefix)))
      for (const res of this.subscribers) writeOpen(res, line);
    for (const listener of this.local) listener(event);
  }
  private local = new Set<(event: DaemonEvent) => void>();
  on(listener: (event: DaemonEvent) => void) {
    this.local.add(listener);
    return () => this.local.delete(listener);
  }
  /** End every stream (on shutdown): subscribers reconnect, to the successor if there is one. */
  close() {
    for (const res of this.subscribers) res.end();
    this.subscribers.clear();
  }
  attach(res: ServerResponse) {
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    res.write(`${JSON.stringify({ type: 'hello', at: Date.now() })}\n`);
    this.subscribers.add(res);
    const keepalive = setInterval(() => writeOpen(res, '\n'), 25_000);
    res.on('close', () => {
      clearInterval(keepalive);
      this.subscribers.delete(res);
    });
  }
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MAX_BODY) throw new UserError('Request too large.', undefined, 'TOO_LARGE');
    parts.push(part as Buffer);
  }
  if (!parts.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new UserError('Request body must be a JSON object.', undefined, 'BAD_REQUEST');
  }
}
const send = (res: ServerResponse, status: number, value: unknown) => {
  const body = JSON.stringify(value ?? null);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
};
/** Requests being handled right now; a busy daemon is never replaced or stopped for idleness. */
export const inflight = { count: 0 };
/** Set while stopping: every reply says "Connection: close", so clients leave cleanly. */
export const draining = { on: false };
/** A route's answer: the HTTP status and the JSON to send. */
export interface RouteReply {
  status: number;
  value: unknown;
}
/** How every caller reports a failed route: a status for the kind of error, the words, the fix. */
export function routeFailure(
  path: string,
  error: unknown,
  log: (line: string) => void,
): RouteReply {
  const user = error instanceof UserError;
  if (!user)
    log(
      `error on ${path}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  const code = user ? error.code : 'INTERNAL';
  const status =
    code === 'NOT_FOUND'
      ? 404
      : code === 'RETRY'
        ? 503
        : code === 'TOO_LARGE'
          ? 413
          : code === 'CONFLICT'
            ? 409
            : user
              ? 400
              : 500;
  return {
    status,
    value: {
      error: {
        message: errorMessage(error),
        code,
        ...(user && error.fix ? { fix: error.fix } : {}),
      },
    },
  };
}
/**
 * Run one route the way the socket, the local browser and remote calls all do: it counts as busy
 * work while it runs, and a failure becomes a status and words.
 */
export async function runRoute(
  routes: Map<string, Handler>,
  path: string,
  body: Record<string, unknown>,
  log: (line: string) => void,
): Promise<RouteReply> {
  const handler = routes.get(path);
  if (!handler)
    return {
      status: 404,
      value: { error: { message: `Unknown route ${path}.`, code: 'NOT_FOUND' } },
    };
  inflight.count++;
  try {
    return { status: 200, value: await handler(body) };
  } catch (error) {
    return routeFailure(path, error, log);
  } finally {
    inflight.count--;
  }
}
/**
 * `GET /feed?topic=…` on the socket: one feed (0.18: `session`) as JSON lines, as paired browsers
 * and the local page get it. It ends with `{type: "ended"}` when the feed ends.
 */
async function feed(req: IncomingMessage, res: ServerResponse, topics: Map<string, FeedProvider>) {
  const args: Record<string, unknown> = Object.fromEntries(
    new URL(req.url ?? '/', 'http://socket').searchParams,
  );
  const provider = topics.get(String(args.topic ?? ''));
  if (!provider) return send(res, 404, { error: { message: 'No such feed.', code: 'NOT_FOUND' } });
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  let open = true;
  const write = (event: Record<string, unknown>) => {
    if (open) res.write(`${JSON.stringify(event)}\n`);
  };
  let stop: () => void = () => {};
  res.on('close', () => {
    open = false;
    stop();
  });
  try {
    stop = await provider.start(args, write, (message) => {
      write({ type: 'ended', message });
      open = false;
      res.end();
    });
    if (!open) stop();
  } catch (error) {
    write({ type: 'ended', message: errorMessage(error) });
    res.end();
  }
}
/** Channels open now (closed after the drain when the daemon stops). */
export const channels = new Set<Channel>();
/** JSON-over-HTTP router for the daemon's unix socket. */
export function jsonServer(
  routes: Map<string, Handler>,
  events: Events,
  onRequest: () => void,
  log: (line: string) => void,
  upgrades: Map<string, Upgrade> = new Map(),
  topics: Map<string, FeedProvider> = new Map(),
): Server {
  const server = createServer(async (req, res) => {
    if (draining.on) res.setHeader('connection', 'close');
    onRequest();
    const path = (req.url ?? '/').split('?')[0]!;
    if (req.method === 'GET' && path === '/events') return events.attach(res);
    if (req.method === 'GET' && path === '/feed') return feed(req, res, topics);
    const handler = routes.get(path);
    if (!handler)
      return send(res, 404, { error: { message: `Unknown route ${path}.`, code: 'NOT_FOUND' } });
    const counted = path !== '/health' && path !== '/shutdown';
    if (counted) inflight.count++;
    res.once('close', () => {
      if (counted) inflight.count--;
    });
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      send(res, 200, await handler(body));
    } catch (error) {
      const reply = routeFailure(path, error, log);
      send(res, reply.status, reply.value);
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const kind = String(req.headers.upgrade ?? '').toLowerCase();
    const take = upgrades.get(kind);
    // Stopping: the client tries again and reaches the successor.
    if (!take || draining.on) {
      socket.end(
        `HTTP/1.1 ${take ? '503 Service Unavailable' : '404 Not Found'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      return;
    }
    onRequest();
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: ${kind}\r\nConnection: Upgrade\r\n\r\n`,
    );
    const channel = lineChannel(socket, head, (bytes) =>
      log(`${kind}: dropped a line of ${bytes} bytes (over the limit)`),
    );
    channels.add(channel);
    channel.onClose(() => channels.delete(channel));
    take(channel);
  });
  return server;
}
