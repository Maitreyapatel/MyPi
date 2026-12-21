import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Memory, upsertProject } from '@mypi/memory';
import { FIELDS, type PushOp } from '@mypi/protocol';
import { localProjectId } from '@mypi/shared';
import { saveToken, TeamApi, TeamSync, writeLink } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import { tempDir } from '../helpers/tmp.js';

// What leaves the computer: every request the client sends is recorded by the stand-in server and
// checked against the protocol's field table.
const remote = 'github.com/acme/api';
const project = localProjectId(remote);
process.env.MYPI_TEAM_KEYRING = 'off';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let memory: Memory;
let sync: TeamSync;
beforeEach(async () => {
  dir = await tempDir();
  server = await standInBackend();
  const me = await server.person('Alice', 'a@example.com');
  await new TeamApi(server.base, me.token).post('projects', { name: 'api', remote });
  mkdirSync(join(dir.path, 'vault'), { recursive: true });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
  upsertProject(memory.db, { id: project, name: 'api', root: dir.path, remote });
  await writeLink(join(dir.path, 'state'), {
    server: server.base,
    team: 'Acme',
    user: { id: me.id, name: 'Alice', email: 'a@example.com' },
    joined: 0,
  });
  await saveToken(join(dir.path, 'config'), server.base, me.token);
  sync = new TeamSync({
    memory,
    state: join(dir.path, 'state'),
    config: join(dir.path, 'config'),
    publishMinutes: () => 0,
    log: () => {},
    emit: () => {},
  });
  await sync.start();
  await sync.ready;
});
afterEach(async () => {
  sync.stop();
  memory.close();
  await server.close();
  await dir.cleanup();
});

it('only project notes leave, with known fields; notes about you and secrets never do', async () => {
  const add = (text: string, kind: 'project' | 'profile' = 'project') =>
    memory.items.add(
      { kind, type: 'fact', project: kind === 'project' ? project : null, text, source: 'user' },
      'user',
    );
  add('The API listens on port 8080');
  add('Prefers short answers and British spelling', 'profile');
  add('The deploy key is sk-ant-abcdefgh12345678');
  add('I like to deploy on Fridays');
  await sync.push();
  await sync.pull();
  const sent = JSON.stringify(server.fake.seen);
  expect(sent).toContain('port 8080');
  for (const text of ['British spelling', 'sk-ant-', 'deploy on Fridays', dir.path])
    expect(sent).not.toContain(text);
  const ops = server.fake.seen
    .filter((r) => r.method === 'POST' && r.path === 'push')
    .flatMap((r) => r.body.ops as PushOp[]);
  expect(ops.length).toBeGreaterThan(0);
  for (const op of ops)
    for (const key of Object.keys(op.patch ?? {}))
      expect(Object.keys(FIELDS[op.kind]), `${op.kind}.${key}`).toContain(key);
  // Requests go to the sync API only, and a project of one asks for no member list. `info` is
  // the daily question "which MyPi is newest?" and carries nothing. So does the hourly read of
  // the team's sums for its team rules (0.34); no rule was used here, so no counts are sent.
  const paths = new Set(
    server.fake.seen.map(
      (r) =>
        `${r.method} ${/^projects\/[^/]+\/notes\/use$/.test(r.path) ? 'projects/:id/notes/use' : r.path.replace(/[?/].*$/, '')}`,
    ),
  );
  expect([...paths].sort()).toEqual([
    'GET events',
    'GET info',
    'GET me',
    'GET projects/:id/notes/use',
    'GET pull',
    'POST projects',
    'POST push',
  ]);
});
