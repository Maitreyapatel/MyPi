import { expect, test } from 'vitest';
import { join } from 'node:path';
import {
  callsToday,
  cite,
  curateScope,
  editTopic,
  Items,
  listExperts,
  memoryMap,
  moveNote,
  openDb,
  projectHub,
  readable,
  readOf,
  readText,
  sumOf,
  summaryWanted,
} from '@mypi/memory';
import { fakeLlm } from '../helpers/fake-llm.js';
import { tempDir } from '../helpers/tmp.js';

async function fixture(count = 8) {
  const dir = await tempDir('mypi-curate-');
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const items = new Items(db);
  db.prepare(
    `INSERT INTO projects(id, name, root, created, last_seen) VALUES ('p1', 'shop', '/code/shop', 1, 2)`,
  ).run();
  const ids: number[] = [];
  for (let i = 0; i < count; i++)
    ids.push(
      items.add(
        {
          kind: 'project',
          type: i % 2 ? 'command' : 'convention',
          project: 'p1',
          text:
            i % 2 ? `Run tests with pnpm test --filter ${i}` : `Deploy with fly deploy region ${i}`,
          source: 'user',
        },
        'test',
      ).id,
    );
  return { dir, db, items, ids };
}
const full = (ids: number[], names = ['Testing', 'Deployment']) =>
  JSON.stringify({
    summary: [
      `Tests run with pnpm [m:${ids[1]}].`,
      'An uncited claim.',
      `Deploys use fly [m:${ids[0]}] [m:9999].`,
    ],
    topics: [
      {
        name: names[0],
        summary: `How to test [m:${ids[1]}] [m:9999].`,
        notes: ids.filter((_, i) => i % 2),
      },
      {
        name: names[1],
        summary: `How to deploy [m:${ids[0]}].`,
        notes: ids.filter((_, i) => i % 2 === 0),
      },
    ],
  });

test('a full curation groups notes into cited topics, keeps ids stable, and undoes cleanly', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const llm = fakeLlm([full(ids), full(ids, ['Tests', 'Shipping'])]);
    const result = await curateScope({ db, items, llm }, 'p1');
    expect(result).toMatchObject({ mode: 'full', calls: 1, topics: 2 });
    const hub = projectHub(db, 'p1');
    // Uncited bullets and unknown ids are dropped.
    expect(hub.summary.map((b) => b.text)).toEqual([
      `Tests run with pnpm [m:${ids[1]}].`,
      `Deploys use fly [m:${ids[0]}].`,
    ]);
    expect(hub.groups.map((g) => [g.topic?.name, g.notes.length])).toEqual([
      ['Testing', 4],
      ['Deployment', 4],
    ]);
    expect(hub.topics[0]!.summary).toBe(`How to test [m:${ids[1]}].`);
    const before = hub.topics.map((t) => t.id);
    // Unchanged notes: no model call.
    expect((await curateScope({ db, items, llm }, 'p1')).mode).toBe('skip');
    expect(llm.calls).toHaveLength(1);
    // Forced re-curation keeps ids; a locked (owner-renamed) topic keeps its name.
    editTopic(db, before[1]!, { name: 'Releases' });
    await curateScope({ db, items, llm }, 'p1', { force: true, full: true });
    const after = projectHub(db, 'p1');
    expect(after.topics.map((t) => t.id)).toEqual(before);
    expect(after.topics.map((t) => t.name)).toEqual(['Tests', 'Releases']);
    // Plain undo never touches topics; undoing the curation batch does.
    items.add(
      { kind: 'project', type: 'fact', project: 'p1', text: 'Prices are in cents', source: 'user' },
      'test',
    );
    items.undo();
    expect(projectHub(db, 'p1').groups[0]!.notes).toHaveLength(4);
    items.undo(result.batch);
    expect(projectHub(db, 'p1').groups.at(-1)!.topic).toBeNull();
    expect(callsToday(db, 'curate')).toBe(2);
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('the topic maker never reads a held or hidden note, and keeps what each summary was written from (0.38)', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const [held, hidden] = [ids[6]!, ids[7]!];
    db.prepare(`UPDATE items SET text = 'HELD words', held = 1, author = 'u_ann' WHERE id = ?`).run(
      held,
    );
    db.prepare(`UPDATE items SET text = 'HIDDEN words', hidden = 1 WHERE id = ?`).run(hidden);
    const shown = ids.slice(0, 6);
    const llm = fakeLlm([full(ids)]);
    await curateScope({ db, items, llm }, 'p1');
    expect(llm.calls[0]!.user).not.toMatch(/HELD|HIDDEN/);
    const topics = db.prepare('SELECT * FROM topics ORDER BY id').all() as Record<
      string,
      unknown
    >[];
    for (const t of topics)
      expect(readOf(t)).toEqual({
        ids: shown,
        words: shown.map(() => expect.any(String)),
        sum: sumOf(String(t.summary)),
      });
    expect(db.prepare('SELECT topic FROM items WHERE id IN (?, ?)').all(held, hidden)).toEqual([
      { topic: null },
      { topic: null },
    ]);
    // An update shows the model every topic's summary: what those were written from goes into the new one. One from
    // before 0.38 makes it stale.
    const [testing, deploying] = topics.map((t) => Number(t.id)) as [number, number];
    db.prepare('UPDATE topics SET read = NULL, updated = 77 WHERE id = ?').run(deploying);
    const added = [1, 2, 3, 4, 5].map(
      (i) =>
        items.add(
          { kind: 'project', type: 'fact', project: 'p1', text: `New fact ${i}`, source: 'user' },
          'test',
        ).id,
    );
    const update = fakeLlm([
      JSON.stringify({
        summary: [],
        topics: [{ id: testing, summary: `Tests changed [m:${added[0]}].` }],
        assign: added.map((note) => ({ note, topic: testing })),
      }),
    ]);
    await curateScope({ db, items, llm: update }, 'p1', { force: true });
    expect(update.calls[0]!.user).toContain('Mode: update');
    const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(testing) as Record<
      string,
      unknown
    >;
    expect(row.summary).toBe(`Tests changed [m:${added[0]}].`);
    const all = [...shown, ...added].sort((x, y) => x - y);
    expect(readOf(row)).toEqual({
      ids: all,
      words: all.map(() => expect.any(String)),
      sum: sumOf(String(row.summary)),
      stale: true,
    });
  } finally {
    await dir.cleanup();
  }
});

