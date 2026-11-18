// Live feeds for paired browsers: the memory's events (what the local page's event stream gets),
// with what was missed replayed from `since`, masked, and sent in batches every half second.
import { REMOTE_LIMITS, redact, type DaemonEvent } from '@mypi/shared';
import { maskEvent } from './mask.js';

export interface FeedHost {
  on: (listener: (event: DaemonEvent) => void) => () => void;
  run: (path: string, body: Record<string, unknown>) => Promise<{ status: number; value: unknown }>;
  log: (line: string) => void;
}
interface Feed {
  queue: Record<string, unknown>[];
  bytes: number;
  off: () => void;
  /** Ask's reply streams in pieces; a line is masked only once it is whole. */
  partial: Map<string, { turn: unknown; text: string }>;
}
/** A feed whose browser has fallen this far behind ends; the page subscribes again. */
const BEHIND = 1024 * 1024;
const EVERY = 500;
export class Feeds {
  private feeds = new Map<string, Feed>();
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(
    private host: FeedHost,
    /** Sends batches to the server; a batch can say a feed ended. */
    private send: (batches: { sub: string; events?: unknown[]; ended?: string }[]) => Promise<void>,
  ) {}
  get size() {
    return this.feeds.size;
  }
  async start(sub: string, args: Record<string, unknown>) {
    if (args.topic !== undefined && args.topic !== 'events')
      return this.end(sub, 'This computer has no such feed.');
    const feed: Feed = { queue: [], bytes: 0, off: () => {}, partial: new Map() };
    this.feeds.set(sub, feed);
    const since = Number(args.since);
    let last = Number.isFinite(since) ? since : -1;
    const pending: DaemonEvent[] = [];
    let replaying = Number.isFinite(since);
    feed.off = this.host.on((event) => {
      if (replaying) return void pending.push(event);
      this.take(sub, feed, event, (seq) => {
        if (seq <= last) return false;
        last = seq;
        return true;
      });
    });
    if (replaying) {
      // What the page missed, the same way the local page's stream replays it.
      const reply = await this.host.run('/research/events', { since, limit: 1001 });
      const events =
        reply.status === 200
          ? (
              reply.value as {
                events: {
                  seq: number;
                  task: string | null;
                  type: string;
                  at: number;
                  data: object;
                }[];
              }
            ).events
          : [];
      if (events.length > 1000) this.push(sub, feed, { type: 'reset' });
      else
        for (const e of events) {
          this.push(sub, feed, { ...e.data, type: e.type, task: e.task, at: e.at, seq: e.seq });
          last = Math.max(last, e.seq);
        }
      replaying = false;
      for (const event of pending.splice(0))
        this.take(sub, feed, event, (seq) => {
          if (seq <= last) return false;
          last = seq;
          return true;
        });
    }
    this.timer ??= setInterval(() => void this.flush(), EVERY);
    this.timer.unref?.();
  }
  stop(sub: string) {
    const feed = this.feeds.get(sub);
    if (!feed) return;
    feed.off();
    this.feeds.delete(sub);
    if (!this.feeds.size && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
  /** End every feed (the link went down; pages subscribe again to the next daemon). */
  stopAll() {
    for (const sub of [...this.feeds.keys()]) this.stop(sub);
  }
  private end(sub: string, message: string) {
    this.stop(sub);
    void this.send([{ sub, ended: message }]).catch(() => {});
  }
  private take(sub: string, feed: Feed, event: DaemonEvent, fresh: (seq: number) => boolean) {
    if (typeof event.seq === 'number' && !fresh(event.seq)) return;
    if (event.type === 'chat.delta' && typeof event.text === 'string') {
      // Hold back the end of a line: a secret split over two pieces is masked once it is whole.
      const chat = String(event.chat);
      const held = feed.partial.get(chat);
      const text = (held?.text ?? '') + event.text;
      const cut = text.lastIndexOf('\n') + 1;
      feed.partial.set(chat, { turn: event.turn, text: text.slice(cut) });
      if (cut) this.push(sub, feed, { ...event, text: redact(text.slice(0, cut)) });
      return;
    }
    if (event.type.startsWith('chat.') && event.chat !== undefined) {
      const held = feed.partial.get(String(event.chat));
      if (held?.text) {
        feed.partial.delete(String(event.chat));
        this.push(sub, feed, {
          type: 'chat.delta',
          chat: event.chat,
          turn: held.turn,
          at: event.at,
          text: redact(held.text),
        });
      }
    }
    this.push(sub, feed, maskEvent(event));
  }
  private push(sub: string, feed: Feed, event: Record<string, unknown>) {
    const size = JSON.stringify(event).length;
    if (size > REMOTE_LIMITS.batch) return; // one event too large to send: the page refreshes
    feed.queue.push(event);
    feed.bytes += size;
    if (feed.bytes > BEHIND) this.end(sub, 'The page fell behind. It reconnects by itself.');
  }
  private flushing = false;
  private async flush() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      // Batches up to the size the server takes, a feed at a time.
      const batches: { sub: string; events: unknown[] }[] = [];
      let size = 0;
      for (const [sub, feed] of this.feeds) {
        if (!feed.queue.length) continue;
        const events: unknown[] = [];
        while (feed.queue.length) {
          const next = feed.queue[0]!;
          const bytes = JSON.stringify(next).length;
          if (size + bytes > REMOTE_LIMITS.batch - 1024 && (events.length || batches.length)) break;
          events.push(feed.queue.shift());
          feed.bytes -= bytes;
          size += bytes;
        }
        if (events.length) batches.push({ sub, events });
        if (size > REMOTE_LIMITS.batch - 1024) break;
      }
      if (batches.length) await this.send(batches);
    } catch (error) {
      this.host.log(`remote feed: ${String(error)}`);
    } finally {
      this.flushing = false;
    }
  }
}
