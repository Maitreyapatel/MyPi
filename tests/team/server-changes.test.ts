import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Memory, upsertProject } from '@mypi/memory';
import { localProjectId } from '@mypi/shared';
import { saveToken, TeamApi, TeamSync, UPDATE_REQUIRED_TEXT, writeLink } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import type { FakeTeamServer } from '../helpers/fake-team-server.js';
import { tempDir } from '../helpers/tmp.js';

// What a client does when its server changes under it: a server that needs a newer MyPi, and a
// server restored from a copy (it lost changes the client already had acknowledged).
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let fake: FakeTeamServer;
const remote = 'github.com/acme/api';
const project = localProjectId(remote);
process.env.MYPI_TEAM_KEYRING = 'off';
async function client(name: string, token: string) {
  const root = join(dir.path, name);
  mkdirSync(join(root, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(root, 'vault'), sessions: join(root, 'sessions') });
  upsertProject(memory.db, { id: project, name: 'api', root, remote });
  const me = await new TeamApi(server.base, token).get<{
    user: { id: string; name: string; email: string };
  }>('me');
  await writeLink(join(root, 'state'), {
    server: server.base,
    team: 'Acme',
    user: me.user,
    joined: 0,
  });
  await saveToken(join(root, 'config'), server.base, token);
  const logs: string[] = [];
  const sync = new TeamSync({
    memory,
    state: join(root, 'state'),
    config: join(root, 'config'),
    publishMinutes: () => 0,
    log: (line) => logs.push(line),
    emit: () => {},
  });
  await sync.start();
  await sync.ready;
  return { memory, sync, logs };
}
let alice: Awaited<ReturnType<typeof client>>;
let bob: Awaited<ReturnType<typeof client>>;
beforeEach(async () => {
  dir = await tempDir();
  server = await standInBackend();
  fake = server.fake;
  fake.epoch = 'first';
  const a = await server.person('Alice', 'a@example.com');
  const created = await new TeamApi(server.base, a.token).post<{ id: string }>('projects', {
    name: 'api',
    remote,
  });
  const b = await server.person('Bob', 'b@example.com', { project: created.id, by: a.token });
  alice = await client('alice', a.token);
  bob = await client('bob', b.token);
});
afterEach(async () => {
  for (const c of [alice, bob]) {
    c.sync.stop();
    c.memory.close();
  }
  await server.close();
  await dir.cleanup();
});
const note = (who: typeof alice, text: string) =>
  who.memory.items.add({ kind: 'project', type: 'fact', project, text, source: 'user' }, 'user');
const texts = (who: typeof alice) =>
  who.memory.items
    .list({ project })
    .map((n) => n.text)
    .sort();

describe('when the server changes', () => {
  it('a server that needs a newer MyPi: the state says so and changes wait', async () => {
    fake.tooOld = true;
    note(alice, 'Run the migrations before deploying');
    await alice.sync.sync().catch(() => {});
    expect(alice.sync.state).toBe('update-required');
    expect(alice.sync.status().error).toBe(UPDATE_REQUIRED_TEXT);
    expect(alice.sync.pending().count).toBe(1); // nothing lost
    // After the upgrade (here: the server accepts again), it goes out.
    fake.tooOld = false;
    await alice.sync.sync();
    expect(alice.sync.state).toBe('ok');
    expect(alice.sync.pending().count).toBe(0);
  });

  it('a restored server gets back what it lost, and both computers agree again', async () => {
    note(alice, 'The cache lives in Redis');
    await alice.sync.sync();
    await bob.sync.sync();
    const copy = fake.copy();
    // After the copy: a new note from Alice, and Bob's note. Both were acknowledged.
    note(alice, 'Deploys go out on Tuesdays');
    note(bob, 'The staging database is reset nightly');
    await alice.sync.sync();
    await bob.sync.sync();
    await alice.sync.sync();
    expect(texts(alice)).toHaveLength(3);
    fake.restore(copy);
    expect(fake.records.size).toBe(1);
    // Each computer notices the new epoch, pulls everything and sends what the server lacks.
    for (let i = 0; i < 3; i++)
      for (const c of [alice, bob]) {
        await c.sync.sync();
        await c.sync.push();
      }
    expect(alice.logs.some((l) => l.includes('restored from a copy'))).toBe(true);
    expect(fake.records.size).toBe(3);
    expect(texts(alice)).toEqual(texts(bob));
    expect(texts(bob)).toEqual([
      'Deploys go out on Tuesdays',
      'The cache lives in Redis',
      'The staging database is reset nightly',
    ]);
    // New changes after the restore reach the other computer as usual.
    note(bob, 'Feature flags live in LaunchDarkly');
    await bob.sync.sync();
    await alice.sync.sync();
    expect(texts(alice)).toContain('Feature flags live in LaunchDarkly');
  });

  it('a newer MyPi on the server is noticed, and whether this one is too old', async () => {
    const before = TeamApi.client;
    TeamApi.client = 'mypi/0.16.0';
    try {
      fake.client = {
        latest: '0.18.1',
        minimum: '0.16.0',
        download: `${server.base}/download/latest.json`,
      };
      (alice.sync as unknown as { releaseAt: number }).releaseAt = 0; // it checked at start, once a day
      await alice.sync.checkRelease();
      expect(alice.sync.newerRelease()).toEqual({
        latest: '0.18.1',
        minimum: '0.16.0',
        behind: false,
        download: `${server.base}/download/latest.json`,
      });
      fake.client = { ...fake.client, minimum: '0.17.0' };
      (alice.sync as unknown as { releaseAt: number }).releaseAt = 0;
      await alice.sync.checkRelease();
      expect(alice.sync.newerRelease()?.behind).toBe(true);
      // Nothing newer: nothing to say.
      TeamApi.client = 'mypi/0.18.1';
      expect(alice.sync.newerRelease()).toBeNull();
    } finally {
      TeamApi.client = before;
    }
  });
});