test('an expert in use whose summary agents may no longer read gets a new one within 3 hours, from nothing they may not read', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const hour = 3_600_000;
    let now = 100 * hour;
    let broken = false;
    let topics: number[] = [];
    // An update answers for the topics that need a new name and summary.
    const llm = fakeLlm([
      full(ids),
      (_, user) => {
        if (broken) return 'not json';
        return JSON.stringify({
          summary: [],
          topics: topics
            .filter((id) => user.includes(`t:${id}: needs a new name and summary`))
            .map((id, i) => ({
              id,
              name: i ? 'Deploys' : 'Tests',
              summary: i ? `How to deploy [m:${ids[0]}].` : `How to test [m:${ids[1]}].`,
            })),
        });
      },
    ]);
    const run = () => curateScope({ db, items, llm, now: () => now }, 'p1');
    await run();
    topics = projectHub(db, 'p1').topics.map((t) => t.id);
    // As "Use it" leaves it: with the name and `@name` it had then.
    db.prepare(
      `INSERT INTO experts(topic, scope, state, name, slug, created, decided, updated) VALUES (?, 'p1', 'used', 'Testing', 'testing', 1, 1, 1)`,
    ).run(topics[0]!);
    const summary = () => listExperts(db, 'p1')[0]!.summary;
    expect(summary()).toBe('How to test.');
    expect((await run()).reason).toBe('unchanged');
    // Each way: the summary goes at once, and an update writes it again within 3 hours. It is shown no summary or name
    // that agents may not read; the topic gets a new name with its new summary.
    const ways: [string, () => void][] = [
      [
        'reworded by a teammate',
        () => db.prepare(`UPDATE items SET text = 'New words' WHERE id = ?`).run(ids[2]!),
      ],
      [
        'corrected',
        () => db.prepare(`UPDATE items SET status = 'superseded' WHERE id = ?`).run(ids[4]!),
      ],
      ['forgotten', () => items.forget(ids[6]!, 'test')],
      ['written before 0.38', () => db.prepare('UPDATE topics SET read = NULL').run()],
      // Fewer than 6 notes are left: the summary still comes back.
      ['forgotten, 4 left', () => [ids[3]!, ids[5]!].forEach((id) => items.forget(id, 'test'))],
    ];
    for (const [way, change] of ways) {
      // The day's calls are tested below.
      db.prepare(`UPDATE budget SET calls = 0 WHERE purpose LIKE 'curate%'`).run();
      change();
      expect(summary(), way).toBe('');
      expect(summaryWanted(db, 'p1'), way).toBe(true);
      now += 2 * hour;
      expect((await run()).mode, way).toBe('skip');
      now += hour;
      const calls = llm.calls.length;
      expect((await run()).mode, way).toBe('incremental');
      const user = llm.calls[calls]!.user;
      expect(user, way).not.toMatch(/How to test|Testing|How to deploy|Deployment/);
      expect(summary(), way).toBe('How to test.');
      expect(listExperts(db, 'p1')[0]!.name, way).toBe('Testing');
      expect(summaryWanted(db, 'p1'), way).toBe(false);
    }
    // An answer of no use counts as a call, and the next try waits 3 hours too.
    db.prepare(`UPDATE budget SET calls = 0 WHERE purpose LIKE 'curate%'`).run();
    const before = callsToday(db, 'curate');
    db.prepare(`UPDATE items SET text = 'Other words' WHERE id = ?`).run(ids[0]!);
    broken = true;
    now += 3 * hour;
    await expect(run()).rejects.toThrow();
    // Both calls count: the answer, and the try again for one object.
    expect(callsToday(db, 'curate')).toBe(before + 2);
    now += hour;
    expect((await run()).mode).toBe('skip');
    // Repairs take at most half of the day's calls, with room for a try's two calls.
    broken = false;
    now += 3 * hour;
    db.prepare(`UPDATE budget SET calls = 5 WHERE purpose = 'curate-repair'`).run();
    expect((await run()).mode).toBe('skip');
    db.prepare(`UPDATE budget SET calls = 4 WHERE purpose = 'curate-repair'`).run();
    expect((await run()).mode).toBe('incremental');
  } finally {
    await dir.cleanup();
  }
});

