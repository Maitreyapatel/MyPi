import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { noteUse, noteUseSent, reachNote, recordCitations, withRuleUse } from '@mypi/memory';
import { ruleUseLine, type NoteUseBody } from '@mypi/shared';
import { shareUse, USE_EVERY, useCounts } from '@mypi/team';
import { startBackend, type Backend } from '../helpers/backend.js';
import type { FakeTeamServer } from '../helpers/fake-team-server.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.34 (STEP2 R9, R13): how often team rules reach and help agents, as totals. Each computer sends
// its own counts for shared notes, by uid, at most once an hour and only what changed, where the
// server offers `note-use`. The server answers with sums only, which show on a rule's row.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend & { fake?: FakeTeamServer };
let alice: Awaited<ReturnType<typeof teamPerson>>;
let bob: Awaited<ReturnType<typeof teamPerson>>;
let repo: string;
/** The time of the next pass: an hour after the one before, so each is due. */
let clock: number;
const pass = (p: typeof alice) => shareUse(p.sync, (clock += USE_EVERY));
/** Send what waits now, then pull, both ways. */
const flush = async () => {
  await new Promise((r) => setTimeout(r, 50));
  for (const p of [alice, bob]) p.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  for (const p of [alice, bob, alice, bob]) {
    await p.sync.push();
    await p.sync.pull();
  }
};
/** The counts the stand-in server took, call by call, from now on. */
const calls = () =>
  (server.fake?.seen ?? [])
    .filter((s) => s.method === 'POST' && s.path === 'notes/use')
    .map((s) => (s.body as unknown as NoteUseBody).counts);
const reads = () =>
  (server.fake?.seen ?? []).filter((s) => s.method === 'GET' && s.path.endsWith('/notes/use'));
