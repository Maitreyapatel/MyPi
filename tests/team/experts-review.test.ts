// Experts on all your computers (0.39, ADR 0016): what two reviews of Ann's desk and laptop found, each as the shortest
// story that showed it. A clock ahead (`skew`) says which choice is newer, so no test waits.
import { afterEach, expect, it } from 'vitest';
import {
  changeExpert,
  expertParts,
  listExperts,
  moveNote,
  proposeExperts,
  type Row,
} from '@mypi/memory';
import { comesAlong, getMeta } from '@mypi/shared';
import {
  addNote,
  agentText,
  as,
  db,
  idThere,
  madeHere,
  receivedHere,
  syncs,
  uidOf,
  world,
  writeTopic,
  type Box,
} from '../helpers/expert-world.js';

let w: Awaited<ReturnType<typeof world>> | null = null;
afterEach(async () => {
  await w?.ann.close();
  w = null;
});
/** An expert on the desk of three or more notes from two sessions, proposed and synced to the laptop. */
async function deskExpert(notes = 3, name = 'Area one') {
  w = await world();
  const { desk, lap } = w;
  const ids = Array.from({ length: notes }, (_, i) => addNote(desk, i === 0 ? 0 : 1));
  const topic = writeTopic(desk, ids, name);
  expect(proposeExperts(db(desk))).toBe(1);
  const id = listExperts(db(desk))[0]!.id;
  await syncs(desk, lap, desk, lap);
  const uid = String((db(desk).prepare('SELECT uid FROM experts WHERE id = ?').get(id) as Row).uid);
  expect(receivedHere(lap).get(uid)).toBeTruthy();
  return { ...w, ids, topic, id, uid };
}
const record = (uid: string) =>
  w!.ann.server.records().find((x) => x.kind === 'expert' && x.uid === uid);
const choose = (b: Box, id: number, change: Parameters<typeof changeExpert>[2]) =>
  as(b, () => changeExpert(db(b), id, change));
const markerOf = (b: Box, id: number) =>
  String((db(b).prepare('SELECT text FROM items WHERE id = ?').get(id) as Row).text).match(
    /w\d+x/,
  )![0];

it('a note kept from teams but to all your computers leaves its expert on the laptop', async () => {
  const { desk, lap, ids, id, uid } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap);
  await desk.c.route('/memory/private', { id: ids[0] });
  await syncs(desk, lap, desk, lap);
  expect(receivedHere(lap).get(uid)?.state).toBe('used');
});

it('after a note of its summary is forgotten, choices on the desk still reach the laptop', async () => {
  const { desk, lap, ids, id, uid } = await deskExpert(4);
  desk.c.memory.items.forget(ids[3]!, 'user');
  await syncs(desk, lap, desk, lap);
  expect(expertParts(db(desk), id)).toBeTruthy();
  await choose(desk, id, { state: 'used', name: 'Release steps' });
  await syncs(desk, lap, desk, lap);
  const [on, there] = [madeHere(desk).get(uid)!, receivedHere(lap).get(uid)!];
  expect([there.state, there.name]).toEqual([on.state, on.name]);
});

it('a newer choice on the desk, made before it syncs, beats an older one from the laptop', async () => {
  const { desk, lap, uid, id } = await deskExpert();
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'aside' });
  await syncs(lap);
  desk.skew = 5_000;
  await choose(desk, id, { state: 'used', name: 'Release steps' });
  await syncs(desk, lap, desk, lap);
  expect(madeHere(desk).get(uid)!.state).toBe('used');
  expect(receivedHere(lap).get(uid)!.state).toBe('used');
});

it('the desk stamps its choice when it is made, not when it syncs', async () => {
  const { desk, lap, uid, id } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  lap.skew = 5_000;
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'aside' });
  await syncs(desk, lap, desk, lap);
  expect(madeHere(desk).get(uid)!.state).toBe('aside');
  expect(receivedHere(lap).get(uid)!.state).toBe('aside');
});

it('two choices stamped alike, after a clock ahead was set right, still end the same on both', async () => {
  const { desk, lap, uid, id } = await deskExpert();
  desk.skew = 600_000;
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap);
  desk.skew = 0;
  await choose(desk, id, { name: 'Desk name' });
  await choose(lap, receivedHere(lap).get(uid)!.id, { name: 'Laptop name' });
  await syncs(desk, lap, desk, lap, desk, lap);
  expect(receivedHere(lap).get(uid)!.name).toBe(madeHere(desk).get(uid)!.name);
});

