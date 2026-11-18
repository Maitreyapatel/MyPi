// `v5/remote.log`: what paired browsers asked for here, and when. Time, browser and operation
// only, never what was read or written. One line of JSON each; rotated at 1 MB.
import { appendFileSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Activity {
  at: number;
  browser: string;
  op: string;
  ok: boolean;
  /** Which session or run it was about (an id, never its content). */
  ref?: string;
}
const MAX = 1024 * 1024;
export const logPath = (state: string) => join(state, 'remote.log');
export function logActivity(state: string, entry: Activity) {
  const file = logPath(state);
  try {
    if (statSync(file).size > MAX) renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
  appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}
/** The most recent entries, newest last. */
export function recentActivity(state: string, count = 10): Activity[] {
  try {
    return readFileSync(logPath(state), 'utf8')
      .trim()
      .split('\n')
      .slice(-count)
      .map((line) => JSON.parse(line) as Activity);
  } catch {
    return [];
  }
}
