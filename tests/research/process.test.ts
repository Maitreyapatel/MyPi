import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { processStartTime, run, trackProcessGroups } from '@mypi/research';
import { tempDir } from '../helpers/tmp.js';

// macOS has no /proc. Pointing the reader at a folder that does not exist forces the `ps` path here.
const withoutProc = (pid: number) => processStartTime(pid, '/no-such-proc');
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
let dir: Awaited<ReturnType<typeof tempDir>>;
const leftovers: number[] = [];
/** A process in its own group, as a crashed coordinator would leave behind. */
const sleeper = () => {
  const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  child.unref();
  leftovers.push(child.pid!);
  return child.pid!;
};
beforeAll(async () => {
  dir = await tempDir('mypi-process-');
});
afterAll(async () => {
  for (const pid of leftovers)
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  await dir.cleanup();
});

test.skipIf(!existsSync('/proc/self/stat'))('with /proc, the start time is read from it', () => {
  const stat = readFileSync(`/proc/${process.pid}/stat`, 'utf8');
  const expected = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  expect(processStartTime(process.pid)).toBe(expected);
  expect(processStartTime(process.pid)).toMatch(/^\d+$/);
});

test('without /proc, the start time comes from ps as one stable word', () => {
  const started = withoutProc(process.pid);
  // For example ps:Mon_Nov_16_10:23:45_2026.
  expect(started).toMatch(/^ps:[A-Z][a-z]{2}_[A-Z][a-z]{2}_\d{1,2}_\d\d:\d\d:\d\d_\d{4}$/);
  expect(withoutProc(process.pid)).toBe(started);
  // A process that has ended has no start time, by either route.
  const gone = spawnSync('true').pid;
  expect(withoutProc(gone)).toBe('');
  expect(processStartTime(gone)).toBe('');
});

test('without /proc, leftover process groups are still recognised and killed', async () => {
  const file = join(dir.path, 'pgids');
  const ours = sleeper();
  const recycled = sleeper();
  // `recycled` stands for a pid that now belongs to someone else: its recorded start time differs.
  writeFileSync(file, `${ours} ${withoutProc(ours)}\n${recycled} ps:Thu_Jan_1_00:00:00_1970`);
  trackProcessGroups(file, withoutProc);
  for (let i = 0; i < 50 && alive(ours); i++) await sleep(20);
  expect(alive(ours)).toBe(false);
  expect(alive(recycled)).toBe(true);
  // New commands are recorded the same way while they run, and removed when they end.
  const running = run('sh', ['-c', 'sleep 0.3']);
  await sleep(100);
  expect(readFileSync(file, 'utf8')).toMatch(/^\d+ ps:\S+$/);
  expect((await running).code).toBe(0);
  expect(readFileSync(file, 'utf8')).toBe('');
});
