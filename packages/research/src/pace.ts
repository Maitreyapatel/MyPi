import type { DatabaseSync } from 'node:sqlite';
import { ACTIVE_STATES } from '@mypi/shared';
import type { ProviderLimit } from './agent.js';
import { immediate } from './board.js';

/**
 * How many agents may call the model at once, shared by every run in this context (they all use
 * the same login). Additive increase after quiet periods, halve on a hard limit, cool down until
 * the provider's reset time. Claude Code and Codex use the person's own subscriptions, each with
 * its own limits, so each has a pace of its own (0.23); Pi's models share the first.
 */
export interface Pace {
  limit: number;
  cooldownUntil: number;
  strikes: number;
  lastLimitAt: number;
  lastRaiseAt: number;
}
const KEY = 'research.rate';
/** The pace a model's runs share: Pi's providers one, each other agent its own. */
export const paceKey = (provider: string) =>
  provider === 'claude-code' || provider === 'codex' ? `${KEY}.${provider}` : KEY;
const START = 3;
const RAISE_AFTER = 20 * 60_000;
const FORGIVE_AFTER = 30 * 60_000;
function read(db: DatabaseSync, now: number, key = KEY): Pace {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  const value = row ? (JSON.parse(row.value) as Partial<Pace>) : {};
  return {
    limit: value.limit ?? START,
    cooldownUntil: value.cooldownUntil ?? 0,
    strikes: value.strikes ?? 0,
    lastLimitAt: value.lastLimitAt ?? 0,
    lastRaiseAt: value.lastRaiseAt ?? now,
  };
}
function write(db: DatabaseSync, pace: Pace, key = KEY) {
  db.prepare(
    'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(pace));
}
export const readPace = (db: DatabaseSync, now = Date.now(), key = KEY) => read(db, now, key);
/** A provider refused: halve the limit and wait until it resets. */
export function hardLimit(
  db: DatabaseSync,
  limit: ProviderLimit,
  now = Date.now(),
  key = KEY,
): Pace {
  return immediate(db, () => {
    const pace = read(db, now, key);
    pace.strikes++;
    pace.limit = Math.max(1, Math.ceil(pace.limit / 2));
    const backoff = Math.min(15, 2 ** (pace.strikes - 1)) * 60_000;
    pace.cooldownUntil = Math.max(
      pace.cooldownUntil,
      limit.resetAt ? limit.resetAt + 60_000 : now + backoff,
    );
    pace.lastLimitAt = now;
    write(db, pace, key);
    return pace;
  });
}
/** Pi had to retry a rate limit (or an agent warned it is near one): one agent fewer, no pause. */
export function softLimit(db: DatabaseSync, now = Date.now(), key = KEY): Pace {
  return immediate(db, () => {
    const pace = read(db, now, key);
    pace.limit = Math.max(1, pace.limit - 1);
    pace.lastLimitAt = now;
    write(db, pace, key);
    return pace;
  });
}
/** Every slot the run may use is busy: the target is reached or the provider limit is used up. */
export const paceFull = (busy: number, target: number, free: number) =>
  target > 0 && (busy >= target || free <= 0);
/** After a quiet period with every slot busy, allow one more agent (up to cap). */
export function maybeRaise(
  db: DatabaseSync,
  cap: number,
  allBusy: boolean,
  now = Date.now(),
  key = KEY,
) {
  return immediate(db, () => {
    const pace = read(db, now, key);
    let changed = false;
    if (pace.strikes && now - pace.lastLimitAt > FORGIVE_AFTER) {
      pace.strikes = 0;
      changed = true;
    }
    if (
      allBusy &&
      pace.limit < cap &&
      now - pace.lastLimitAt > RAISE_AFTER &&
      now - pace.lastRaiseAt > RAISE_AFTER
    ) {
      pace.limit++;
      pace.lastRaiseAt = now;
      changed = true;
    }
    if (changed) write(db, pace, key);
    return pace;
  });
}
/** Agents busy across all active runs in this context. */
export function busyAgents(db: DatabaseSync): number {
  const placeholders = ACTIVE_STATES.map(() => '?').join(',');
  const row = db
    .prepare(`SELECT coalesce(sum(lanes_busy), 0) AS n FROM tasks WHERE state IN (${placeholders})`)
    .get(...ACTIVE_STATES) as { n: number };
  return Number(row.n);
}
/** How many more agents may start right now (0 while cooling down). */
export function allowance(db: DatabaseSync, now = Date.now(), key = KEY): number {
  const pace = read(db, now, key);
  if (pace.cooldownUntil > now) return 0;
  return Math.max(0, pace.limit - busyAgents(db));
}
