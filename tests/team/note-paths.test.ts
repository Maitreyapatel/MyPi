import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { PushOp, TeamRecord } from '@mypi/protocol';
import { startBackend, type Backend } from '../helpers/backend.js';
import type { FakeTeamServer } from '../helpers/fake-team-server.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.34 (STEP2 R6, R13): a note may name where it applies. Its `paths` go only to a server that
// offers `note-paths`; to any other the note goes without them, and they stay on the computer.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend & { fake?: FakeTeamServer };
let alice: Awaited<ReturnType<typeof teamPerson>>;
let bob: Awaited<ReturnType<typeof teamPerson>>;
let repo: string;
/** Send what waits now (an edit otherwise waits 2 seconds), then pull, both ways. */
const flush = async () => {
  await new Promise((r) => setTimeout(r, 50));
  for (const p of [alice, bob]) p.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  for (const p of [alice, bob, alice, bob]) {
    await p.sync.push();
    await p.sync.pull();
  }
};
const RULE = 'Reset the database for each test file.';
/** What the server holds for a note. */
const stored = (uid: string) =>
  server.records().find((r): r is TeamRecord => r.kind === 'note' && r.uid === uid);
/** The ops this computer sent for a note (the stand-in server sees them). */
const sent = (uid: string) =>
  (server.fake?.seen ?? [])
    .filter((s) => s.path === 'push')
    .flatMap((s) => s.body.ops as PushOp[])
    .filter((op) => op.kind === 'note' && op.uid === uid);
const onBob = (uid: string) =>
  bob.memory.items.list({ kind: 'project', limit: 1000 }).find((i) => i.uid === uid);
const rule = (paths: string[]) =>
  alice.memory.remember(RULE, { cwd: repo, type: 'convention', paths });

beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path);
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const a = await server.person('Alice', 'a@example.com');
  alice = await teamPerson(dir.path, server.base, 'alice', a.token, repo);
  const shared = await alice.route<{ project: { id: string } }>('/team/share', { cwd: repo });
  const b = await server.person('Bob', 'b@example.com', {
    project: shared.project.id,
    by: a.token,
  });
  bob = await teamPerson(dir.path, server.base, 'bob', b.token, repo);
});
afterEach(async () => {
  for (const p of [alice, bob]) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('where a note applies, on the wire (note-paths)', () => {
  it('goes to a server that offers note-paths and comes back to a teammate; a change of paths alone is an update', async () => {
    const note = rule(['tests/**', 'src/db/*.ts']);
    expect(note).toMatchObject({ kind: 'project', type: 'convention' });
    expect(note.paths).toEqual(['tests/**', 'src/db/*.ts']);
    await flush();
    if (!alice.sync.features.has('note-paths')) {
      // A server from before 0.34: the note arrives whole, without them.
      expect(stored(note.uid!)?.data.text).toBe(RULE);
      expect(stored(note.uid!)?.data.paths).toBeUndefined();
      expect(onBob(note.uid!)?.paths).toBeNull();
      return;
    }
    expect(stored(note.uid!)?.data.paths).toEqual(['tests/**', 'src/db/*.ts']);
    expect(onBob(note.uid!)).toMatchObject({ text: RULE, paths: ['tests/**', 'src/db/*.ts'] });
    // Alice narrows it: one ordinary update op, with only the paths in it.
    alice.memory.items.update(note.id, { paths: ['tests/'] }, 'edit', 'user');
    await flush();
    expect(stored(note.uid!)?.data).toMatchObject({ text: RULE, paths: ['tests/'] });
    expect(onBob(note.uid!)?.paths).toEqual(['tests/']);
    if (server.fake) {
      const last = sent(note.uid!).at(-1)!;
      expect(last.patch).toEqual({ paths: ['tests/'] });
      expect(last.before).toEqual({ paths: ['tests/**', 'src/db/*.ts'] });
    }
    // And clears them: it applies everywhere again, on both computers.
    alice.memory.items.update(note.id, { paths: [] }, 'edit', 'user');
    expect(alice.memory.items.get(note.id)!.paths).toBeNull();
    await flush();
    expect(stored(note.uid!)?.data.paths).toBeNull();
    expect(onBob(note.uid!)?.paths).toBeNull();
    // Only its author says where it applies; Bob may correct it instead, as with its text.
    const theirs = onBob(note.uid!)!;
    expect(() => bob.memory.items.update(theirs.id, { paths: ['src/**'] }, 'edit', 'user')).toThrow(
      /is Alice's note/,
    );
  });

  it('a note with no paths sends none; a new note never sends an empty field', async (ctx) => {
    if (!server.fake) return ctx.skip();
    const note = alice.memory.remember('Name each test after the behaviour.', {
      cwd: repo,
      kind: 'project',
      type: 'convention',
    });
    expect(note.paths).toBeNull();
    await flush();
    expect(stored(note.uid!)?.data.text).toBe('Name each test after the behaviour.');
    expect(sent(note.uid!).every((op) => !('paths' in (op.patch ?? {})))).toBe(true);
    expect(onBob(note.uid!)?.paths).toBeNull();
  });

  it('a server from before 0.34 gets the note without its paths; this computer keeps them and sends them once offered', async (ctx) => {
    const fake = server.fake;
    if (!fake) return ctx.skip();
    // Like such a server, the stand-in refuses a note with the field.
    fake.noNotePaths = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    expect(alice.sync.features.has('note-paths')).toBe(false);
    const note = rule(['tests/**']);
    await flush();
    expect(sent(note.uid!).length).toBeGreaterThan(0);
    expect(sent(note.uid!).every((op) => !('paths' in (op.patch ?? {})))).toBe(true);
    expect(stored(note.uid!)?.data.text).toBe(RULE);
    expect('paths' in stored(note.uid!)!.data).toBe(false);
    // The echo from the server says nothing of paths: they stay here.
    expect(alice.memory.items.get(note.id)!.paths).toEqual(['tests/**']);
    expect(onBob(note.uid!)).toMatchObject({ text: RULE, paths: null });
    // A change of the paths alone sends that server nothing.
    const before = sent(note.uid!).length;
    alice.memory.items.update(note.id, { paths: ['tests/', 'src/db/*.ts'] }, 'edit', 'user');
    await flush();
    expect(sent(note.uid!)).toHaveLength(before);
    expect(alice.sync.pending().count).toBe(0);
    expect(alice.memory.items.get(note.id)!.paths).toEqual(['tests/', 'src/db/*.ts']);
    // The server learns the feature: the next sync sends the paths it has not got.
    fake.noNotePaths = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    await flush();
    expect(stored(note.uid!)?.data.paths).toEqual(['tests/', 'src/db/*.ts']);
    expect(sent(note.uid!).at(-1)!.patch).toEqual({ paths: ['tests/', 'src/db/*.ts'] });
    expect(onBob(note.uid!)?.paths).toEqual(['tests/', 'src/db/*.ts']);
    // Once there, nothing more goes.
    const after = sent(note.uid!).length;
    await alice.sync.sync();
    expect(sent(note.uid!)).toHaveLength(after);
  });

  it('a rule dated in the future is dated when the server got it, so it comes in its turn', async () => {
    const early = rule(['tests/**']);
    // Alice's computer says any date it likes.
    const FUTURE = 9e15;
    alice.memory.db.prepare('UPDATE items SET created = ? WHERE id = ?').run(FUTURE, early.id);
    await flush();
    const record = stored(early.uid!)!;
    if (server.fake) expect(record.data.learned).toBe(FUTURE);
    const theirs = onBob(early.uid!)!;
    expect(theirs.created).toBe(record.created);
    expect(theirs.created).toBeLessThanOrEqual(Date.now());
    // A later rule comes before it: rules are read newest first, up to a limit.
    await new Promise((r) => setTimeout(r, 5));
    const later = alice.memory.remember('Name each test after the behaviour.', {
      cwd: repo,
      type: 'convention',
      paths: ['tests/**'],
    });
    await flush();
    expect(bob.memory.items.placed([theirs.project!], 'convention').map((i) => i.uid)).toEqual([
      later.uid,
      early.uid,
    ]);
    // A copy with such a date from before 0.34 is put right when the note changes.
    bob.memory.db.prepare('UPDATE items SET created = ? WHERE uid = ?').run(FUTURE, early.uid!);
    alice.memory.items.update(early.id, { type: 'lesson' }, 'edit', 'user');
    await flush();
    expect(onBob(early.uid!)).toMatchObject({ type: 'lesson', created: record.created });
    // A note from before it was shared keeps its own, earlier date.
    alice.memory.db.prepare('UPDATE items SET created = 5 WHERE id = ?').run(later.id);
    alice.memory.items.update(later.id, { type: 'lesson' }, 'edit', 'user');
    await flush();
    expect(onBob(later.uid!)!.created).toBe(5);
  });

  it('the handbook route refuses a bad list of paths in words, and adds nothing', () => {
    const add = (paths: unknown) => () =>
      alice.route('/team/handbook/add', { text: RULE, cwd: repo, paths });
    expect(add(['/etc/**'])).toThrow(/not inside the repository/);
    expect(add('tests/**')).toThrow(/as a list/);
    expect(add(['tests/**', 'tests/**'])).toThrow(/there twice/);
    expect(alice.memory.items.list({ query: 'Reset the database' })).toEqual([]);
  });
});
