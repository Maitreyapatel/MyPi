import { vi } from 'vitest';

/**
 * The next moment. Two things that a test does one after the other can have the same millisecond, and then nobody
 * knows which came first. Call this in between where the order matters. (A clock that moves in steps finds such
 * places.)
 */
export async function later() {
  // A test that sets the time itself decides this too.
  if (vi.isFakeTimers() || vi.isMockFunction(Date.now)) return;
  const now = Date.now();
  while (Date.now() <= now) await new Promise((next) => setImmediate(next));
}
