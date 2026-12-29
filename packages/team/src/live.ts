import type { TeamSync } from './sync.js';

/**
 * The live channel: the server tells a signed-in computer at once when something changed.
 *
 * The server sends a ping every 25 seconds, so a silent minute means nothing is getting through
 * (some proxies hold the stream back). Then sync on a timer instead: connect again, and sync,
 * about once a minute. A server that cannot be reached is tried again more and more slowly.
 */
export async function liveChannel(sync: TeamSync, signal: AbortSignal) {
  const quietMs = sync.options.quietMs ?? 60_000;
  let wait = 1000;
  while (!signal.aborted && sync.api) {
    const attempt = new AbortController();
    let stuck = false;
    const giveUp = () => {
      stuck = true;
      attempt.abort();
    };
    const stop = () => attempt.abort();
    signal.addEventListener('abort', stop, { once: true });
    let quiet = setTimeout(giveUp, quietMs);
    try {
      await sync.api.events(
        (event, data) => {
          wait = 1000;
          if (event === 'nudge') void sync.pullSoon();
          if (event === 'member') void sync.sync().catch(() => {});
          if (event === 'live') sync.options.emit('team.live', data);
          // 0.33: a card of yours was posted, or marked partial after a push.
          if (event === 'evidence') sync.onEvidence?.(data);
          // 0.35: a thread with a teammate changed. The event says which, and nothing of it.
          if (event === 'thread') sync.onThread?.(data);
          // 0.36: a goal on a team's board changed, or the names of files that teammates' agents change.
          if (event === 'goal') sync.onGoal?.(data);
          if (event === 'files') sync.onFiles?.(data);
        },
        attempt.signal,
        () => {
          sync.heardAt = Date.now();
          clearTimeout(quiet);
          quiet = setTimeout(giveUp, quietMs);
        },
      );
    } catch {
      if (signal.aborted) return;
    } finally {
      sync.heardAt = 0;
      clearTimeout(quiet);
      signal.removeEventListener('abort', stop);
    }
    // A stuck channel is not a server that is down: no need to back off.
    if (stuck) wait = 1000;
    await new Promise((r) => setTimeout(r, wait).unref?.());
    wait = Math.min(60_000, wait * 2);
    if (!signal.aborted) {
      // The server may have been upgraded while the channel was down: read what it offers again.
      sync.forgetInfo();
      await sync.sync().catch(() => {});
      for (const again of sync.reconnected) again();
    }
  }
}
