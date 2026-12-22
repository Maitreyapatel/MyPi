import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TeamSync } from '@mypi/team';
import { writeLink } from '@mypi/team';
import { RemoteLink, type RemoteHost } from '@mypi/remote';

// Right after the background service starts, sync may not have read the sign-in yet. Remote use
// reads it from the memory's team link itself, and its status must say the same thing.
function host(state: string): RemoteHost {
  return {
    state,
    routes: new Map(),
    memoryName: 'Personal',
    version: '0.0.0-test',
    run: async () => ({ status: 200, value: null }),
    forBrowser: (_path, value) => value,
    on: () => () => {},
    emit: () => {},
    log: () => {},
    addAlive: () => {},
    addBusy: () => {},
    lead: () => {},
    onStop: () => {},
    // Sync has not loaded its link yet.
    sync: { link: null, api: null } as unknown as TeamSync,
    knownRoots: () => [],
  };
}

describe('remote use before sync has started', () => {
  it('reports the sign-in it read from the team link', async () => {
    const state = mkdtempSync(join(tmpdir(), 'mypi-remote-link-'));
    await writeLink(state, {
      server: 'https://cloud.example.com',
      team: 'MyPi Cloud',
      user: { id: 'u_ann', name: 'Ann', email: 'ann@example.com' },
      joined: Date.now(),
    });
    const link = new RemoteLink(host(state));
    expect(await link.load()).not.toBeNull();
    expect(link.status()).toMatchObject({ server: 'https://cloud.example.com', mode: 'off' });
    expect(link.mode).toBe('off');
  });

  it('says not signed in when there is no team link', async () => {
    const state = mkdtempSync(join(tmpdir(), 'mypi-remote-link-'));
    const link = new RemoteLink(host(state));
    expect(await link.load()).toBeNull();
    expect(link.status().server).toBeNull();
  });
});

// 0.35: Today and threads leave out what the server may not know when a paired browser asks. The link
// says so, and never the page: a page that says it is somebody else, or nobody, is still a browser.
it('marks each call for Today, a thread or a session as one of a paired browser', async () => {
  const ran: [string, Record<string, unknown>][] = [];
  const link = new RemoteLink({
    ...host(mkdtempSync(join(tmpdir(), 'mypi-remote-link-'))),
    run: async (path, body) => (ran.push([path, body]), { status: 200, value: null }),
  });
  const browser = { id: 'b_1', label: 'Chrome on Android', key: '', added: 0, used: 0 };
  const inside = link as unknown as {
    trust: object;
    execute(envelope: object, browser: object): Promise<{ ok: boolean }>;
  };
  inside.trust = { mode: 'full', browsers: [browser] };
  const call = (op: string, args: Record<string, unknown> = {}) =>
    inside.execute({ op, args, id: op, at: Date.now() }, browser);
  const _remote = { browser: 'Chrome on Android', id: 'b_1' };
  for (const op of ['today', 'threads/list', 'threads/get', 'threads/send', 'threads/drop'])
    expect(await call(op, { id: 'th_1', _remote: null }), op).toMatchObject({ ok: true });
  expect(ran.every(([, body]) => JSON.stringify(body._remote) === JSON.stringify(_remote))).toBe(
    true,
  );
  expect(ran).toHaveLength(5);
  // Any other call goes as it came.
  await call('memory/list', { all: true });
  expect(ran.at(-1)).toEqual(['/memory/list', { all: true }]);
});