test('where no expert is in use, the topic maker is shown all as before; what it writes then waits', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const now = () => 1000;
    await curateScope({ db, items, llm: fakeLlm([full(ids)]), now }, 'p1');
    const [testing, deploying] = projectHub(db, 'p1').topics.map((t) => t.id) as [number, number];
    // A note of Deploys changes: its summary may no longer be read, and an update shows it all the same.
    db.prepare(`UPDATE items SET text = 'New words', updated = 2000 WHERE id = ?`).run(ids[2]!);
    const update = fakeLlm([
      JSON.stringify({ summary: [], topics: [{ id: testing, summary: `Tests [m:${ids[1]}].` }] }),
    ]);
    await curateScope({ db, items, llm: update, now }, 'p1', { force: true });
    expect(update.calls[0]!.user).toContain('How to deploy');
    const row = (id: number) =>
      db.prepare('SELECT * FROM topics WHERE id = ?').get(id) as Record<string, unknown>;
    expect(readOf(row(testing)).stale).toBe(true);
    expect(readOf(row(deploying)).stale).toBeUndefined();
  } finally {
    await dir.cleanup();
  }
});

test('the model is never called past the daily limit, and a project whose answers are of no use waits 3 hours', async () => {
  const { dir, db, items } = await fixture();
  try {
    const hour = 3_600_000;
    let now = 100 * hour;
    const llm = fakeLlm(['not json']);
    const run = () => curateScope({ db, items, llm, now: () => now, dailyCap: 3 }, 'p1');
    await expect(run()).rejects.toThrow();
    expect(llm.calls.length).toBe(2);
    now += hour;
    expect((await run()).reason).toBe('tried recently');
    // Half of the day's calls are used: the next try waits for another day.
    now += 3 * hour;
    expect((await run()).reason).toBe('tried recently');
    // Asked anyway, it stops at the limit: one call is left, and the try again for one object is refused.
    db.prepare(`UPDATE budget SET calls = 2 WHERE purpose = 'curate'`).run();
    const force = () =>
      curateScope({ db, items, llm, now: () => now, dailyCap: 3 }, 'p1', {
        force: true,
        full: true,
      });
    await expect(force()).rejects.toThrow(/daily limit/);
    expect(llm.calls.length).toBe(3);
    expect(callsToday(db, 'curate')).toBe(3);
    expect((await force()).reason).toBe('daily limit for organizing reached');
    expect(llm.calls.length).toBe(3);
    // A call that fails with an error counts too: it may be billed.
    db.prepare(`UPDATE budget SET calls = 0 WHERE purpose = 'curate'`).run();
    const failing = {
      label: 'fake/failing',
      complete: () => Promise.reject(new Error('timed out')),
    };
    await expect(
      curateScope({ db, items, llm: failing, now: () => now, dailyCap: 3 }, 'p1', { force: true }),
    ).rejects.toThrow(/timed out/);
    expect(callsToday(db, 'curate')).toBe(1);
  } finally {
    await dir.cleanup();
  }
});

