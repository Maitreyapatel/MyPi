import { afterEach, describe, expect, it } from 'vitest';
import { Feeds, type FeedProvider } from '@mypi/remote';
import { REMOTE_LIMITS, type DaemonEvent } from '@mypi/shared';

// Live feeds to paired browsers (0.18 groundwork): sizes in bytes as the server counts them, never
// a silent gap (a marker for an event too large, a number on every event), a failed send tried
// again, and topics the daemon adds.
/** A link with a password in it, put together at run time (the source holds none). */
const DB_URL = ['postgres', '://ann', ':hunter22', '@db/app'].join('');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let open: Feeds[] = [];
afterEach(() => {
  for (const feeds of open) feeds.stopAll();
  open = [];
});
function setup(
  options: {
    send?: (batches: { sub: string; events?: unknown[]; ended?: string }[]) => Promise<void>;
    topics?: Map<string, FeedProvider>;
  } = {},
) {
  const listeners: ((e: DaemonEvent) => void)[] = [];
  const posts: { sub: string; events?: Record<string, unknown>[]; ended?: string }[][] = [];
  const feeds = new Feeds(
    {
      on: (l) => (listeners.push(l), () => listeners.splice(listeners.indexOf(l), 1)),
      run: () => Promise.resolve({ status: 200, value: { events: [] } }),
      log: () => {},
      ...(options.topics ? { topics: options.topics } : {}),
    },
    async (batches) => {
      if (options.send) await options.send(batches);
      posts.push(batches as never);
    },
  );
  open.push(feeds);
  const emit = (e: Record<string, unknown>) =>
    listeners.forEach((l) => l({ at: Date.now(), ...e } as DaemonEvent));
  const events = () => posts.flat().flatMap((b) => b.events ?? []);
  return { feeds, emit, posts, events };
}

describe('feeds', () => {
  it('numbers every event, and sends one too large as a marker instead', async () => {
    const { feeds, emit, events } = setup();
    await feeds.start('s1', { topic: 'events' });
    emit({ type: 'memory.changed', note: 1 });
    emit({ type: 'memory.changed', note: 'x'.repeat(REMOTE_LIMITS.feedEvent + 10) });
    emit({ type: 'memory.changed', note: 3 });
    await wait(700);
    expect(events().map((e) => [e.n, e.type])).toEqual([
      [1, 'memory.changed'],
      [2, 'trimmed'],
      [3, 'memory.changed'],
    ]);
    expect(events()[1]).toMatchObject({ what: 'memory.changed' });
  });

  it('leaves out what is only for the page on this computer, with no gap that would tell of it', async () => {
    const { feeds, emit, posts, events } = setup();
    await feeds.start('s1', { topic: 'events' });
    // A second look found something (0.35): the server passes this feed on, and may not know.
    emit({ type: 'team.thread', thread: 'th_1', here: true });
    await wait(700);
    expect(posts).toEqual([]);
    emit({ type: 'team.thread', thread: 'th_1' });
    await wait(700);
    expect(events()).toEqual([
      { type: 'team.thread', thread: 'th_1', at: expect.any(Number) as number, n: 1 },
    ]);
  });

  it('counts bytes, so a batch of wide letters stays under what the server takes', async () => {
    const { feeds, emit, posts } = setup();
    await feeds.start('s1', { topic: 'events' });
    // About 100 KB of characters each, three bytes per character: three events need two sends.
    for (let i = 0; i < 3; i++) emit({ type: 'memory.changed', note: '語'.repeat(30_000) });
    await wait(1700);
    for (const post of posts)
      expect(Buffer.byteLength(JSON.stringify({ session: 'x', batches: post }))).toBeLessThan(
        REMOTE_LIMITS.batch + 16 * 1024,
      );
    expect(posts.flat().flatMap((b) => b.events ?? [])).toHaveLength(3);
    expect(posts.length).toBeGreaterThan(1);
  });

  it('keeps events when a send fails, and ends the feed after three failures in a row', async () => {
    let fail = 1;
    const { feeds, emit, events } = setup({
      send: async (batches) => {
        if (batches.some((b) => b.events) && fail-- > 0) throw new Error('the server is busy');
      },
    });
    await feeds.start('s1', { topic: 'events' });
    emit({ type: 'memory.changed', note: 1 });
    await wait(1300);
    // The first send failed; the second carried the same event.
    expect(events().map((e) => e.n)).toEqual([1]);
    fail = 3;
    emit({ type: 'memory.changed', note: 2 });
    await wait(2000);
    expect(feeds.size).toBe(0);
  });

  it('runs a topic the daemon offers, masked strongly, and ends an unknown one', async () => {
    const stopped: string[] = [];
    const topics = new Map<string, FeedProvider>([
      [
        'session',
        {
          start(args, emit) {
            emit({
              type: 's.live',
              text: `DATABASE_URL=${DB_URL} ${String(args.session)}`,
            });
            return () => stopped.push(String(args.session));
          },
        },
      ],
    ]);
    const { feeds, events, posts } = setup({ topics });
    expect(feeds.topics()).toEqual(['events', 'session']);
    await feeds.start('s1', { topic: 'session', session: 'abc' });
    await feeds.start('s2', { topic: 'nope' });
    await wait(700);
    const text = JSON.stringify(events());
    expect(text).toContain('abc');
    expect(text).not.toContain('hunter22');
    expect(posts.flat().find((b) => b.sub === 's2')?.ended).toBe('This computer has no such feed.');
    feeds.stop('s1');
    expect(stopped).toEqual(['abc']);
  });
});
