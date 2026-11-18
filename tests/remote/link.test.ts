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