test('a full pass shows the names of topics, and keeps what those were written from too', async () => {
  // More notes than a full pass shows: the newest is never in its prompt.
  const { dir, db, items, ids } = await fixture(125);
  try {
    const now = () => 1000;
    await curateScope({ db, items, llm: fakeLlm([full(ids)]), now }, 'p1');
    const [testing, deploying] = projectHub(db, 'p1').topics.map((t) => t.id) as [number, number];
    const newest = ids[124]!;
    // As an update pass leaves it: a name and summary from the newest note.
    db.prepare('UPDATE topics SET name = ?, summary = ?, read = ? WHERE id = ?').run(
      'Pin 4711',
      'The pin.',
      readText(db, 'The pin.', [newest]),
      deploying,
    );
    db.prepare(
      `INSERT INTO experts(topic, scope, state, name, slug, created, decided, updated) VALUES (?, 'p1', 'used', 'Testing', 'testing', 1, 1, 1)`,
    ).run(testing);
    const again = fakeLlm([full(ids)]);
    await curateScope({ db, items, llm: again, now }, 'p1', { force: true, full: true });
    expect(again.calls[0]!.user).toContain('Pin 4711');
    expect(again.calls[0]!.user).not.toContain(`m:${newest} `);
    const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(testing) as Record<
      string,
      unknown
    >;
    expect(readOf(row).ids).toContain(newest);
    items.forget(newest, 'test');
    expect(listExperts(db, 'p1')[0]!.summary).toBe('');
  } finally {
    await dir.cleanup();
  }
});

test('a repair asks only for the topics of experts in use, never for one without a note to read, and has calls kept for it', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const hour = 3_600_000;
    let now = 100 * hour;
    const answer = (_: string, user: string) =>
      JSON.stringify({
        summary: [],
        topics: [...user.matchAll(/t:(\d+): needs a new/g)].map((m) => ({
          id: Number(m[1]),
          name: 'New name',
          summary: `Tests [m:${ids[1]}].`,
        })),
      });
    const llm = fakeLlm([full(ids), answer]);
    const run = (dailyCap = 12) => curateScope({ db, items, llm, now: () => now, dailyCap }, 'p1');
    await run();
    const [testing, deploying] = projectHub(db, 'p1').topics.map((t) => t.id) as [number, number];
    db.prepare(
      `INSERT INTO experts(topic, scope, state, name, slug, created, decided, updated) VALUES (?, 'p1', 'used', 'Testing', 'testing', 1, 1, 1)`,
    ).run(testing);
    const name = (id: number) =>
      (db.prepare('SELECT name FROM topics WHERE id = ?').get(id) as { name: string }).name;
    // One note changes: both summaries may no longer be read, but only the expert's topic is asked for and renamed.
    db.prepare(`UPDATE items SET text = 'Other words' WHERE id = ?`).run(ids[2]!);
    now += 3 * hour;
    expect((await run()).mode).toBe('incremental');
    const user = llm.calls.at(-1)!.user;
    expect(user).toContain(`t:${testing}: needs a new name and summary`);
    expect(user).toMatch(new RegExp(`^t:${deploying}$`, 'm'));
    expect([name(testing), name(deploying)]).toEqual(['New name', 'Deployment']);
    // Ordinary passes leave the last two calls of the day for repairs.
    db.prepare(`UPDATE budget SET calls = 10 WHERE purpose = 'curate'`).run();
    await expect(
      curateScope({ db, items, llm, now: () => now }, 'p1', { force: true, full: true }),
    ).resolves.toMatchObject({ reason: 'daily limit for organizing reached' });
    db.prepare(`UPDATE items SET text = 'More words' WHERE id = ?`).run(ids[1]!);
    now += 3 * hour;
    expect((await run()).mode).toBe('incremental');
    // At a small limit one repair still runs.
    db.prepare(`UPDATE budget SET calls = 0 WHERE purpose LIKE 'curate%'`).run();
    db.prepare(`UPDATE items SET text = 'Words again' WHERE id = ?`).run(ids[1]!);
    now += 3 * hour;
    expect((await run(3)).mode).toBe('incremental');
    // A topic with no note left that may be read wants nothing.
    db.prepare(`UPDATE items SET status = 'retired' WHERE topic = ?`).run(testing);
    expect(summaryWanted(db, 'p1')).toBe(false);
  } finally {
    await dir.cleanup();
  }
});

