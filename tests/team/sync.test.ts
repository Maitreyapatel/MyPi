import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Memory, projectHub, upsertProject } from '@mypi/memory';
import { TaskStore } from '@mypi/research';
import { localProjectId } from '@mypi/shared';
import { resolveConflict, saveToken, TeamApi, TeamSync, teamView, writeLink } from '@mypi/team';
import { tempDir } from '../helpers/tmp.js';
import { api, startBackend, type Backend } from '../helpers/backend.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
const remote = 'github.com/acme/api';
const project = localProjectId(remote);
process.env.MYPI_TEAM_KEYRING = 'off';
async function client(name: string, token: string) {
  const root = join(dir.path, name);
  mkdirSync(join(root, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(root, 'vault'), sessions: join(root, 'sessions') });
  upsertProject(memory.db, { id: project, name: 'api', root: root, remote });
  const me = await api<{ user: { id: string; name: string; email: string } }>(
    server.base,
    token,
    'GET',
    'me',
  );
  await writeLink(join(root, 'state'), {
    server: server.base,
    team: 'Acme',
    user: me.body.user,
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
  return { memory, sync, logs, id: me.body.user.id };
}
const settle = async (...clients: { sync: TeamSync }[]) => {
  for (let i = 0; i < 2; i++)
    for (const c of clients) {
      await c.sync.push();
      await c.sync.pull();
    }
};
let alice: Awaited<ReturnType<typeof client>>;
let bob: Awaited<ReturnType<typeof client>>;
let aliceToken: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path);
  const a = await server.person('Alice', 'a@example.com');
  const created = await new TeamApi(server.base, a.token).post<{ id: string }>('projects', {
    name: 'api',
    remote,
  });
  const b = await server.person('Bob', 'b@example.com', { project: created.id, by: a.token });
  aliceToken = a.token;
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

describe('team sync', () => {
  it('a teammate OKs a held research note and the OK reaches everyone', async () => {
    // The run that learned it read only what the team has (0.35).
    new TaskStore(alice.memory.db).create({
      ...{ id: 't1', name: 'ci', project, repo: '/work', specPath: '', specHash: '', spec: {} },
      ...{ kind: 'optimize', isolation: 'worktree', direction: null },
    });
    alice.memory.items.add(
      {
        kind: 'project',
        type: 'lesson',
        project,
        text: 'Caching the lockfile hash cut CI time',
        source: 'research:t1',
      },
      'research',
    );
    await settle(alice, bob);
    const held = bob.memory.items.list({ project }).find((n) => n.text.includes('lockfile'))!;
    expect(held).toMatchObject({ held: true, author: alice.id, authorName: 'Alice' });
    // A project's page names her too (0.30: its Knowledge tab shows whose a note is).
    expect(
      projectHub(bob.memory.db, project)
        .groups.flatMap((g) => g.notes)
        .find((n) => n.id === held.id),
    ).toMatchObject({ author: alice.id, authorName: 'Alice' });
    bob.memory.items.update(held.id, { held: false }, 'ok', 'user');
    expect(bob.sync.pending().count).toBe(1);
    // The background tick sends it (no explicit push).
    await new Promise((r) => setTimeout(r, 4500));
    expect(bob.logs).toEqual([]);
    expect(bob.sync.pending().count).toBe(0);
    const rec = server.records().find((r) => JSON.stringify(r.data).includes('lockfile'))!;
    expect(rec.data.held).toBe(false);
  });

  it("MyPi never changes a teammate's note; it leaves a suggestion", async () => {
    const theirs = alice.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project,
        text: 'Staging deploys from the main branch',
        source: 'user',
      },
      'user',
    );
    await settle(alice, bob);
    const copy = bob.memory.items.list({ project }).find((n) => n.uid === theirs.uid)!;
    const after = bob.memory.items.update(
      copy.id,
      { status: 'retired' },
      'retire',
      'extract: obsolete',
    );
    expect(after.status).toBe('active');
    expect(() =>
      bob.memory.items.update(copy.id, { text: 'Staging deploys from release' }, 'edit', 'user'),
    ).toThrow("Alice's note");
    // The same automatic change again (a daily job runs every day) leaves no second suggestion.
    bob.memory.items.update(copy.id, { status: 'retired' }, 'retire', 'extract: obsolete');
    await settle(bob, alice);
    const comments = server.records().filter((r) => r.kind === 'comment');
    expect(comments).toHaveLength(1);
    expect(comments[0]!.data).toMatchObject({
      on: `note:${theirs.uid}`,
      suggestion: { status: 'retired' },
    });
    // Forgetting a teammate's note hides it for you only.
    bob.memory.items.forget(copy.id, 'user');
    expect(bob.memory.items.get(copy.id)!.hidden).toBe(true);
    await settle(bob, alice);
    expect(alice.memory.items.get(theirs.id)!.status).toBe('active');
  });

  it("after removal, teammates' notes leave and your own stay as yours", async () => {
    alice.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project,
        text: 'The API returns JSON errors',
        source: 'user',
      },
      'user',
    );
    bob.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project,
        text: 'The API rate limit is 100 per minute',
        source: 'user',
      },
      'user',
    );
    await settle(alice, bob, alice);
    expect(
      bob.memory.items
        .list({ project })
        .map((n) => n.text)
        .sort(),
    ).toEqual(['The API rate limit is 100 per minute', 'The API returns JSON errors']);
    const teamId = bob.sync.projects()[0]!.id;
    await alice.sync.api!.request('DELETE', `projects/${teamId}/members/${bob.id}`, {
      notes: 'keep',
    });
    await bob.sync.sync();
    const left = bob.memory.items.list({ project });
    expect(left.map((n) => [n.text, n.share])).toEqual([
      ['The API rate limit is 100 per minute', 'local'],
    ]);
    expect(bob.sync.projects()).toEqual([]);
  });

  it.each([7, 11, 23, 42, 99])(
    'two people making random changes end up with the same notes (seed %i)',
    async (start) => {
      let seed = start;
      const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
      const people = [alice, bob];
      for (let step = 0; step < 40; step++) {
        const who = people[rand(2)]!;
        const mine = who.memory.items.list({ project }).filter((n) => !n.author);
        const any = who.memory.items.list({ project });
        const pick = <T>(list: T[]) => list[rand(list.length)];
        const op = rand(6);
        if (op === 0 || !any.length)
          who.memory.items.add(
            {
              kind: 'project',
              type: 'fact',
              project,
              text: `fact ${step} from ${who.id}`,
              source: 'user',
            },
            'user',
          );
        else if (op === 1 && mine.length)
          who.memory.items.supersede(pick(mine)!.id, `fact ${step} corrected`, 'user correction');
        else if (op === 2)
          who.memory.items.update(pick(any)!.id, { status: 'retired' }, 'wrong', 'user');
        else if (op === 3 && mine.length) who.memory.items.keep(pick(mine)!.id, 'here');
        else if (op === 4)
          who.memory.items.update(pick(any)!.id, { status: 'pinned' }, 'pin', 'user');
        else if (mine.length) who.memory.items.forget(pick(mine)!.id, 'user');
        if (step % 7 === 0) await settle(who);
      }
      // How many notes are left depends on who synced when, and may be none. One more of each is there for sure.
      for (const who of people)
        who.memory.items.add(
          { kind: 'project', type: 'fact', project, text: `last of ${who.id}`, source: 'user' },
          'user',
        );
      await new Promise((r) => setTimeout(r, 2100));
      await settle(alice, bob, alice, bob);
      const records = server.records().filter((r) => r.kind === 'note' && !r.deleted);
      for (const person of people) {
        const local = new Map(
          person.memory.items
            .list({ project, status: ['active', 'pinned', 'retired', 'superseded'], limit: 1000 })
            .map((n) => [n.uid, n]),
        );
        for (const r of records) {
          const data = r.data as { text: string; status: string };
          expect(local.get(r.uid), `${person.id} has ${data.text}`).toMatchObject({
            text: data.text,
            status: data.status,
          });
        }
        const live = new Set(records.map((r) => r.uid));
        for (const n of local.values())
          if (n.author) expect(live.has(n.uid!), `${n.text} is gone for others`).toBe(true);
      }
      expect([...alice.logs, ...bob.logs].filter((l) => !l.includes('not shared'))).toEqual([]);
      const last = records.map((r) => (r.data as { text: string }).text);
      expect(last).toEqual(expect.arrayContaining(people.map((who) => `last of ${who.id}`)));
    },
    30_000,
  );

  it('two replacements at once: both new notes stay, and the Team page asks which one wins', async () => {
    const note = alice.memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project,
        text: 'Use yarn for installs',
        source: 'user',
      },
      'user',
    );
    await settle(alice, bob);
    const copy = bob.memory.items.list({ project }).find((n) => n.uid === note.uid)!;
    alice.memory.items.supersede(note.id, 'Use pnpm for installs', 'user correction');
    bob.memory.items.supersede(copy.id, 'Use npm ci for installs', 'user correction');
    await new Promise((r) => setTimeout(r, 2100));
    await alice.sync.push(); // Alice's replacement lands first
    await bob.sync.push(); // Bob had not seen it: a conflict, not a silent overwrite
    await settle(alice, bob);
    const view = await teamView(alice.sync, alice.memory);
    expect(view.needs!.conflicts).toMatchObject([
      {
        field: 'supersededBy',
        current: 'Use pnpm for installs',
        other: 'Use npm ci for installs',
        by: 'Bob',
      },
    ]);
    // Both replacements are active for everyone until someone retires one.
    const active = alice.memory.items.list({ project }).map((n) => n.text);
    expect(active).toEqual(
      expect.arrayContaining(['Use pnpm for installs', 'Use npm ci for installs']),
    );
    await resolveConflict(alice.sync, alice.memory, note.uid!, 'keep');
    expect((await teamView(alice.sync, alice.memory)).needs!.conflicts).toEqual([]);
  });

  it('your note edited on your other computer is accepted and reaches the first one', async () => {
    const note = alice.memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project,
        text: 'Use tabs in Makefiles',
        source: 'user',
      },
      'user',
    );
    await settle(alice);
    const laptop = await client('alice-laptop', aliceToken);
    try {
      await settle(laptop);
      const copy = laptop.memory.items.list({ project }).find((n) => n.uid === note.uid)!;
      expect(copy.author ?? null).toBeNull();
      laptop.memory.items.update(copy.id, { text: 'Use tabs in every Makefile' }, 'edit', 'user');
      await new Promise((r) => setTimeout(r, 2100));
      await settle(laptop, alice);
      expect(laptop.logs).toEqual([]);
      expect(server.records().find((r) => r.uid === note.uid)!.data).toMatchObject({
        text: 'Use tabs in every Makefile',
        source: 'manual',
      });
      expect(alice.memory.items.get(note.id)!.text).toBe('Use tabs in every Makefile');
    } finally {
      laptop.sync.stop();
      laptop.memory.close();
    }
  });

  it('votes from teammates raise a note for everyone', async () => {
    const note = alice.memory.items.add(
      {
        kind: 'project',
        type: 'command',
        project,
        text: 'Run make e2e for browser tests',
        source: 'user',
      },
      'user',
    );
    await settle(alice, bob);
    const copy = bob.memory.items.list({ project }).find((n) => n.uid === note.uid)!;
    bob.sync.vote(copy, 1);
    expect(bob.memory.items.get(copy.id)!.votes).toBe(1);
    await new Promise((r) => setTimeout(r, 2100));
    await settle(bob, alice);
    expect(alice.memory.items.get(note.id)!.votes).toBe(1);
    bob.sync.vote(copy, 0);
    await new Promise((r) => setTimeout(r, 2100));
    await settle(bob, alice);
    expect(alice.memory.items.get(note.id)!.votes).toBe(0);
  });
});