it('a topic named from a note kept here keeps that name here, also after the note left the topic', async () => {
  const { desk, lap, ids, topic, uid } = await deskExpert(4);
  const marker = markerOf(desk, ids[3]!);
  await desk.c.route('/memory/here', { id: ids[3] });
  db(desk).prepare('UPDATE topics SET name = ? WHERE id = ?').run(`About ${marker}`, topic);
  await syncs(desk, lap);
  expect(JSON.stringify(record(uid) ?? {})).not.toContain(marker);
  moveNote(db(desk), desk.c.memory.items, ids[3]!, null);
  writeTopic(desk, ids.slice(0, 3), `About ${marker}`, topic);
  await syncs(desk, lap);
  expect(JSON.stringify(record(uid) ?? {})).not.toContain(marker);
  expect(JSON.stringify([...receivedHere(lap).values()])).not.toContain(marker);
  // Nor in the names of topics each computer gives the server (0.38.2 sent this one).
  const { server } = w!.ann;
  const projects = new Set(server.records().map((r) => String(r.project)));
  const names = w!.ann
    .tokens()
    .flatMap((token) => [...projects].map((p) => server.topics?.(token, p) ?? {}));
  expect(JSON.stringify(names)).not.toContain(marker);
});

it('an @name made from a topic name of a note kept here stays here', async () => {
  const { desk, lap, ids, topic, id, uid } = await deskExpert(4);
  const marker = markerOf(desk, ids[3]!);
  db(desk).prepare('UPDATE topics SET name = ? WHERE id = ?').run(`About ${marker}`, topic);
  await choose(desk, id, { state: 'used' });
  expect(madeHere(desk).get(uid)?.slug ?? listExperts(db(desk))[0]!.slug).toBe(`about-${marker}`);
  // The topic is named anew; the note is kept here and leaves the topic; the summary is written again.
  db(desk).prepare('UPDATE topics SET name = ? WHERE id = ?').run('Release steps', topic);
  await desk.c.route('/memory/here', { id: ids[3] });
  moveNote(db(desk), desk.c.memory.items, ids[3]!, null);
  writeTopic(desk, ids.slice(0, 3), 'Release steps', topic);
  await syncs(desk, lap, desk, lap);
  expect(JSON.stringify(record(uid) ?? {})).not.toContain(marker);
  expect(JSON.stringify(db(lap).prepare('SELECT data FROM expert_records').all())).not.toContain(
    marker,
  );
  // The desk's page says it stays there.
  expect(listExperts(db(desk)).find((e) => e.id === id)?.here).toBe(true);
});

it('a note the laptop corrects hides the summary from agents there at once', async () => {
  const { desk, lap, ids, id } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap);
  const there = idThere(lap, uidOf(desk, ids[0]!));
  lap.c.memory.items.update(there, { text: 'Rule corrected: never from main' }, 'edit', 'user');
  await syncs(lap);
  const e = listExperts(db(lap)).find((x) => x.received)!;
  expect(agentText(lap, e)).not.toMatch(/S\d+q covers/);
});

it('a yes on the laptop waits for a name agents may read, as on the desk', async () => {
  const { desk, lap, ids, uid, id } = await deskExpert();
  const note = uidOf(desk, ids[0]!);
  db(desk).prepare('UPDATE items SET held = 1 WHERE id = ?').run(ids[0]!);
  db(lap).prepare('UPDATE items SET held = 1 WHERE uid = ?').run(note);
  await syncs(desk, lap);
  const theirs = receivedHere(lap).get(uid)!;
  await choose(lap, theirs.id, { state: 'used' });
  const lapE = listExperts(db(lap)).find((x) => x.id === theirs.id)!;
  const deskE = await choose(desk, id, { state: 'used' });
  expect(!!lapE.unnamed).toBe(!!deskE.unnamed);
});

