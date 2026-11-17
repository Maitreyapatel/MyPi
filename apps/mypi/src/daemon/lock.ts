// One daemon per memory, decided by a lock the operating system lets go of when the process
// ends, even after a crash: a SQLite file held in an exclusive transaction.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

export interface Lock {
  release(): void;
}
/** Take the lock in `file`, or null when another process holds it. */
export function holdLock(file: string): Lock | null {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=0');
    db.exec('BEGIN EXCLUSIVE');
  } catch {
    db.close();
    return null;
  }
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      try {
        db.exec('ROLLBACK');
      } finally {
        db.close();
      }
    },
  };
}
/** Wait up to `ms` for the lock (null when it stays taken). */
export async function waitForLock(file: string, ms: number, step = 100): Promise<Lock | null> {
  for (let waited = 0; ; waited += step) {
    const lock = holdLock(file);
    if (lock || waited >= ms) return lock;
    await sleep(step);
  }
}