test('a repair keeps only a name its person wrote; a model name kept by a lock on new summary words gets a new one', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const hour = 3_600_000;
    let now = 100 * hour;
    const answer = (_: string, user: string) => {
      const m = /t:(\d+)( \(locked\))?: needs a new/.exec(user);
      return JSON.stringify({
        summary: [],
        topics: m ? [{ id: Number(m[1]), name: 'New name', summary: `Tests [m:${ids[1]}].` }] : [],
      });
    };
    const llm = fakeLlm([full(ids), answer]);
    const run = () => curateScope({ db, items, llm, now: () => now }, 'p1');
    await run();
    const [testing] = projectHub(db, 'p1').topics.map((t) => t.id) as [number];
    db.prepare(
      `INSERT INTO experts(topic, scope, state, name, slug, created, decided, updated) VALUES (?, 'p1', 'used', 'Testing', 'testing', 1, 1, 1)`,
    ).run(testing);
    const topic = () =>
      db.prepare('SELECT name, locked FROM topics WHERE id = ?').get(testing) as {
        name: string;
        locked: number;
      };
    // New words for the summary alone: the name stays the model's, under a lock.
    editTopic(db, testing, { summary: 'How we test.' });
    expect(topic()).toEqual({ name: 'Testing', locked: 1 });
    db.prepare(`UPDATE items SET text = 'Other words' WHERE id = ?`).run(ids[1]!);
    now += 3 * hour;
    await run();
    expect(llm.calls.at(-1)!.user).toContain(`t:${testing}: needs a new name and summary`);
    expect(topic()).toEqual({ name: 'New name', locked: 1 });
    // A name its person wrote stays.
    editTopic(db, testing, { name: 'Our tests' });
    expect(topic()).toEqual({ name: 'Our tests', locked: 2 });
    editTopic(db, testing, { summary: 'How we test now.' });
    expect(topic().locked).toBe(2);
    db.prepare(`UPDATE items SET text = 'More words' WHERE id = ?`).run(ids[1]!);
    now += 3 * hour;
    await run();
    expect(llm.calls.at(-1)!.user).toContain(`t:${testing} (locked): needs a new summary`);
    expect(topic()).toEqual({ name: 'Our tests', locked: 2 });
  } finally {
    await dir.cleanup();
  }
});

test('a note reworded while the model writes counts with the words it was shown', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const llm = fakeLlm([
      () => {
        db.prepare(`UPDATE items SET text = 'Taken back' WHERE id = ?`).run(ids[0]!);
        return full(ids);
      },
    ]);
    await curateScope({ db, items, llm }, 'p1');
    const rows = db.prepare('SELECT * FROM topics').all() as Record<string, unknown>[];
    expect(rows.length).toBe(2);
    for (const row of rows) expect(readable(db, readOf(row), new Set(['p1']))).toBe(false);
  } finally {
    await dir.cleanup();
  }
});

