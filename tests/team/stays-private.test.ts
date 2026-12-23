import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// A note you kept from the team stays yours when its words are replaced: by you, or by what MyPi
// learned from a session. The new note took a new id, and was shared like any new note.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let repo: string;
let ann: Awaited<ReturnType<typeof teamPerson>>;
let ben: Awaited<ReturnType<typeof teamPerson>>;
let annsToken: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const a = await server.person('Ann', 'a@example.com');
  const b = await server.person('Ben', 'b@example.com');
  annsToken = a.token;
  const team = (
    await api<{ id: string }>(server.base, a.token, 'POST', 'teams', { name: 'Acme' }, 3)
  ).body;
  const project = { name: 'api', remote: 'github.com/acme/api', team: team.id };
  await api(server.base, a.token, 'POST', 'projects', project);
  await server.joinTeam?.(team.id, b.id);
  ann = await teamPerson(dir.path, server.base, 'ann', a.token, repo);
  ben = await teamPerson(dir.path, server.base, 'ben', b.token, repo);
});
afterEach(async () => {
  for (const p of [ann, ben]) {
    p?.sync.stop();
    p?.memory.close();
  }
  await server.close();
  await dir.cleanup();
});
const add = (text: string) =>
  ann.memory.items.add(
    { kind: 'project', type: 'fact', project: ann.memory.project(repo).id, text, source: 'user' },
    'user',
  );
/** Everything goes that is going to, and Ben has it. */
const settle = async () => {
  await new Promise((r) => setTimeout(r, 2100));
  for (let i = 0; i < 2; i++)
    for (const p of [ann, ben]) {
      await p.sync.push();
      await p.sync.pull();
    }
};
const bens = () =>
  ben.memory.items
    .list({ status: ['active', 'pinned', 'retired', 'superseded'], limit: 1000 })
    .map((n) => n.text);

describe('a note kept from the team', () => {
  for (const [kept, route, privateTo] of [
    ['to your computers', '/memory/private', 'me'],
    ['on this computer', '/memory/here', null],
  ] as const)
    it(`stays ${kept} when it is corrected, by you or by what was learned`, async (ctx) => {
      if (!server.joinTeam) return ctx.skip();
      const mine = add('The old export is wrong since May.');
      const learned = add('The queue is slow on Mondays.');
      for (const { id } of [mine, learned]) await ann.route(route, { id });
      const next = ann.memory.items.supersede(
        mine.id,
        'The old export is wrong.',
        'user correction',
      );
      const after = ann.memory.items.supersede(learned.id, 'The queue is slow.', 'extract');
      add('Staging listens on 4310.');
      await settle();
      expect(bens()).toEqual(['Staging listens on 4310.']);
      for (const { id } of [next, after])
        expect(ann.memory.items.get(id)).toMatchObject({ share: 'private', privateTo });
      // Your other computer has the new words of one kept to your computers, and nothing of the other.
      const laptop = await teamPerson(dir.path, server.base, 'laptop', annsToken, repo);
      try {
        await laptop.sync.sync();
        const there = laptop.memory.items.list({ limit: 100 }).map((n) => n.text);
        expect(there.includes('The old export is wrong.')).toBe(privateTo === 'me');
        expect(there.includes('The queue is slow.')).toBe(privateTo === 'me');
      } finally {
        laptop.sync.stop();
        laptop.memory.close();
      }
    });

  it('goes to the team once you share it, and a shared note’s correction goes as before', async (ctx) => {
    if (!server.joinTeam) return ctx.skip();
    const mine = add('The old export is wrong since May.');
    await ann.route('/memory/private', { id: mine.id });
    const next = ann.memory.items.supersede(mine.id, 'The old export is wrong.', 'user correction');
    await ann.route('/memory/share', { id: next.id });
    const open = add('Staging listens on 4300.');
    ann.memory.items.supersede(open.id, 'Staging listens on 4310.', 'user correction');
    await settle();
    expect(bens()).toEqual(
      expect.arrayContaining(['The old export is wrong.', 'Staging listens on 4310.']),
    );
  });

  it('one that went to the team before can be taken back: it leaves your teammates too', async (ctx) => {
    if (!server.joinTeam) return ctx.skip();
    const went = add('The old export is wrong.');
    add('Staging listens on 4310.');
    await settle();
    expect(bens()).toContain('The old export is wrong.');
    await ann.route('/memory/private', { id: went.id });
    await settle();
    expect(bens()).toEqual(['Staging listens on 4310.']);
    expect(ann.memory.items.get(went.id)).toMatchObject({ share: 'private', privateTo: 'me' });
  });

  it('your correction of a teammate’s note is a new note for everyone, as before', async (ctx) => {
    if (!server.joinTeam) return ctx.skip();
    add('Staging listens on 4300.');
    await settle();
    const [copy] = ben.memory.items.list({ limit: 10 });
    ben.memory.items.supersede(copy!.id, 'Staging listens on 4310.', 'user correction');
    await settle();
    expect(ann.memory.items.list({ limit: 10 }).map((n) => n.text)).toEqual([
      'Staging listens on 4310.',
    ]);
  });
});
