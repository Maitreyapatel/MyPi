import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { consolidateWithModel, forgetIdentities, type Llm } from '@mypi/memory';
import type { MemoryItem } from '@mypi/shared';
import { startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// A note of hers that is in a team's project, and that the team does not have (0.35.7). `mypi team share`
// shows it and asks. Until then it stays, also when its words change: she never said that those may go.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let repo: string;
let project: string;
/** Alice's sign-in: she invites Bob. */
let inviter: string;
type Person = Awaited<ReturnType<typeof teamPerson>>;
const people: Person[] = [];
const REMOTE = 'git@github.com:acme/api.git';
const DAY = 86_400_000;

const note = (who: Pick<Person, 'memory'>, cwd: string, text: string, created?: number) =>
  who.memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project: who.memory.project(cwd).id,
      text,
      source: 'session:s1',
      ...(created ? { created } : {}),
    },
    'extract',
  );
/** What the team has of Bob's, in words. */
const theirs = (bob: Person) =>
  server
    .records()
    .filter((r) => r.project === project && r.kind === 'note' && !r.deleted && r.author === bob.id)
    .map((r) => String(r.data.text))
    .sort();
/** All that waits goes now, whatever time it was given. */
const settle = async (bob: Person) => {
  for (let i = 0; i < 2; i++) {
    bob.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
    await bob.sync.sync();
  }
};
async function person(name: string, token: string, before?: (who: Pick<Person, 'memory'>) => void) {
  const made = await teamPerson(dir.path, server.base, name, token, repo, {
    setup: (_routes, memory) => before?.({ memory }),
  });
  people.push(made);
  return made;
}
beforeEach(async () => {
  dir = await tempDir();
  forgetIdentities();
  // A team's own server: nobody has a private workspace there.
  server = await startBackend(dir.path, 'Acme');
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', REMOTE);
  inviter = (await server.person('Alice', 'a@example.com')).token;
  const alice = await person('alice', inviter);
  await alice.route('/team/share', { cwd: repo });
  project = alice.sync.projects()[0]!.id;
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

const OLD = 'The parser is a mess, says the old plan';
const NEW = 'The parser is a mess, and is written anew in March';
/** Bob, and a note of his in the team's project that nobody there has. */
const WAYS = {
  'from before the team had the repository': async () => {
    let old!: MemoryItem;
    const { token } = await bobAccount();
    const bob = await person('bob', token, (who) => {
      old = note(who, repo, OLD, Date.now() - 30 * DAY);
    });
    await settle(bob);
    return { bob, old, at: repo };
  },
  'from a folder that became the repository': async () => {
    const { token } = await bobAccount();
    const bob = await person('bob', token);
    await settle(bob);
    const at = join(dir.path, 'bobs', 'api');
    mkdirSync(at, { recursive: true });
    // His computer knows the team's project by now, and this folder has nothing to do with it.
    const old = note(bob, at, OLD);
    await gitRepo(at, { 'b.txt': 'b' });
    git(at, 'remote', 'add', 'origin', REMOTE);
    forgetIdentities();
    await bob.route('/session/start', { cwd: at });
    await settle(bob);
    expect(bob.memory.items.require(old.id).project).toBe(bob.memory.project(repo).id);
    return { bob, old, at };
  },
};
const bobAccount = () => server.person('Bob', 'b@example.com', { project, by: inviter });

describe.each(Object.keys(WAYS) as (keyof typeof WAYS)[])('a note %s', (way) => {
  it.each([
    [
      'learning writes it anew',
      (bob: Person, old: MemoryItem) =>
        void bob.memory.items.update(old.id, { text: NEW }, 'update', 'extract'),
    ],
    [
      'learning puts another in its place',
      (bob: Person, old: MemoryItem) =>
        void bob.memory.items.supersede(old.id, NEW, 'extract', undefined, null, 'session:s2'),
    ],
    [
      'he corrects it',
      (bob: Person, old: MemoryItem) =>
        void bob.memory.items.supersede(old.id, NEW, 'user correction'),
    ],
    [
      'he corrects it twice',
      (bob: Person, old: MemoryItem) => {
        const next = bob.memory.items.supersede(old.id, 'The parser is fine', 'user correction');
        bob.memory.items.supersede(next.id, NEW, 'user correction');
      },
    ],
    [
      'he pins it',
      (bob: Person, old: MemoryItem) => void bob.memory.items.pin(old.id, true, 'user'),
    ],
    [
      'he forgets it, and takes that back',
      (bob: Person, old: MemoryItem) => {
        bob.memory.items.forget(old.id, 'user', false, 'forget:1');
        bob.memory.items.undo('forget:1');
      },
    ],
    [
      'it is retired, and put back',
      (bob: Person, old: MemoryItem) => {
        bob.memory.items.update(old.id, { status: 'retired' }, 'retire', 'extract: obsolete');
        bob.memory.items.update(old.id, { status: 'active' }, 'restore', 'user');
      },
    ],
  ])('stays out when %s, until he shares it', async (_, change) => {
    const { bob, old, at } = await WAYS[way]();
    expect(theirs(bob)).toEqual([]);
    change(bob, old);
    await settle(bob);
    expect(theirs(bob)).toEqual([]);
    // He reads the list and says yes: it goes, as it is now.
    const now = bob.memory.items.list({ limit: 9 }).map((n) => n.text);
    expect(now).toHaveLength(1);
    const { groups } = await bob.route<{ groups: { shared: { text: string }[] } }>(
      '/team/share/preview',
      { cwd: at },
    );
    expect(groups.shared.map((n) => n.text)).toEqual(now);
    await bob.route('/team/share', { cwd: at });
    await settle(bob);
    expect(theirs(bob)).toContain(now[0]);
  });

  it('is not read beside one that the team has, when a model tidies up', async () => {
    const { bob, at } = await WAYS[way]();
    note(bob, at, 'The parser reads YAML');
    note(bob, at, 'The parser reads JSON');
    await settle(bob);
    expect(theirs(bob)).toEqual(['The parser reads JSON', 'The parser reads YAML']);
    // It makes one note of all that it is shown.
    const seen: string[] = [];
    const llm: Llm = {
      label: 'test',
      complete: (_system: string, prompt: string) => {
        const lines = prompt.split('\n').filter((line) => /^\d+ · /.test(line));
        seen.push(lines.join('\n'));
        const ids = lines.map((line) => Number(line.split(' · ')[0]));
        const text = `All of it: ${lines.map((line) => line.split(' · ')[2]).join('; ')}`;
        const actions = ids.length > 1 ? [{ action: 'merge', ids, text }] : [];
        return Promise.resolve({
          text: JSON.stringify({ actions }),
          usage: { input: 1, output: 1, cost: 0 },
        });
      },
    };
    await consolidateWithModel(bob.memory.db, bob.memory.items, llm);
    expect(seen.join('\n')).toContain('reads YAML');
    await settle(bob);
    expect(theirs(bob).join('\n')).toContain('All of it');
    expect(theirs(bob).join('\n')).not.toContain('is a mess');
  });
});

it('a new note goes to the team as ever, also when it is corrected while it waits', async () => {
  const { token } = await bobAccount();
  const bob = await person('bob', token);
  await settle(bob);
  const first = note(bob, repo, 'The deploy goes out on Tuesday');
  note(bob, repo, 'The tests need Node 24');
  bob.memory.items.supersede(first.id, 'The deploy goes out on Wednesday', 'user correction');
  await settle(bob);
  expect(theirs(bob)).toContain('The deploy goes out on Wednesday');
  expect(theirs(bob)).toContain('The tests need Node 24');
});
