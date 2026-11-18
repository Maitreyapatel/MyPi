// The stand-in server's side of remote use: memories register with a proof of their key, hold a
// stream, and answer signed calls; tests act as the paired browser through the methods below.
// It checks proofs with the protocol's own code, like a real server.
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  registerProofText,
  streamProofText,
  verifyText,
  type LinkView,
  type RemoteResult,
  type SignedCall,
} from '@mypi/protocol';

interface Link {
  id: string;
  user: string;
  token: string;
  key: string;
  memory: string;
  version: string;
  ops: string[];
  mode: 'off' | 'view' | 'full';
}
interface Stream {
  link: string;
  token: string;
  nonce: string;
  session: string;
  clock: number;
  res: ServerResponse;
}
const id = () => randomBytes(12).toString('base64url');
const sse = (res: ServerResponse, event: string, data: unknown) =>
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
export interface Feed {
  events: Record<string, unknown>[];
  ended: string | null;
  /** The first event matching, within `ms`. */
  next(
    match: (event: Record<string, unknown>) => boolean,
    ms?: number,
  ): Promise<Record<string, unknown>>;
}

export class FakeLinks {
  links = new Map<string, Link>();
  streams = new Map<string, Stream>();
  private challenges = new Map<string, string>();
  private pending = new Map<string, { link: string; resolve: (r: RemoteResult) => void }>();
  private feeds = new Map<string, { link: string; feed: Feed; wake: () => void }>();
  private pairings = new Map<
    string,
    { link: string; user: string; answer?: (r: Record<string, unknown>) => void }
  >();
  private requests = new Map<
    string,
    {
      user: string;
      key: string;
      label: string;
      mac: string;
      paired?: { link: string; computerKey: string; mac: string };
    }
  >();