const forget = () => {
  if (server.fake) server.fake.seen.length = 0;
};
const rule = (text: string) => {
  const note = alice.memory.remember(text, { cwd: repo, kind: 'project', type: 'convention' });
  return note;
};
/** The agent of one session was given the note, and cited it `cited` times. */
const used = (p: typeof alice, id: number, session: string, cited = 0) => {
  reachNote(p.memory.db, session, id, 'edit');
  for (let i = 0; i < cited; i++) recordCitations(p.memory.db, session, [`m:${id}`]);
};
const onBob = (uid: string) =>
  bob.memory.items.list({ kind: 'project', limit: 1000 }).find((i) => i.uid === uid)!;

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
  // Each computer's first pass with a team project, now: any other sync within the hour makes
  // none, so only the passes a test makes (an hour apart, by `clock`) send or read.
  for (const p of [alice, bob]) await p.sync.sync();
  clock = Date.now();
});
afterEach(async () => {
  for (const p of [alice, bob]) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe("a team rule's counts, as totals (note-use)", () => {
  it('sends one call with the right counts, none while they stay, then only the note that changed', async (ctx) => {
    if (!server.fake) return ctx.skip();
    const one = rule('Reset the database for each test file.');
    const two = rule('Name each test after the behaviour.');
    const untouched = rule('Keep fixtures small.');
    await flush();
    expect(alice.sync.features.has('note-use')).toBe(true);
    used(alice, one.id, 'claude:s1', 2);
    used(alice, one.id, 'codex:s2');
    used(alice, two.id, 'claude:s1');
    forget();
    expect(await pass(alice)).toMatchObject({ sent: 2 });
    // Reached counts sessions; cited is the count the memory keeps. A note with none goes not.
    expect(calls()).toEqual([
      [
        { uid: one.uid, reached: 2, cited: 2 },
        { uid: two.uid, reached: 1, cited: 0 },
      ],
    ]);
    expect(noteUseSent(alice.memory.db, untouched.uid!)).toBeNull();
    expect(noteUseSent(alice.memory.db, one.uid!)).toMatchObject({ reached: 2, cited: 2 });
    // Within the hour nothing goes, whatever changed.
    used(alice, two.id, 'claude:s3');
    forget();
    expect(await shareUse(alice.sync, clock + USE_EVERY / 2)).toBeNull();
    expect(calls()).toEqual([]);
    // An hour on: only the note that changed goes.
    forget();
    expect(await pass(alice)).toMatchObject({ sent: 1 });
    expect(calls()).toEqual([[{ uid: two.uid, reached: 2, cited: 0 }]]);
    // Again, with nothing new: no call with counts.
    forget();
    expect(await pass(alice)).toMatchObject({ sent: 0 });
    expect(calls()).toEqual([]);
    // The server keeps the latest from this computer, never an increase.
    const held = server.fake.noteUse.get(
      [...server.fake.people.values()].find((p) => p.name === 'Alice')!.token,
    );
    expect(Object.fromEntries(held!)).toEqual({
      [one.uid!]: { reached: 2, cited: 2 },
      [two.uid!]: { reached: 2, cited: 0 },
    });
  });

  it('with the setting off sends no counts, and the team’s sums still come', async (ctx) => {
    if (!server.fake) return ctx.skip();
    const note = rule('Reset the database for each test file.');
    await flush();
    used(alice, note.id, 'claude:s1', 1);
    // Bob's computer counts it too, and a reviewer said it again once.
    const theirs = onBob(note.uid!);
    used(bob, theirs.id, 'claude:b1', 3);
    used(bob, theirs.id, 'claude:b2');
    server.fake.saidAgain.set(note.uid!, 1);
    alice.memory.updateSettings({ teamShareUse: false } as never);
    expect(await pass(bob)).toMatchObject({ sent: 1 });
    forget();
    expect(await pass(alice)).toMatchObject({ sent: 0 });
    expect(calls()).toEqual([]);
    expect(noteUseSent(alice.memory.db, note.uid!)).toBeNull();
    // It read the sums with a call that sends nothing: Bob's counts and the "said again".
    expect(reads().map((r) => r.body)).toEqual([{}]);
    expect(noteUse(alice.memory.db, note.uid!)).toMatchObject({ reached: 2, cited: 3, again: 1 });
    // On again: its own counts go, and the sums take them in.
    alice.memory.updateSettings({ teamShareUse: true } as never);
    forget();
    expect(await pass(alice)).toMatchObject({ sent: 1 });
    expect(calls()).toEqual([[{ uid: note.uid, reached: 1, cited: 1 }]]);
    // The sums came with the counts: no read for that project.
    expect(reads()).toEqual([]);
    expect(noteUse(alice.memory.db, note.uid!)).toMatchObject({ reached: 3, cited: 4, again: 1 });
  });

  it('never sends a note kept from the team, one kept to your own computers, or one about you', async (ctx) => {
    if (!server.fake) return ctx.skip();
    const shared = rule('Reset the database for each test file.');
    const here = rule('Use the old flag on staging.');
    const mine = rule('Run the slow tests before lunch.');
    const about = alice.memory.remember('Alice prefers short answers.', {
      cwd: repo,
      kind: 'profile',
    });
    await flush();
    await alice.route('/memory/here', { id: here.id });
    await alice.route('/memory/private', { id: mine.id });
    await flush();
    for (const note of [shared, here, mine, about]) used(alice, note.id, 'claude:s1', 1);
    expect(useCounts(alice.sync).map((c) => c.uid)).toEqual([shared.uid]);
    forget();
    await pass(alice);
    const sent = calls().flat();
    expect(sent.map((c) => c.uid)).toEqual([shared.uid]);
    for (const note of [here, mine, about])
      expect(JSON.stringify(server.fake.seen)).not.toContain(note.uid!);
  });

  it('calls nothing on a server without note-use', async (ctx) => {
    const fake = server.fake;
    if (!fake) return ctx.skip();
    fake.noNoteUse = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    expect(alice.sync.features.has('note-use')).toBe(false);
    const note = rule('Reset the database for each test file.');
    await flush();
    used(alice, note.id, 'claude:s1', 1);
    forget();
    expect(await pass(alice)).toBeNull();
    expect(fake.seen.filter((s) => s.path.includes('notes/use'))).toEqual([]);
    // Nothing was marked sent: once offered, the counts go.
    fake.noNoteUse = false;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    forget();
    expect(await pass(alice)).toMatchObject({ sent: 1 });
    expect(calls()).toEqual([[{ uid: note.uid, reached: 1, cited: 1 }]]);
  });

  it('the sums arrive and show on the rule’s row; before any, its own counts say "on this computer"', async () => {
    const note = rule('Reset the database for each test file.');
    const plain = alice.memory.remember('The API listens on port 8080.', {
      cwd: repo,
      kind: 'project',
      type: 'fact',
    });
    await flush();
    const row = (id: number) => withRuleUse(alice.memory.db, [alice.memory.items.require(id)])[0]!;
    // Nothing counted yet: no line.
    expect(row(note.id).use).toBeNull();
    used(alice, note.id, 'claude:s1', 1);
    expect(row(note.id).use).toEqual({ reached: 1, cited: 1, again: null, here: true });
    expect(ruleUseLine(row(note.id).use)).toBe('Reached 1 · Cited 1 on this computer');
    // Only a team rule has the line.
    used(alice, plain.id, 'claude:s1', 1);
    expect(row(plain.id).use).toBeUndefined();
    // Bob's computer sends its counts too; then Alice's pass brings the sums.
    used(bob, onBob(note.uid!).id, 'claude:b1', 2);
    server.fake?.saidAgain.set(note.uid!, 1);
    await pass(bob);
    await pass(alice);
    expect(row(note.id).use).toEqual({
      reached: 2,
      cited: 3,
      again: server.fake ? 1 : 0,
      here: false,
    });
    if (server.fake)
      expect(ruleUseLine(row(note.id).use)).toBe('Reached 2 · Cited 3 · Said again 1');
    // Bob reads the same sums: nothing about who counted what.
    await pass(bob);
    const there = withRuleUse(bob.memory.db, [onBob(note.uid!)])[0]!;
    expect(there.use).toMatchObject({ reached: 2, cited: 3, here: false });
  });
});