it('the same new name given to two experts, one on each computer, names the same one on both', async () => {
  w = await world();
  const { desk, lap } = w;
  for (const name of ['Area one', 'Area two'])
    writeTopic(desk, [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)], name);
  expect(proposeExperts(db(desk))).toBe(2);
  await syncs(desk, lap, desk, lap);
  const [x, y] = [...madeHere(desk).entries()].sort((a, b) => a[1].id - b[1].id);
  await choose(desk, y![1].id, { state: 'used', name: 'Foo' });
  lap.skew = 5_000;
  await choose(lap, receivedHere(lap).get(x![0])!.id, { state: 'used', name: 'Foo' });
  await syncs(desk, lap, desk, lap, desk, lap);
  const slugs = (m: Map<string, { slug: string }>) =>
    Object.fromEntries([...m].map(([uid, e]) => [uid === x![0] ? 'X' : 'Y', e.slug]));
  expect(slugs(receivedHere(lap))).toEqual(slugs(madeHere(desk)));
});

it('an expert on all your computers takes its @name before one on this computer only', async () => {
  w = await world();
  const { desk, lap } = w;
  writeTopic(lap, [addNote(lap, 0), addNote(lap, 1), addNote(lap, 1)], 'Area one');
  expect(proposeExperts(db(lap))).toBe(1);
  await syncs(lap, desk, lap, desk);
  // The desk has its own "Area one", kept here, whose uid sorts first.
  const kept = [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)];
  writeTopic(desk, kept, 'Area one');
  await desk.c.route('/memory/here', { id: kept[0] });
  expect(proposeExperts(db(desk))).toBe(1);
  db(desk).prepare("UPDATE experts SET uid = 'x_0000000000000000' WHERE uid IS NOT NULL").run();
  await syncs(desk, lap, desk, lap);
  const [shared] = [...madeHere(lap).entries()];
  expect(receivedHere(desk).get(shared![0])?.slug).toBe(shared![1].slug);
});

it('the laptop checks every note of a topic over 300 before its agents read the summary', async () => {
  w = await world();
  const { desk, lap } = w;
  const ids = Array.from({ length: 305 }, (_, i) => addNote(desk, i === 0 ? 0 : 1));
  writeTopic(desk, ids, 'Big area');
  expect(proposeExperts(db(desk))).toBe(1);
  await choose(desk, listExperts(db(desk))[0]!.id, { state: 'used' });
  await syncs(desk, lap, desk, lap);
  const last = String(
    (
      db(desk)
        .prepare(
          'SELECT uid FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY uid DESC LIMIT 1',
        )
        .get(JSON.stringify(ids)) as Row
    ).uid,
  );
  lap.c.memory.items.forget(idThere(lap, last), 'user');
  const e = listExperts(db(lap)).find((x) => x.received)!;
  expect(agentText(lap, e)).not.toMatch(/S\d+q covers/);
});

it('renamed on the laptop, then on the desk: the @name is the same on both, and a yes keeps the newer', async () => {
  const { desk, lap, uid, id } = await deskExpert();
  await choose(lap, receivedHere(lap).get(uid)!.id, { name: 'First name' });
  await syncs(lap, desk);
  desk.skew = 5_000;
  await choose(desk, id, { name: 'Second name' });
  await syncs(desk, lap, desk, lap);
  expect(receivedHere(lap).get(uid)!.slug).toBe(madeHere(desk).get(uid)!.slug);
  lap.skew = 10_000;
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'used' });
  await syncs(lap, desk, lap);
  expect(madeHere(desk).get(uid)!.slug).toBe('second-name');
});

it('an expert in use whose topic went comes along on neither computer', async () => {
  const { desk, lap, id, topic } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap);
  db(desk).prepare('UPDATE topics SET archived = ? WHERE id = ?').run(Date.now(), topic);
  await syncs(desk, lap, desk, lap);
  const deskE = listExperts(db(desk)).find((e) => e.id === id)!;
  const lapE = listExperts(db(lap)).find((e) => e.received)!;
  expect(comesAlong(lapE)).toBe(comesAlong(deskE));
});

it('an expert the server refuses is not sent again until it changes', async () => {
  const { desk, lap } = await deskExpert();
  db(desk).prepare('UPDATE projects SET label = ? WHERE id = ?').run('x'.repeat(201), desk.scope());
  await choose(desk, listExperts(db(desk))[0]!.id, { state: 'used' });
  await syncs(desk, lap, desk, lap);
  const before = desk.expertOps;
  await syncs(desk, desk, desk);
  expect(desk.expertOps - before).toBe(0);
});

