// The background service answers its first calls a moment before it has read who is signed in (0.35.1). Asked in that
// moment, `mypi cloud` said "Not signed in. Everything stays on this computer." to people who were.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { setMeta } from '@mypi/shared';
import { removeLink, type CloudStatus } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { join } from 'node:path';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let starts: (() => void)[];
let ann: Awaited<ReturnType<typeof teamPerson>>;
beforeEach(async () => {
  dir = await tempDir('mypi-cold-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const { token } = await server.person('Ann', 'ann@example.com');
  const repo = await gitRepo(join(dir.path, 'web'), { 'README.md': '# web\n' });
  starts = [];
  ann = await teamPerson(dir.path, server.base, 'ann', token, repo, {
    lead: (start) => void starts.push(start),
  });
});
afterEach(async () => {
  ann.sync.stop();
  ann.memory.close();
  await server.close();
  await dir.cleanup();
});
/** Whether it has answered by now, and what. */
const ask = (path: string) => {
  const call = { answered: false, value: undefined as unknown };
  const done = ann.route(path).then(
    (value) => Object.assign(call, { answered: true, value }),
    (error: Error) => Object.assign(call, { answered: true, value: error.message }),
  );
  return { call, done };
};

describe('a call that comes before the sign-in was read', () => {
  it('waits for it, and hears who is signed in', async () => {
    const calls = ['/cloud/status', '/team/status', '/threads/people', '/team/sync'].map(ask);
    await sleep(100);
    expect(calls.map(({ call }) => call.answered)).toEqual([false, false, false, false]);
    for (const start of starts.splice(0)) start();
    const [cloud, team, , synced] = await Promise.all(calls.map(({ done }) => done));
    expect((cloud!.value as CloudStatus).user).toMatchObject({ name: 'Ann' });
    expect(team!.value).toMatchObject({ user: { name: 'Ann' } });
    expect(synced!.value).toMatchObject({ state: 'ok', error: null });
  });

  it('knows what the server could do the last time, before it was asked again', async () => {
    for (const start of starts.splice(0)) start();
    await ann.sync.signInRead();
    await ann.sync.ready;
    // Started again. The server takes a while with its first answer, and a question is asked at once.
    ann.sync.stop();
    ann.sync.features = new Set();
    const slow = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
    await ann.sync.start();
    expect(ann.sync.features.has('threads')).toBe(true);
    slow.mockRestore();
    // Another server: nothing is known of it.
    setMeta(ann.memory.db, 'team.featuresOf', 'https://other.example.com');
    ann.sync.stop();
    ann.sync.features = new Set();
    const other = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
    await ann.sync.start();
    expect(ann.sync.features.size).toBe(0);
    other.mockRestore();
  });

  it('is not kept waiting where nobody needs to be known, or for longer than it is worth', async () => {
    expect(ann.routes.get('/evidence/pending')!({})).toMatchObject({ waiting: [] });
    const from = Date.now();
    await ann.sync.signInRead(50);
    expect(Date.now() - from).toBeLessThan(5000);
  });

  it('hears that nobody is signed in when that is so', async () => {
    await removeLink(join(ann.root, 'state'));
    const call = ask('/team/sync');
    for (const start of starts.splice(0)) start();
    expect((await call.done).value).toBe('This computer is not signed in.');
    expect(ann.sync.status()).toMatchObject({ state: 'off', error: null });
  });
});

it('signing out in the middle of a sync leaves nobody signed in, and no error of the sync', async () => {
  for (const start of starts.splice(0)) start();
  await ann.sync.signInRead();
  await ann.sync.ready;
  // The server is slow with the answer that this sync waits for.
  let answer = () => {};
  const api = ann.sync.api!;
  vi.spyOn(api, 'get').mockReturnValue(new Promise((resolve) => (answer = () => resolve({}))));
  const running = ann.sync.sync();
  running.catch(() => {});
  await removeLink(join(ann.root, 'state'));
  await ann.route('/team/reload');
  answer();
  await expect(running).rejects.toThrow('You signed in or out while this ran. Try again.');
  expect(ann.sync.status()).toMatchObject({ state: 'off', error: null });
});