  /** /v1/links…, for the person with `token`. Returns false when the path is not one of these. */
  async handle(
    user: string,
    token: string,
    method: string,
    parts: string[],
    body: Record<string, unknown>,
    url: URL,
    res: ServerResponse,
  ): Promise<[number, unknown] | null> {
    const no = (status: number, message: string): [number, unknown] => [
      status,
      { error: { message } },
    ];
    if (parts[0] !== 'links') return null;
    if (method === 'POST' && parts[1] === 'challenge' && parts.length === 2) {
      const challenge = id();
      this.challenges.set(challenge, token);
      return [200, { challenge }];
    }
    const take = (challenge: unknown) => {
      const ok = typeof challenge === 'string' && this.challenges.get(challenge) === token;
      if (ok) this.challenges.delete(challenge as string);
      return ok;
    };
    if (method === 'POST' && parts.length === 1) {
      if (!take(body.challenge)) return no(400, 'Unknown challenge.');
      const key = String(body.key);
      if (!(await verifyText(key, registerProofText(String(body.challenge)), String(body.proof))))
        return no(403, 'The proof does not match that key.');
      const linkId = `l_${key.slice(-16).replace(/[^\w]/g, 'x')}`;
      const link: Link = {
        id: linkId,
        user,
        token,
        key,
        memory: String(body.memory ?? ''),
        version: String(body.version ?? ''),
        ops: (body.ops as string[]) ?? [],
        mode: (body.mode as Link['mode']) ?? 'off',
      };
      this.links.set(linkId, link);
      if (link.mode === 'off') this.end(linkId);
      return [200, { link: linkId }];
    }
    const link = this.links.get(parts[1] ?? '');
    if (!link || link.user !== user) return no(404, 'No such memory.');
    if (link.token !== token) return no(409, 'Register this memory again.');
    if (method === 'GET' && parts[2] === 'stream') {
      const q = url.searchParams;
      if (link.mode === 'off') return no(409, 'Remote use is off.');
      if (!take(q.get('challenge'))) return no(400, 'Unknown challenge.');
      const nonce = q.get('nonce') ?? '';
      const proof = q.get('proof') ?? '';
      if (
        !(await verifyText(
          link.key,
          streamProofText(String(q.get('challenge')), link.id, nonce),
          proof,
        ))
      )
        return no(403, 'The proof does not match this memory.');
      this.streams.get(link.id)?.res.end();
      const stream = {
        link: link.id,
        token,
        nonce,
        session: id(),
        clock: Number(q.get('clock')),
        res,
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sse(res, 'hello', { session: stream.session });
      this.streams.set(link.id, stream);
      res.on('close', () => {
        if (this.streams.get(link.id) === stream) this.streams.delete(link.id);
      });
      return [0, null];
    }
    const stream = this.streams.get(link.id);
    const current = stream && stream.session === body.session && stream.token === token;
    if (method === 'POST' && parts[2] === 'results') {
      if (!current) return no(409, 'Not the current stream.');
      const pending = this.pending.get(String(body.call));
      if (pending?.link === link.id) {
        this.pending.delete(String(body.call));
        pending.resolve(body.result as RemoteResult);
      }
      return [200, { ok: true }];
    }
    if (method === 'POST' && parts[2] === 'events') {
      if (!current) return no(409, 'Not the current stream.');
      for (const batch of (body.batches as { sub: string; events?: unknown[]; ended?: string }[]) ??
        []) {
        const found = this.feeds.get(batch.sub);
        if (!found || found.link !== link.id) continue;
        if (typeof batch.ended === 'string') found.feed.ended = batch.ended;
        for (const event of batch.events ?? [])
          found.feed.events.push(event as Record<string, unknown>);
        found.wake();
      }
      return [200, { ok: true }];
    }
    if (method === 'POST' && parts[2] === 'pairings') {
      if (!current) return no(409, 'Not the current stream.');
      this.pairings.set(String(body.lookup), { link: link.id, user });
      return [200, { ok: true }];
    }
    if (parts[2] === 'requests' && parts[3]) {
      const lookup = parts[3];
      if (method === 'GET') {
        const request = this.requests.get(lookup);
        if (!request || request.user !== user || request.paired)
          return no(404, 'No browser is waiting.');
        return [200, { key: request.key, label: request.label, mac: request.mac }];
      }
      if (!current) return no(409, 'Not the current stream.');
      const pairing = this.pairings.get(lookup);
      if (pairing?.link === link.id) {
        pairing.answer?.(body);
        if (!body.refused) this.pairings.delete(lookup);
        return [200, { ok: true }];
      }
      const request = this.requests.get(lookup);
      if (!request || request.user !== user) return no(404, 'No such pairing.');
      if (body.refused) this.requests.delete(lookup);
      else request.paired = { link: link.id, computerKey: link.key, mac: String(body.mac) };
      return [200, { ok: true }];
    }
    return no(404, 'Not found.');
  }
  private end(link: string) {
    const stream = this.streams.get(link);
    if (!stream) return;
    sse(stream.res, 'ended', { message: 'off' });
    stream.res.end();
    this.streams.delete(link);
  }

  // The browser's side, for tests.
  views(user: string): LinkView[] {
    return [...this.links.values()]
      .filter((l) => l.user === user)
      .map((l) => {
        const stream = this.streams.get(l.id);
        return {
          id: l.id,
          computer: 'a computer',
          memory: l.memory,
          online: !!stream,
          lastSeen: Date.now(),
          version: l.version,
          mode: l.mode,
          ops: l.ops,
          nonce: stream?.nonce ?? null,
          clock: stream ? stream.clock : null,
          key: l.key,
        };
      });
  }
  call(user: string, link: string, signed: SignedCall): Promise<RemoteResult> {
    const stream = this.streams.get(link);
    if (this.links.get(link)?.user !== user || !stream)
      return Promise.resolve({ ok: false, error: { message: 'offline', code: 'OFFLINE' } });
    const call = id();
    return new Promise((resolve) => {
      this.pending.set(call, { link, resolve });
      sse(stream.res, 'call', { call, ...signed });
    });
  }
  subscribe(user: string, link: string, signed: SignedCall): Feed {
    const stream = this.streams.get(link);
    if (this.links.get(link)?.user !== user || !stream) throw new Error('offline');
    const sub = id();
    const waiters: (() => void)[] = [];
    const feed: Feed = {
      events: [],
      ended: null,
      next: (match, ms = 10_000) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`no matching event in ${ms} ms`)), ms);
          const look = () => {
            const found = feed.events.find(match);
            if (found) {
              clearTimeout(timer);
              resolve(found);
            } else waiters.push(look);
          };
          look();
        }),
    };
    this.feeds.set(sub, { link, feed, wake: () => waiters.splice(0).forEach((w) => w()) });
    sse(stream.res, 'subscribe', { sub, ...signed });
    return feed;
  }
  request(user: string, lookup: string, key: string, label: string, mac: string) {
    this.requests.set(lookup, { user, key, label, mac });
  }
  poll(user: string, lookup: string) {
    const request = this.requests.get(lookup);
    if (!request || request.user !== user) return null;
    return request.paired ? { paired: request.paired } : { waiting: true };
  }
  answer(user: string, lookup: string, key: string, label: string, mac: string) {
    const pairing = this.pairings.get(lookup);
    const stream = pairing && this.streams.get(pairing.link);
    if (!pairing || pairing.user !== user || !stream)
      return Promise.reject(new Error('no pairing'));
    return new Promise<Record<string, unknown>>((resolve) => {
      pairing.answer = (reply) =>
        resolve(
          reply.refused
            ? { refused: true }
            : {
                link: pairing.link,
                computerKey: this.links.get(pairing.link)!.key,
                mac: reply.mac,
              },
        );
      sse(stream.res, 'pair', { lookup, key, label, mac });
    });
  }
}