it('with cloud me off, an expert whose note is kept here later still leaves the server', async () => {
  const { desk, lap, ids, id } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap);
  desk.c.memory.updateSettings({ cloudSyncMe: false } as never);
  await desk.c.route('/memory/here', { id: ids[0] });
  await syncs(desk, lap, desk, lap);
  expect(w!.ann.server.records().filter((r) => r.kind === 'expert' && !r.deleted)).toEqual([]);
  expect(receivedHere(lap).size).toBe(0);
});

it('a topic merge never sends the name of a topic that has words of a note kept here', async () => {
  w = await world();
  const { desk, lap } = w;
  const kept = [
    addNote(desk, 0, 'Zorblax vault rotates on Fridays'),
    addNote(desk, 1),
    addNote(desk, 1),
  ];
  const from = writeTopic(desk, kept, 'Zorblax vault rotation');
  await desk.c.route('/memory/here', { id: kept[0] });
  const into = writeTopic(desk, [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)], 'Releases');
  expect(proposeExperts(db(desk))).toBe(2);
  await syncs(desk, lap);
  // The topic maker merges the first topic into the second.
  db(desk).prepare('UPDATE topics SET archived = 1, merged_into = ? WHERE id = ?').run(into, from);
  db(desk).prepare('UPDATE items SET topic = ? WHERE topic = ?').run(into, from);
  proposeExperts(db(desk));
  await syncs(desk, lap, desk, lap);
  expect(JSON.stringify(w.ann.server.records())).not.toContain('Zorblax');
  expect(JSON.stringify(db(lap).prepare('SELECT data FROM expert_records').all())).not.toContain(
    'Zorblax',
  );
});

it('an expert taken back leaves no words on the laptop’s disk', async () => {
  const { desk, lap, ids, id } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap);
  await desk.c.route('/memory/here', { id: ids[0] });
  await syncs(desk, lap, desk, lap);
  expect(db(lap).prepare('SELECT deleted, data FROM expert_records').all()).toEqual([
    { deleted: 1, data: '{}' },
  ]);
});

it('a reason never names an expert that stays here, whichever way two topics merge', async () => {
  for (const into of ['kept', 'open'] as const) {
    w = await world();
    const { desk, lap } = w;
    const kept = [
      addNote(desk, 0, 'Zorblax vault rotates on Fridays'),
      addNote(desk, 1),
      addNote(desk, 1),
    ];
    const zorblax = writeTopic(desk, kept, 'Zorblax vault rotation');
    await desk.c.route('/memory/here', { id: kept[0] });
    const releases = writeTopic(
      desk,
      [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)],
      'Releases',
    );
    expect(proposeExperts(db(desk))).toBe(2);
    // The older expert keeps its topic when two meet.
    db(desk)
      .prepare('UPDATE experts SET created = 1 WHERE topic = ?')
      .run(into === 'kept' ? zorblax : releases);
    db(desk)
      .prepare('UPDATE experts SET created = 2 WHERE topic = ?')
      .run(into === 'kept' ? releases : zorblax);
    if (into === 'open') {
      const x = listExperts(db(desk)).find((e) => e.topic === zorblax)!;
      await choose(desk, x.id, { state: 'aside' });
    }
    await syncs(desk, lap, desk, lap);
    const [from, to] = into === 'kept' ? [releases, zorblax] : [zorblax, releases];
    db(desk).prepare('UPDATE topics SET archived = 1, merged_into = ? WHERE id = ?').run(to, from);
    db(desk).prepare('UPDATE items SET topic = ? WHERE topic = ?').run(to, from);
    proposeExperts(db(desk));
    await syncs(desk, lap, desk, lap);
    // On the desk its person still reads which one; nothing else does.
    expect(JSON.stringify(listExperts(db(desk)).map((e) => e.reason))).toMatch(/zorblax/i);
    expect(JSON.stringify(w.ann.server.records()), into).not.toMatch(/zorblax/i);
    expect(
      JSON.stringify(db(lap).prepare('SELECT data FROM expert_records').all()),
      into,
    ).not.toMatch(/zorblax/i);
    await w.ann.close();
    w = null;
  }
});

