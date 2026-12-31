import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  changeExpert,
  expertByName,
  expertNotes,
  expertUid,
  listExperts,
  proposeExperts,
  readText,
  type Expert,
} from '@mypi/memory';
import { comesAlong, expertBlock, expertWhole } from '@mypi/shared';
import { annsComputers, settle, work, type Computer } from '../helpers/two-computers.js';

// Your experts on all your computers (0.39, STEP2B): one made on the desk goes to Ann's own `me:` project, and comes along
// on her laptop in the same project. Her choices travel both ways. One that rests on a note kept to the desk stays there.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let [desk, lap] = [undefined, undefined] as unknown as [Computer, Computer];
let [at, copy] = ['', ''];
const SITE = 'github.com/acme/site';
const SUMMARY = 'Releases go out from main after the smoke test.';
beforeEach(async () => {
  ann = await annsComputers();
  [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  at = await ann.repository(SITE, 'desk', 'site');
  copy = ann.clone(at, SITE, 'lap', 'site');
});
afterEach(() => ann.close());

/** Three notes of the desk from two sessions, in one topic with its summary: MyPi proposes it. */
function proposed(
  who: Computer,
  folder: string,
  words = ['Smoke test first', 'Tag from main', 'Mac build last'],
  summary = SUMMARY,
) {
  const db = who.memory.db;
  const scope = who.memory.project(folder).id;
  const ids = words.map(
    (text, i) =>
      who.memory.items.add(
        {
          kind: 'project',
          type: 'convention',
          project: scope,
          text,
          source: `session:claude:s${i % 2}`,
        },
        'test',
      ).id,
  );
  const topic = Number(
    db
      .prepare(
        `INSERT INTO topics(scope, name, summary, read, created, updated) VALUES (?, 'Releases', ?, ?, 1, 1)`,
      )
      .run(scope, summary, readText(db, summary, ids)).lastInsertRowid,
  );
  for (const id of ids) db.prepare('UPDATE items SET topic = ? WHERE id = ?').run(topic, id);
  expect(proposeExperts(db)).toBe(1);
  return { scope, ids, expert: listExperts(db, scope)[0]! };
}
const on = (who: Computer, folder: string) =>
  listExperts(who.memory.db, who.memory.project(folder).id);
const records = () => ann.server.records().filter((r) => r.kind === 'expert' && !r.deleted);

it('a yes on the desk brings the expert along on the laptop, by @name and at the start', async () => {
  await work(desk, at);
  await work(lap, copy);
  const { expert } = proposed(desk, at);
  changeExpert(desk.memory.db, expert.id, { state: 'used' });
  await settle(desk, lap, desk, lap);
  expect(records()).toHaveLength(1);
  // In her own `me:` project, which no teammate reads.
  const me = desk.memory.db.prepare("SELECT id FROM team_projects WHERE remote = 'me:'").get() as {
    id: string;
  };
  expect(records()[0]!.project).toBe(me.id);
  // Both computers name it by the uid of its record, so MyPi Cloud lists it once.
  expect(expertUid(lap.memory.db, on(lap, copy)[0]!)).toBe(records()[0]!.uid);
  expect(expertUid(desk.memory.db, expert)).toBe(records()[0]!.uid);
  const there = on(lap, copy);
  expect(there).toEqual([
    expect.objectContaining({ received: true, state: 'used', slug: 'releases', summary: SUMMARY }),
  ]);
  // As the tool `memory_expert` finds it, by its name in this folder's project.
  const found = expertByName(lap.memory.db, lap.memory.project(copy).id, '@releases')!;
  expect(comesAlong(found)).toBe(true);
  const whole = expertWhole(found, expertNotes(lap.memory.db, found));
  const text = expertBlock(whole.header, whole.lines, whole.left, whole.footer);
  expect(text).toContain(SUMMARY);
  expect(text).toContain('Tag from main');
});

it('a choice on the laptop reaches the desk, and a choice on the desk the laptop', async () => {
  await work(desk, at);
  await work(lap, copy);
  const { expert } = proposed(desk, at);
  await settle(desk, lap);
  const theirs = on(lap, copy)[0]!;
  expect(theirs).toMatchObject({ received: true, state: 'proposed' });
  changeExpert(lap.memory.db, theirs.id, { state: 'used', name: 'Release steps' });
  await settle(lap, desk);
  expect(on(desk, at)[0]).toMatchObject({
    id: expert.id,
    state: 'used',
    name: 'Release steps',
    slug: 'release-steps',
  });
  changeExpert(desk.memory.db, expert.id, { state: 'aside' });
  await settle(desk, lap);
  expect(on(lap, copy)[0]).toMatchObject({ received: true, state: 'aside' });
});

it('one that rests on a note kept to the desk stays there, and leaves the server when it comes to that', async () => {
  await work(desk, at);
  await work(lap, copy);
  const { expert, ids } = proposed(desk, at);
  changeExpert(desk.memory.db, expert.id, { state: 'used' });
  await settle(desk, lap);
  expect(on(lap, copy)).toHaveLength(1);
  await desk.route('/memory/here', { id: ids[0] });
  expect(on(desk, at)[0]).toMatchObject({ here: true });
  await settle(desk, lap);
  expect(records()).toHaveLength(0);
  expect(on(lap, copy)).toEqual([]);
});

it('the laptop proposes no second expert for a topic the desk proposed', async () => {
  await work(desk, at);
  await work(lap, copy);
  proposed(desk, at);
  await settle(desk, lap, desk, lap);
  // The same notes, in a topic of the laptop's own topic maker.
  const db = lap.memory.db;
  const scope = lap.memory.project(copy).id;
  const mine = (
    db.prepare("SELECT id FROM items WHERE project = ? AND kind = 'project'").all(scope) as {
      id: number;
    }[]
  ).map((r) => Number(r.id));
  expect(mine).toHaveLength(3);
  const topic = Number(
    db
      .prepare(
        `INSERT INTO topics(scope, name, summary, read, created, updated) VALUES (?, 'Shipping', ?, ?, 1, 1)`,
      )
      .run(scope, SUMMARY, readText(db, SUMMARY, mine)).lastInsertRowid,
  );
  for (const id of mine) db.prepare('UPDATE items SET topic = ? WHERE id = ?').run(topic, id);
  expect(proposeExperts(db)).toBe(0);
  expect(on(lap, copy).map((e: Expert) => e.received)).toEqual([true]);
});

it('nothing goes with cloud me off, nor to a server that does not keep experts', async () => {
  await work(desk, at);
  const { expert } = proposed(desk, at);
  changeExpert(desk.memory.db, expert.id, { state: 'used' });
  desk.memory.updateSettings({ cloudSyncMe: false } as never);
  await settle(desk);
  expect(records()).toHaveLength(0);
  desk.memory.updateSettings({ cloudSyncMe: true } as never);
  const fake = ann.server.fake;
  if (fake) {
    fake.noExperts = true;
    await desk.sync.sync();
    await settle(desk);
    expect(records()).toHaveLength(0);
    fake.noExperts = false;
    await desk.sync.sync();
  }
  await settle(desk);
  expect(records()).toHaveLength(1);
});

it('a secret never goes: masked in a summary, and one in a topic name keeps the expert on its computer', async () => {
  await work(desk, at);
  await work(lap, copy);
  const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  const { expert } = proposed(desk, at, undefined, `Releases need ${token} to tag.`);
  changeExpert(desk.memory.db, expert.id, { state: 'used' });
  await settle(desk, lap);
  expect(records()).toHaveLength(1);
  expect(on(lap, copy)[0]!.summary).toBe('Releases need [REDACTED] to tag.');
  // A topic's name is not masked: with one, the expert stays on the desk, and leaves the server and the laptop.
  const name = (text: string) =>
    desk.memory.db.prepare('UPDATE topics SET name = ? WHERE id = ?').run(text, expert.topic);
  name(`Tag with ${token}`);
  await settle(desk, lap);
  expect(records()).toHaveLength(0);
  expect(on(lap, copy)).toEqual([]);
  name('Releases');
  await settle(desk, lap);
  expect(on(lap, copy)).toHaveLength(1);
  expect(JSON.stringify(ann.server.records())).not.toContain(token);
});

it('a proposal whose topic went leaves your other computers', async () => {
  await work(desk, at);
  await work(lap, copy);
  const { expert } = proposed(desk, at);
  await settle(desk, lap);
  expect(on(lap, copy)).toHaveLength(1);
  desk.memory.db.prepare('UPDATE topics SET archived = 1 WHERE id = ?').run(expert.topic);
  expect(on(desk, at)).toEqual([]);
  await settle(desk, lap);
  expect(records()).toHaveLength(0);
  expect(on(lap, copy)).toEqual([]);
});

it('switched off, its experts go from the server; on again, one made here goes whole', async () => {
  await work(desk, at);
  await work(lap, copy);
  const { expert } = proposed(desk, at);
  changeExpert(desk.memory.db, expert.id, { state: 'used' });
  await settle(desk, lap);
  expect(records()).toHaveLength(1);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk, lap);
  expect(ann.server.records().filter((r) => r.kind === 'expert')).toEqual([]);
  // Your computers keep what they have.
  expect(on(lap, copy)).toHaveLength(1);
  await desk.route('/cloud/on', { cwd: at });
  await settle(desk, lap, desk, lap);
  expect(records()).toHaveLength(1);
  // A choice after that reaches the laptop again.
  changeExpert(desk.memory.db, expert.id, { state: 'aside' });
  await settle(desk, lap);
  expect(on(lap, copy)[0]).toMatchObject({ received: true, state: 'aside' });
  expect(
    desk.memory.db.prepare("SELECT count(*) AS n FROM team_outbox WHERE kind = 'expert'").get(),
  ).toEqual({ n: 0 });
});
