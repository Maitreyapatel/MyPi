// Live feeds for paired browsers, sent in batches every half second. Topic `events` is the memory's
// events (what the local page's event stream gets), with what was missed replayed from `since`;
// other topics come from the daemon (`FeedProvider`, such as `session`). Every event is masked and
// numbered (`n`, from 1 in each feed), so a page can tell when it missed some and subscribe again.
// Sizes are UTF-8 bytes, as the server counts them; nothing is dropped without the page knowing.
import { REMOTE_LIMITS, redact, type DaemonEvent } from '@mypi/shared';
import { maskEvent, maskLive } from './mask.js';

export interface FeedHost {
  on: (listener: (event: DaemonEvent) => void) => () => void;
  run: (path: string, body: Record<string, unknown>) => Promise<{ status: number; value: unknown }>;
  log: (line: string) => void;
  /** Topics the daemon offers besides `events` (0.18: `session`). */
  topics?: Map<string, FeedProvider>;
}
/** Put one event in the feed (it is masked and numbered there). */
export type FeedEmit = (event: Record<string, unknown>) => void;
/** A topic: start it for one subscriber; the function it returns stops it. */
export interface FeedProvider {
  start(
    args: Record<string, unknown>,
    emit: FeedEmit,
    end: (message: string) => void,
  ): (() => void) | Promise<() => void>;
}
interface Queued {
  event: Record<string, unknown>;
  bytes: number;
}
interface Feed {
  queue: Queued[];
  bytes: number;
  /** The number of the last event put in this feed. */
  n: number;
  off: () => void;
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
/** A feed whose browser has fallen this far behind ends; the page subscribes again. */
const BEHIND = 1024 * 1024;
/** What one POST of batches may hold: under the server's limit with room for the wrapper. */
const BUDGET = REMOTE_LIMITS.batch - 16 * 1024;
const EVERY = 500;
/** Sends in a row that may fail before the feeds in them end (their pages subscribe again). */
const TRIES = 3;
export class Feeds {
  private feeds = new Map<string, Feed>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private failures = 0;
  constructor(
    private host: FeedHost,
    /** Sends batches to the server; a batch can say a feed ended. */
    private send: (batches: { sub: string; events?: unknown[]; ended?: string }[]) => Promise<void>,
  ) {}
  get size() {
    return this.feeds.size;
  }
  /** The topics this computer offers. */
  topics() {
    return ['events', ...(this.host.topics?.keys() ?? [])];
  }
  async start(sub: string, args: Record<string, unknown>) {
    const topic = args.topic === undefined ? 'events' : String(args.topic);
    const provider = topic === 'events' ? this.events() : this.host.topics?.get(topic);
    if (!provider) return this.end(sub, 'This computer has no such feed.');
    const feed: Feed = { queue: [], bytes: 0, n: 0, off: () => {} };
    this.feeds.set(sub, feed);
    try {
      const off = await provider.start(
        args,
        // Topic `events` masks as 0.17 did; a session's text gets the stronger mask.
        (event) => this.push(sub, feed, topic === 'events' ? event : maskLive(event)),
        (message) => this.end(sub, message),
      );
      // Stopped while it started: stop the provider at once.
      if (this.feeds.get(sub) !== feed) off();
      else feed.off = off;
    } catch (error) {
      return this.end(sub, (error as Error).message || 'This feed could not start.');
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
  /** Topic `events`: the memory's events, with the research events missed since `since`. */
  private events(): FeedProvider {
    return {
      start: async (args, emit) => {
        // Ask's reply streams in pieces; a line is masked only once it is whole.
        const partial = new Map<string, { turn: unknown; text: string }>();
        const since = Number(args.since);
        let last = Number.isFinite(since) ? since : -1;
        const fresh = (seq: number) => {
          if (seq <= last) return false;
          last = seq;
          return true;
        };
        const pending: DaemonEvent[] = [];
        let replaying = Number.isFinite(since);
        const off = this.host.on((event) => {
          if (replaying) return void pending.push(event);
          this.take(emit, partial, event, fresh);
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
          if (events.length > 1000) emit({ type: 'reset' });
          else
            for (const e of events) {
              emit(maskEvent({ ...e.data, type: e.type, task: e.task, at: e.at, seq: e.seq }));
              last = Math.max(last, e.seq);
            }
          replaying = false;
          for (const event of pending.splice(0)) this.take(emit, partial, event, fresh);
        }
        return off;
      },
    };
  }
  private take(
    emit: FeedEmit,
    partial: Map<string, { turn: unknown; text: string }>,
    event: DaemonEvent,
    fresh: (seq: number) => boolean,
  ) {
    if (typeof event.seq === 'number' && !fresh(event.seq)) return;
    if (event.type === 'chat.delta' && typeof event.text === 'string') {
      // Hold back the end of a line: a secret split over two pieces is masked once it is whole.
      const chat = String(event.chat);
      const held = partial.get(chat);
      const text = (held?.text ?? '') + event.text;
      const cut = text.lastIndexOf('\n') + 1;
      partial.set(chat, { turn: event.turn, text: text.slice(cut) });
      if (cut) emit({ ...event, text: redact(text.slice(0, cut)) });
      return;
    }
    if (event.type.startsWith('chat.') && event.chat !== undefined) {
      const held = partial.get(String(event.chat));
      if (held?.text) {
        partial.delete(String(event.chat));
        emit({
          type: 'chat.delta',
          chat: event.chat,
          turn: held.turn,
          at: event.at,
          text: redact(held.text),
        });
      }
    }
    emit(maskEvent(event));
  }
  private push(sub: string, feed: Feed, event: Record<string, unknown>) {
    if (this.feeds.get(sub) !== feed) return;
    let numbered: Record<string, unknown> = { ...event, n: feed.n + 1 };
    let size = bytes(numbered);
    // Too large to send: the page gets a marker in its place, never a silent gap.
    if (size > REMOTE_LIMITS.feedEvent) {
      numbered = { type: 'trimmed', what: String(event.type ?? ''), n: feed.n + 1 };
      size = bytes(numbered);
    }
    feed.n += 1;
    feed.queue.push({ event: numbered, bytes: size });
    feed.bytes += size;
    if (feed.bytes > BEHIND) this.end(sub, 'The page fell behind. It reconnects by itself.');
  }
  private flushing = false;
  private async flush() {
    if (this.flushing) return;
    this.flushing = true;
    // Batches up to the size the server takes, a feed at a time. Events leave their queue only
    // once the server took them, so a failed send is tried again.
    const taken: { sub: string; feed: Feed; count: number; bytes: number }[] = [];
    try {
      const batches: { sub: string; events: unknown[] }[] = [];
      let size = 0;
      for (const [sub, feed] of this.feeds) {
        if (!feed.queue.length) continue;
        const events: unknown[] = [];
        let used = 0;
        for (const item of feed.queue) {
          if (size + item.bytes > BUDGET && (events.length || batches.length)) break;
          events.push(item.event);
          used += item.bytes;
          size += item.bytes;
        }
        if (events.length) {
          batches.push({ sub, events });
          taken.push({ sub, feed, count: events.length, bytes: used });
        }
        if (size >= BUDGET) break;
      }
      if (!batches.length) return;
      await this.send(batches);
      this.failures = 0;
      for (const { feed, count, bytes: used } of taken) {
        feed.queue.splice(0, count);
        feed.bytes -= used;
      }
    } catch (error) {
      this.failures += 1;
      this.host.log(`remote feed: ${String(error)}`);
      if (this.failures >= TRIES) {
        this.failures = 0;
        for (const { sub } of taken)
          this.end(sub, 'The connection to the server had trouble. The page reconnects by itself.');
      }
    } finally {
      this.flushing = false;
    }
  }
}