it('an expert that rests on a note held back for a secret stays here, with no trace of that note', async () => {
  w = await world();
  const { desk, lap } = w;
  const ids = [
    addNote(desk, 0, 'The staging box: password is hunter2hunter2'),
    addNote(desk, 1, 'Staging deploys at noon'),
    addNote(desk, 1, 'Staging runs node 24'),
  ];
  await syncs(desk, lap);
  const secret = db(desk).prepare('SELECT share, uid FROM items WHERE id = ?').get(ids[0]!) as Row;
  expect(secret.share).toBe('blocked');
  writeTopic(desk, ids, 'Staging box');
  expect(proposeExperts(db(desk))).toBe(1);
  await syncs(desk, lap, desk, lap);
  expect(listExperts(db(desk))[0]!.here).toBe(true);
  expect(JSON.stringify(w.ann.server.records())).not.toContain(String(secret.uid));
  expect(receivedHere(lap).size).toBe(0);
});

it('a reason never names an expert that stays for a secret in its name', async () => {
  w = await world();
  const { desk, lap } = w;
  const stays = writeTopic(
    desk,
    [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)],
    'Staging password: hunter2hunter2',
  );
  const releases = writeTopic(
    desk,
    [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)],
    'Releases',
  );
  expect(proposeExperts(db(desk))).toBe(2);
  db(desk).prepare('UPDATE experts SET created = 1 WHERE topic = ?').run(stays);
  db(desk).prepare('UPDATE experts SET created = 2 WHERE topic = ?').run(releases);
  await syncs(desk, lap, desk, lap);
  db(desk)
    .prepare('UPDATE topics SET archived = 1, merged_into = ? WHERE id = ?')
    .run(stays, releases);
  db(desk).prepare('UPDATE items SET topic = ? WHERE topic = ?').run(stays, releases);
  proposeExperts(db(desk));
  await syncs(desk, lap, desk, lap);
  expect(JSON.stringify(w.ann.server.records())).not.toMatch(/hunter2/);
  expect(JSON.stringify(db(lap).prepare('SELECT data FROM expert_records').all())).not.toMatch(
    /hunter2/,
  );
});

it('an expert waits for the server to try a team note for secrets: no trace goes before', async () => {
  w = await world();
  const { desk, lap } = w;
  // A note that no server has tried yet, as a team's note in its 10 minutes.
  const ids = [
    addNote(desk, 0, 'The staging box: password is hunter2hunter2'),
    addNote(desk, 1, 'Staging deploys at noon'),
    addNote(desk, 1, 'Staging runs node 24'),
  ];
  db(desk).prepare("UPDATE items SET share = 'pending' WHERE id = ?").run(ids[0]!);
  db(desk).prepare("DELETE FROM team_outbox WHERE kind = 'note'").run();
  writeTopic(desk, ids, 'Staging box');
  expect(proposeExperts(db(desk))).toBe(1);
  db(desk).prepare("DELETE FROM team_outbox WHERE kind = 'note'").run();
  expect(listExperts(db(desk))[0]!.here).toBe(true);
  await syncs(desk, lap, desk, lap);
  const uid = uidOf(desk, ids[0]!);
  expect(JSON.stringify(w.ann.server.records().filter((r) => r.kind === 'expert'))).not.toContain(
    uid,
  );
  expect(receivedHere(lap).size).toBe(0);
});

// It switches the stand-in's experts off; a real server's suite has nothing to check here.
it.skipIf(!!process.env.MYPI_TEST_BACKEND)(
  'a server that keeps no experts gets none, not even a take-back, until it keeps them again',
  async () => {
    const { desk, lap, ids, id, uid } = await deskExpert();
    await choose(desk, id, { state: 'used' });
    await syncs(desk, lap);
    // MyPi Cloud goes back to a release before experts; the desk hears of it.
    w!.ann.server.fake!.noExperts = true;
    desk.c.sync.features.delete('experts');
    await desk.c.route('/memory/here', { id: ids[0] });
    const before = desk.expertOps;
    await syncs(desk, desk, desk);
    expect(desk.expertOps - before).toBe(0);
    expect(desk.c.logged.filter((l) => /expert/.test(l))).toEqual([]);
    // Forward again: the take-back goes.
    w!.ann.server.fake!.noExperts = false;
    desk.c.sync.features.add('experts');
    await syncs(desk, lap);
    expect(record(uid)?.deleted).toBe(true);
    expect(receivedHere(lap).size).toBe(0);
  },
);

