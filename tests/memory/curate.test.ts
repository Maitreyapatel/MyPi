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
  readOf,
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
        sum: sumOf(String(t.summary)),
        texts: expect.any(String),
      });
    expect(db.prepare('SELECT topic FROM items WHERE id IN (?, ?)').all(held, hidden)).toEqual([
      { topic: null },
      { topic: null },
    ]);
    // An update shows the model every topic's summary: what those were written from goes into the new one. One from
    // before 0.38 brings the time it was written.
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
    expect(readOf(row)).toEqual({
      ids: [...shown, ...added].sort((x, y) => x - y),
      sum: sumOf(String(row.summary)),
      texts: expect.any(String),
      since: 77,
    });
  } finally {
    await dir.cleanup();
  }
});

test('an expert in use whose summary agents may no longer read gets a new one from a full pass within the hour', async () => {
  const { dir, db, items, ids } = await fixture();
  try {
    const hour = 3_600_000;
    let now = 100 * hour;
    const llm = fakeLlm([full(ids)]);
    const run = () => curateScope({ db, items, llm, now: () => now }, 'p1');
    await run();
    const [testing] = projectHub(db, 'p1').topics;
    db.prepare(
      `INSERT INTO experts(topic, scope, state, created, decided, updated) VALUES (?, 'p1', 'used', 1, 1, 1)`,
    ).run(testing!.id);
    const summary = () => listExperts(db, 'p1')[0]!.summary;
    expect(summary()).toBe('How to test.');
    expect((await run()).reason).toBe('unchanged');
    // Each way: the summary goes at once, and a full pass writes it again within the hour, from what may be read.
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
    ];
    for (const [way, change] of ways) {
      change();
      expect(summary(), way).toBe('');
      expect(summaryWanted(db, 'p1'), way).toBe(true);
      now += hour / 2;
      expect((await run()).reason, way).toBe('curated recently');
      now += hour;
      const calls = llm.calls.length;
      expect((await run()).mode, way).toBe('full');
      // A full pass shows no summary from before.
      expect(llm.calls[calls]!.user, way).not.toContain('How to test');
      expect(summary(), way).toBe('How to test.');
      expect(summaryWanted(db, 'p1'), way).toBe(false);
    }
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
