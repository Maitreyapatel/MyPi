// Get started across computers: this computer says which steps it saw done, and learns what the
// person did anywhere (the server's own ticks and every computer's), so each page shows the same.
import { isProgressStep, type ProgressReport, type ProgressResponse } from '@mypi/shared';
import { TeamError } from './api.js';
import type { TeamSync } from './sync.js';

/** How long an answer is reused, and how long a server without the route is left alone. */
const FRESH = 60_000;
const UNSUPPORTED = 10 * 60_000;

/**
 * `/team/progress` (in-process only): body `{ done, hidden }` from this computer. Answers the
 * person's progress, or null when not signed in, offline, or the server is older than 0.17.4.
 */
export function progressRoute(sync: TeamSync) {
  let cache: { at: number; key: string; server: string; value: ProgressResponse } | null = null;
  let missing: { at: number; server: string } | null = null;
  return async (body: Record<string, unknown>): Promise<ProgressResponse | null> => {
    const api = sync.api;
    if (!api) return null;
    const report: ProgressReport = {
      done: (Array.isArray(body.done) ? body.done : []).filter(isProgressStep),
      ...(body.hidden === true ? { hidden: true } : {}),
    };
    const key = JSON.stringify([[...report.done].sort(), report.hidden === true]);
    const now = Date.now();
    if (missing?.server === api.server && now - missing.at < UNSUPPORTED) return null;
    if (cache?.server === api.server && cache.key === key && now - cache.at < FRESH)
      return cache.value;
    try {
      // Something new to say: tell the server. Else just read it again.
      const value =
        cache?.server === api.server && cache.key === key
          ? await api.get<ProgressResponse>('progress')
          : await api.post<ProgressResponse>('progress', report);
      cache = { at: now, key, server: api.server, value };
      return value;
    } catch (error) {
      if (error instanceof TeamError && error.status === 404)
        missing = { at: now, server: api.server };
      return cache?.server === api.server ? cache.value : null;
    }
  };
}