it('learns that its server keeps experts from now on, with the daily look at it, without a new start', async () => {
  w = await world();
  const { desk } = w;
  desk.c.sync.features.delete('experts');
  // A day later.
  (desk.c.sync as unknown as { releaseAt: number }).releaseAt = 0;
  await desk.c.sync.checkRelease();
  expect(desk.c.sync.features.has('experts')).toBe(true);
});

it('a secret corrected before it went keeps its expert here no longer', async () => {
  w = await world();
  const { desk, lap } = w;
  const ids = [
    addNote(desk, 0, 'The staging box: password is hunter2hunter2'),
    addNote(desk, 1, 'Staging deploys at noon'),
    addNote(desk, 1, 'Staging runs node 24'),
  ];
  db(desk).prepare("UPDATE items SET share = 'pending' WHERE id = ?").run(ids[0]!);
  const topic = writeTopic(desk, ids, 'Staging box');
  expect(proposeExperts(db(desk))).toBe(1);
  // Only the secret one waits, as a team's note does in its 10 minutes.
  db(desk)
    .prepare(
      "DELETE FROM team_outbox WHERE kind = 'note' AND uid = (SELECT uid FROM items WHERE id = ?)",
    )
    .run(ids[0]!);
  expect(listExperts(db(desk))[0]!.here).toBe(true);
  // The person takes the secret out before the note went; MyPi writes the topic again from the new words.
  const fixed = desk.c.memory.items.supersede(
    ids[0]!,
    'The staging box takes its password from the vault',
    'user',
  ).id;
  db(desk).prepare('UPDATE items SET topic = ? WHERE id = ?').run(topic, fixed);
  writeTopic(desk, [fixed, ids[1]!, ids[2]!], 'Staging box', topic);
  expect(listExperts(db(desk))[0]!.here).toBeUndefined();
  await syncs(desk, lap, desk, lap);
  expect(receivedHere(lap).size).toBe(1);
  expect(JSON.stringify(w.ann.server.records())).not.toMatch(/hunter2/);
});

it('after `cloud on` said again, an expert kept here since still leaves the server and the laptop', async () => {
  const { desk, lap, ids, id, uid } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  // The desk syncs on, so it has pulled its own record too: nothing brings its copy back.
  await syncs(desk, lap, desk, desk);
  const copy = () =>
    db(desk).prepare("SELECT 1 FROM team_records WHERE kind = 'expert' AND uid = ?").get(uid);
  expect(copy()).toBeTruthy();
  // A note kept here, then the person says again that the project syncs, as the real try did.
  await desk.c.route('/memory/here', { id: ids[0] });
  db(desk).prepare("DELETE FROM team_outbox WHERE kind = 'expert'").run();
  await desk.c.route('/cloud/on', { cwd: desk.folder });
  // This computer let go of its copy of the record: the moment that matters.
  expect(copy()).toBeFalsy();
  await syncs(desk, lap, desk, lap);
  expect(record(uid)?.deleted).toBe(true);
  expect(receivedHere(lap).size).toBe(0);
  // And nothing goes again.
  const before = desk.expertOps;
  await syncs(desk, desk);
  expect(desk.expertOps - before).toBe(0);
});

it('a note kept here takes its expert back in the same push, not with the next full sync', async () => {
  const { desk, ids, uid } = await deskExpert();
  await desk.c.route('/memory/here', { id: ids[0] });
  expect(
    db(desk).prepare("SELECT 1 FROM team_outbox WHERE kind = 'expert' AND uid = ?").get(uid),
  ).toBeTruthy();
  await desk.c.sync.push();
  expect(record(uid)?.deleted).toBe(true);
});

it('an expert of a large topic, its summary read from all its notes, fits the server and reaches the laptop', async () => {
  w = await world();
  const { desk, lap } = w;
  const ids = Array.from({ length: 230 }, (_, i) => addNote(desk, i % 2));
  writeTopic(desk, ids, 'Large area');
  expect(proposeExperts(db(desk))).toBe(1);
  await syncs(desk, lap, desk, lap);
  const sent = w.ann.server.records().find((r) => r.kind === 'expert')!;
  expect((sent.data.read as string[]).length).toBe(230);
  expect(JSON.stringify(sent.data).length).toBeGreaterThan(12_000);
  expect(receivedHere(lap).size).toBe(1);
  expect(desk.c.logged.filter((l) => /too large/.test(l))).toEqual([]);
});

