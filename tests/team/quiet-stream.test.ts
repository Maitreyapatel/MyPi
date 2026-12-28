import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Memory, upsertProject } from '@mypi/memory';
import { localProjectId } from '@mypi/shared';
import { saveToken, TeamApi, TeamSync, writeLink } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import { tempDir } from '../helpers/tmp.js';

// Some proxies hold the live channel back: it connects and nothing ever arrives. A client must
// notice the silence and keep syncing on a timer, or a teammate's change waits for minutes.
const remote = 'github.com/acme/api';
const project = localProjectId(remote);
process.env.MYPI_TEAM_KEYRING = 'off';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
const clients: { sync: TeamSync; memory: Memory }[] = [];
async function client(name: string, person: { id: string; token: string }, quietMs: number) {
  const root = join(dir.path, name);
  mkdirSync(join(root, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(root, 'vault'), sessions: join(root, 'sessions') });
  upsertProject(memory.db, { id: project, name: 'api', root, remote });
  await writeLink(join(root, 'state'), {
    server: server.base,
    team: 'Acme',
    user: { id: person.id, name, email: `${name}@example.com` },
    joined: 0,
  });
  await saveToken(join(root, 'config'), server.base, person.token);
  const sync = new TeamSync({
    memory,
    state: join(root, 'state'),
    config: join(root, 'config'),
    publishMinutes: () => 0,
    quietMs,
    log: () => {},
    emit: () => {},
  });
  await sync.start();
  await sync.ready;
  clients.push({ sync, memory });
  return { sync, memory };
}
beforeEach(async () => {
  dir = await tempDir();
  server = await standInBackend();
});
afterEach(async () => {
  for (const c of clients.splice(0)) {
    c.sync.stop();
    c.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

it('a silent live channel does not stop sync: a teammate’s note still arrives', async () => {
  server.fake.holdEvents = true;
  const a = await server.person('Alice', 'a@example.com');
  const created = await new TeamApi(server.base, a.token).post<{ id: string }>('projects', {
    name: 'api',
    remote,
  });
  const b = await server.person('Bob', 'b@example.com', { project: created.id, by: a.token });
  const alice = await client('Alice', a, 60_000);
  const bob = await client('Bob', b, 250);
  alice.memory.items.add(
    { kind: 'project', type: 'fact', project, text: 'The queue drains every hour', source: 'user' },
    'user',
  );
  await alice.sync.push();
  // Bob never calls pull: the note must come through his own fallback, well inside two seconds.
  const arrived = async () => {
    for (let i = 0; i < 60; i++) {
      if (bob.memory.items.list({ project }).some((n) => n.text.includes('queue drains'))) return i;
      await new Promise((r) => setTimeout(r, 100));
    }
    return -1;
  };
  expect(await arrived()).toBeGreaterThanOrEqual(0);
  // He asked for the live channel more than once: each silence ends in a new try.
  const tries = () => server.fake.seen.filter((r) => r.method === 'GET' && r.path === 'events');
  await expect.poll(() => tries().length, { timeout: 10_000 }).toBeGreaterThan(2);
});