test('a held note, which the topic maker does not read, goes where its topic goes; one its person placed keeps its topic', async () => {
  for (const placed of [false, true]) {
    const { dir, db, items, ids } = await fixture();
    try {
      await curateScope({ db, items, llm: fakeLlm([full(ids)]) }, 'p1');
      const [testing, deploying] = projectHub(db, 'p1').topics.map((t) => t.id) as [number, number];
      if (placed) moveNote(db, items, ids[1]!, testing);
      db.prepare(`UPDATE items SET held = 1, author = 'u_ann' WHERE id = ?`).run(ids[1]!);
      // The model folds all it reads into one topic.
      const all = JSON.stringify({
        summary: [],
        topics: [{ name: 'Shop', summary: 'All of it.', notes: ids }],
      });
      await curateScope({ db, items, llm: fakeLlm([all]) }, 'p1', { force: true, full: true });
      const archived = (id: number) =>
        (db.prepare('SELECT archived FROM topics WHERE id = ?').get(id) as { archived: unknown })
          .archived;
      const topicOf = (id: number) =>
        (db.prepare('SELECT topic FROM items WHERE id = ?').get(id) as { topic: number }).topic;
      if (placed) {
        expect(archived(testing)).toBeNull();
        expect(topicOf(ids[1]!)).toBe(testing);
      } else {
        expect(archived(testing)).not.toBeNull();
        expect(topicOf(ids[1]!)).toBe(deploying);
      }
    } finally {
      await dir.cleanup();
    }
  }
});

test('owner moves are fixed, new notes join by similarity without a call, and the map lists projects', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const llm = fakeLlm([full(ids)]);
    await curateScope({ db, items, llm }, 'p1');
    const [testing, deploy] = projectHub(db, 'p1').topics;
    moveNote(db, items, ids[1]!, deploy!.id);
    const extra = items.add(
      {
        kind: 'project',
        type: 'command',
        project: 'p1',
        text: 'Run tests with pnpm test --watch',
        source: 'user',
      },
      'x',
    );
    // A vector map where the new note sits right next to the testing notes.
    const vectors = new Map<number, Float32Array>();
    for (const id of ids) vectors.set(id, Float32Array.from(ids.indexOf(id) % 2 ? [1, 0] : [0, 1]));
    vectors.set(extra.id, Float32Array.from([0.99, 0.14]));
    const second = await curateScope(
      { db, items, llm, vectors, now: () => Date.now() + 21 * 3_600_000 },
      'p1',
    );
    expect(second).toMatchObject({ mode: 'assigned', calls: 0 });
    const hub = projectHub(db, 'p1');
    expect(hub.groups.find((g) => g.topic?.id === testing!.id)!.notes.map((n) => n.id)).toContain(
      extra.id,
    );
    expect(hub.groups.find((g) => g.topic?.id === deploy!.id)!.notes.map((n) => n.id)).toContain(
      ids[1],
    );
    const map = memoryMap(db);
    expect(map.projects.map((p) => [p.name, p.notes, p.topics.length])).toEqual([['shop', 9, 2]]);
    expect(map.profile.notes).toBe(0);
    expect(cite('a [m:1] b [m:2]', new Set([2]))).toEqual({ text: 'a b [m:2]', cites: [2] });
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('large scopes are clustered first, so one call stays small', async () => {
  const { dir, db, items, ids } = await fixture(300);
  try {
    const vectors = new Map<number, Float32Array>();
    ids.forEach((id, i) => {
      const angle = (i % 6) + (i % 7) * 0.01;
      vectors.set(
        id,
        Float32Array.from([Math.cos(angle), Math.sin(angle), (i % 3) * 0.1]).map(
          (x, _, a) => x / Math.hypot(...a),
        ),
      );
    });
    const llm = fakeLlm([
      (_s, user) => {
        const clusters = [...user.matchAll(/^c:(\d+) \(/gm)].map((m) => Number(m[1]));
        return JSON.stringify({
          summary: [`Many notes [m:${ids[0]}].`],
          topics: [
            {
              name: 'First half',
              summary: 'x',
              clusters: clusters.slice(0, Math.ceil(clusters.length / 2)),
            },
            {
              name: 'Second half',
              summary: 'y',
              clusters: clusters.slice(Math.ceil(clusters.length / 2)),
            },
          ],
        });
      },
    ]);
    const result = await curateScope({ db, items, llm, vectors }, 'p1');
    expect(result).toMatchObject({ mode: 'full', topics: 2 });
    expect(llm.calls[0]!.user.length).toBeLessThan(30_000);
    expect(llm.calls[0]!.user).toContain('pre-grouped into clusters');
    const hub = projectHub(db, 'p1');
    expect(hub.groups.reduce((n, g) => n + (g.topic ? g.notes.length : 0), 0)).toBe(300);
    db.close();
  } finally {
    await dir.cleanup();
  }
});