it('a choice that puts back what your computers have counts from when it was made', async () => {
  const { desk, lap, uid, id } = await deskExpert();
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap, desk, lap);
  const said = madeHere(desk).get(uid)!.name;
  // The laptop names it, and does not sync yet.
  await choose(lap, receivedHere(lap).get(uid)!.id, { name: 'Laptop name' });
  // Later the desk names it, then gives it back the name it had.
  desk.skew = 5_000;
  await choose(desk, id, { name: 'Desk name' });
  await choose(desk, id, { name: null });
  await syncs(lap, desk, lap, desk);
  expect(madeHere(desk).get(uid)!.name).toBe(said);
  expect(receivedHere(lap).get(uid)!.name).toBe(said);
});

it('a look at an expert does not move the time of a choice made before it', async () => {
  const { desk, lap, uid, id } = await deskExpert();
  // The desk takes it into use, and does not sync yet.
  await choose(desk, id, { state: 'used' });
  // Later the laptop sets it aside, and syncs.
  lap.skew = 5_000;
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'aside' });
  await syncs(lap);
  // Later still, the person looks at it on the desk.
  desk.skew = 10_000;
  await choose(desk, id, { seen: true });
  await syncs(desk, lap, desk, lap);
  expect(madeHere(desk).get(uid)!.state).toBe('aside');
  expect(receivedHere(lap).get(uid)!.state).toBe('aside');
});

it('a name without letters gets the same @name on both computers', async () => {
  w = await world();
  const { desk, lap } = w;
  // One kept to the desk first, so that the two computers count their experts differently.
  const kept = [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)];
  db(desk)
    .prepare("UPDATE items SET share = 'private', private_to = NULL WHERE id = ?")
    .run(kept[0]!);
  writeTopic(desk, kept, 'Kept area');
  writeTopic(desk, [addNote(desk, 0), addNote(desk, 1), addNote(desk, 1)], '— · —');
  expect(proposeExperts(db(desk))).toBe(2);
  await syncs(desk, lap, desk, lap);
  const [uid] = [...receivedHere(lap).keys()];
  expect(receivedHere(lap).size).toBe(1);
  expect(receivedHere(lap).get(uid!)!.slug).toBe(madeHere(desk).get(uid!)!.slug);
});

it('`cloud me on` says that experts go along where the server keeps them', async () => {
  w = await world();
  const { desk } = w;
  expect(await desk.c.route('/cloud/me', { on: true })).toMatchObject({ on: true, experts: true });
  desk.c.sync.features.delete('experts');
  expect(await desk.c.route('/cloud/me', { on: true })).toMatchObject({ on: true, experts: false });
});

it('`cloud on` said again on the laptop keeps its copies of the records: a choice there still goes', async () => {
  const { desk, lap, uid } = await deskExpert();
  await syncs(lap, lap);
  await lap.c.route('/cloud/on', { cwd: lap.folder });
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'aside' });
  await syncs(lap, desk, lap, desk);
  expect(record(uid)?.data.state).toBe('aside');
  expect(madeHere(desk).get(uid)!.state).toBe('aside');
  expect(getMeta<string[]>(db(lap), 'team.experts.unsure') ?? []).toEqual([]);
});

it('a note kept to all your computers, then to this one, takes its expert back at once', async () => {
  const { desk, ids, uid } = await deskExpert();
  await desk.c.route('/memory/private', { id: ids[0] });
  await syncs(desk);
  expect(record(uid)?.deleted).toBe(false);
  db(desk).prepare("DELETE FROM team_outbox WHERE kind = 'expert'").run();
  await desk.c.route('/memory/here', { id: ids[0] });
  expect(
    db(desk).prepare("SELECT 1 FROM team_outbox WHERE kind = 'expert' AND uid = ?").get(uid),
  ).toBeTruthy();
});

