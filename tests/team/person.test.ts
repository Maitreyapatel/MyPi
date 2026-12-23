// A teammate's page (0.35, STEP3 A8), as `team/person` gives it: the teams you share, the projects you
// are both in, what they shared there, and the areas they know. Never a number about a person, and
// never anything this computer would not show elsewhere.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PersonView } from '@mypi/shared';
import { pushAll } from '../helpers/push.js';
import { standInBackend } from '../helpers/backend.js';
import {
  API,
  refusal,
  twoProjects,
  WEB,
  type Computer,
  type TwoProjects,
} from '../helpers/two-projects.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let acme: TwoProjects;
beforeEach(async () => {
  dir = await tempDir('mypi-person-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
});
afterEach(async () => {
  await acme.close();
  await server.close();
  await dir.cleanup();
});
const person = (who: Computer, whom: Computer) =>
  who.route<PersonView>('/team/person', { person: whom.id });
const rule = async (who: Computer, text: string, paths: string[]) => {
  const row = who.sync.allProjects().find((p) => p.remote === API)!;
  const item = who.memory.items.add(
    { kind: 'project', type: 'convention', project: row.project, text, paths, source: 'user' },
    'user',
  );
  who.memory.db.prepare("UPDATE items SET share = 'shared' WHERE id = ?").run(item.id);
  who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  await pushAll(who.sync);
};

describe('someone you share a project with', () => {
  it('what they shared there, newest first, and the places they wrote about', async () => {
    const { ben, chen } = acme;
    await acme.share(ben, 'Staging listens on port 4310.');
    await acme.share(ben, 'Retries are set in `src/orders.ts`, three of them.');
    await rule(ben, 'Reset the database for each test file.', ['tests/**']);
    acme.keepBack(ben, 'I want to leave `src/secret.ts` alone.');
    await acme.on(ben, { work: false });
    await chen.sync.sync();
    const view = await person(chen, ben);
    const api = { key: API, name: 'api' };
    expect(view).toMatchObject({
      name: 'Ben',
      you: false,
      more: false,
      teams: [{ team: { name: 'Acme' }, on: true, answers: true, work: false, projects: [api] }],
      areas: [
        { path: 'src/orders.ts', rule: false, project: api },
        { path: 'tests/**', rule: true, text: 'Reset the database for each test file.' },
      ],
    });
    expect(view.shared.map((n) => n.text)).toEqual([
      'Reset the database for each test file.',
      'Retries are set in `src/orders.ts`, three of them.',
      'Staging listens on port 4310.',
    ]);
    expect(JSON.stringify(view)).not.toMatch(/secret|count|seen|last/i);
  });

  it('not a note you hid, one that waits for an OK, or a retired one; at most 8, and that there are more', async () => {
    const { ben, chen } = acme;
    for (let i = 0; i < 11; i++) await acme.share(ben, `Fact number ${i} of the api.`);
    await chen.sync.sync();
    const all = chen.memory.db
      .prepare("SELECT id FROM items WHERE author = ? AND text LIKE 'Fact%' ORDER BY id")
      .all(ben.id) as { id: number }[];
    const set = (at: number, change: string) =>
      chen.memory.db.prepare(`UPDATE items SET ${change} WHERE id = ?`).run(all[at]!.id);
    set(10, 'held = 1');
    set(9, 'hidden = 1');
    expect((await person(chen, ben)).more).toBe(true);
    set(8, "status = 'retired'");
    const view = await person(chen, ben);
    expect([view.shared.length, view.more]).toEqual([8, false]);
    expect(view.shared[0]!.text).toBe('Fact number 7 of the api.');
  });
});

describe('someone you share no project with', () => {
  it('says what their MyPi takes, and nothing of the projects they are in', async () => {
    const { ann, ben } = acme;
    await acme.share(ben, 'Staging listens on port 4310.');
    await acme.on(ben);
    await ann.sync.sync();
    const view = await person(ann, ben);
    expect(view.teams).toMatchObject([{ on: true, answers: true, work: true, projects: [] }]);
    expect([view.shared, view.areas]).toEqual([[], []]);
    expect(JSON.stringify(view)).not.toContain('acme/api');
    // A project of yours that they are not in is not said to be theirs.
    expect(JSON.stringify(view)).not.toContain(WEB);
  });
});

it('yourself, a stranger, and a server that is away', async () => {
  const { ben, chen } = acme;
  expect(await person(ben, ben)).toMatchObject({ you: true, teams: [], shared: [] });
  expect(await refusal(ben.route('/team/person', { person: 'u_nobody' }))).toBe(
    'Nobody by this address is in your teams. They may have left.',
  );
  await acme.share(ben, 'Staging listens on port 4310.');
  await chen.sync.sync();
  server.fake.cut = () => 'before';
  // Not asked before: a note of theirs from a project says that they are in it.
  const read = () => person(chen, ben);
  await read().catch(() => null);
  server.fake.cut = null;
  expect((await read()).shared).toHaveLength(1);
  server.fake.cut = () => 'before';
  expect((await read()).teams[0]!.projects.map((p) => p.name)).toEqual(['api']);
  server.fake.cut = null;
});