it('a state said again counts as a choice on the other computer too, as on the one that made it', async () => {
  const { desk, lap, id, uid } = await deskExpert();
  await choose(desk, id, { state: 'aside' });
  await syncs(desk);
  // Later the laptop, which has not heard, says "proposed" again.
  lap.skew = 5_000;
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'proposed' });
  await syncs(lap, desk, lap, desk);
  expect(madeHere(desk).get(uid)!.state).toBe('proposed');
  expect(receivedHere(lap).get(uid)!.state).toBe('proposed');
});

it('a name without letters, given at the yes, takes the @name from its record', async () => {
  const { desk, lap, id, uid } = await deskExpert();
  await choose(desk, id, { state: 'used', name: '🚀🚀' });
  await syncs(desk, lap);
  expect(madeHere(desk).get(uid)!.slug).toBe(`expert-${uid.slice(2, 8)}`);
  expect(receivedHere(lap).get(uid)!.slug).toBe(madeHere(desk).get(uid)!.slug);
});

it('a choice stamped by a clock two days ahead goes once that clock is right, and then no more', async () => {
  const { desk, lap, id, uid } = await deskExpert();
  desk.skew = 2 * 86_400_000;
  await choose(desk, id, { state: 'used' });
  await syncs(desk);
  desk.skew = 0;
  // The server refuses it once more and the desk stamps it anew; then it goes.
  await syncs(desk, desk);
  const before = desk.expertOps;
  await syncs(desk, desk);
  expect(desk.expertOps - before).toBe(0);
  expect(record(uid)?.data.state).toBe('used');
  await syncs(lap);
  expect(receivedHere(lap).get(uid)!.state).toBe('used');
});

it('a computer whose clock is days behind still makes its choices count', async () => {
  const { desk, lap, id, uid } = await deskExpert();
  desk.skew = -3 * 86_400_000;
  await choose(desk, id, { state: 'aside' });
  await syncs(desk, lap, desk, lap);
  expect(madeHere(desk).get(uid)!.state).toBe('aside');
  expect(receivedHere(lap).get(uid)!.state).toBe('aside');
  // And on the laptop, days behind too.
  lap.skew = -3 * 86_400_000;
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'used' });
  await syncs(lap, desk, lap, desk);
  expect(madeHere(desk).get(uid)!.state).toBe('used');
  expect(receivedHere(lap).get(uid)!.state).toBe('used');
});

it('after its clock ahead is set right, the laptop takes a later choice from the desk', async () => {
  const { desk, lap, id, uid } = await deskExpert();
  lap.skew = 2 * 86_400_000;
  await choose(lap, receivedHere(lap).get(uid)!.id, { state: 'aside' });
  await syncs(lap);
  lap.skew = 0;
  await syncs(lap, lap);
  expect(record(uid)?.data.state).toBe('aside');
  await syncs(desk);
  desk.skew = 5_000;
  await choose(desk, id, { state: 'used' });
  await syncs(desk, lap, desk, lap);
  expect(madeHere(desk).get(uid)!.state).toBe('used');
  expect(receivedHere(lap).get(uid)!.state).toBe('used');
});

/** A sync as the computer runs it: what waits goes only when it is due. */
const plainSync = (b: Box) => as(b, () => b.c.sync.sync());

it('a choice refused for a clock ahead goes once the clock is right, without waiting out that clock', async () => {
  const { desk, lap, id, uid } = await deskExpert();
  desk.skew = 2 * 86_400_000;
  await choose(desk, id, { state: 'used' });
  await syncs(desk);
  expect(record(uid)?.data.state).toBe('proposed');
  desk.skew = 0;
  await plainSync(desk);
  await plainSync(desk);
  expect(record(uid)?.data.state).toBe('used');
  expect(
    db(desk).prepare("SELECT count(*) AS n FROM team_outbox WHERE kind = 'expert'").get(),
  ).toEqual({ n: 0 });
  await syncs(lap);
  expect(receivedHere(lap).get(uid)!.state).toBe('used');
});

it('stamped anew after a clock ahead, a choice never falls below what the server has', async () => {
  const { desk, id, uid } = await deskExpert();
  desk.skew = 2 * 86_400_000;
  await choose(desk, id, { state: 'used' });
  await syncs(desk);
  // The clock is set, too far: days behind now.
  desk.skew = -3 * 86_400_000;
  await plainSync(desk);
  await plainSync(desk);
  expect(record(uid)?.data.state).toBe('used');
  expect(madeHere(desk).get(uid)!.state).toBe('used');
});
