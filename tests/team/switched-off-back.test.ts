import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../helpers/backend.js';
import { git } from '../helpers/tmp.js';
import {
  annsComputers,
  note,
  notesIn,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// `mypi cloud on` after `mypi cloud off` (0.35.8), on any of her computers: all of the project is on the server and on each
// of them again, with what each wrote meanwhile, the notes she keeps too. What she wrote last wins.
let ann: Awaited<ReturnType<typeof annsComputers>>;
beforeEach(async () => {
  ann = await annsComputers();
});
afterEach(() => ann.close());

const SITE = 'github.com/acme/site';
const BEFORE = 'Written before';
/** Both computers have the site, and it syncs. */
async function both() {
  const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  const at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, BEFORE);
  await work(desk, at);
  await settle(desk, lap);
  const copy = ann.clone(at, SITE, 'lap', 'site');
  await work(lap, copy);
  await settle(lap, desk);
  expect(notesIn(lap, copy)).toEqual([BEFORE]);
  return { desk, lap, at, copy };
}
const keep = (who: Computer, one: { id: number }) => who.route('/memory/private', { id: one.id });
/** She gives the note on the client other words, at this computer. */
function pays(who: Computer, month: string) {
  const one = who.memory.items.list({ limit: 50 }).find((n) => n.text.startsWith('The client'))!;
  who.memory.items.update(one.id, { text: `The client pays in ${month}` }, 'edit', 'user');
}
const paid = (month: string) => `The client pays in ${month}`;

describe('while the laptop is closed', () => {
  it('what the laptop had sent, and the desk had not read yet, is not lost', async () => {
    const { desk, lap, at, copy } = await both();
    desk.sync.stop();
    note(lap, copy, 'An open note of the laptop');
    await keep(lap, note(lap, copy, 'The client pays late'));
    session(lap, copy, 'A session at the laptop');
    await settle(lap);
    expect(ann.words()).toHaveLength(3);
    ann.stop(lap);
    // `mypi cloud off` is what starts MyPi at the desk.
    await desk.sync.start();
    await desk.route('/cloud/off', { cwd: at });
    await desk.sync.ready;
    await settle(desk);
    expect([ann.words(), ann.words('summary')]).toEqual([[], []]);
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk);
    const again = await ann.computer('lap');
    await work(again, copy);
    await settle(again, desk, again);
    const all = ['An open note of the laptop', 'The client pays late', BEFORE].sort();
    expect([ann.words(), notesIn(desk, at), notesIn(again, copy)]).toEqual([all, all, all]);
    expect(ann.words('summary')).toEqual(['A session at the laptop']);
  });

  it('new words of a note that she keeps win in the order in which she wrote them', async () => {
    const { desk, lap, at, copy } = await both();
    await keep(desk, note(desk, at, paid('May')));
    await settle(desk, lap);
    // The record has some versions, as after any change.
    for (const month of ['June', 'July']) {
      pays(lap, month);
      await settle(lap, desk);
    }
    ann.stop(lap);
    await desk.route('/cloud/off', { cwd: at });
    pays(desk, 'August');
    await settle(desk);
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk);
    const again = await ann.computer('lap');
    await settle(again, desk);
    expect(notesIn(again, copy)).toContain(paid('August'));
    for (const month of ['September', 'October']) {
      pays(again, month);
      await settle(again, desk, again);
      for (const [who, folder] of [[desk, at] as const, [again, copy] as const])
        expect(notesIn(who, folder)).toEqual([BEFORE, paid(month)].sort());
    }
  });
});

describe('her newest words', () => {
  it.each(['an open note', 'a note she keeps'])(
    'win when both computers had changed %s before',
    async (kind) => {
      const { desk, lap, at, copy } = await both();
      const one = note(desk, at, paid('May'));
      if (kind !== 'an open note') await keep(desk, one);
      await settle(desk, lap);
      pays(lap, 'June');
      await settle(lap, desk);
      await desk.route('/cloud/off', { cwd: at });
      await settle(desk, lap);
      pays(desk, 'July');
      await settle(desk, lap);
      await desk.route('/cloud/on', { cwd: at });
      await settle(desk, lap, desk);
      for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
        expect(notesIn(who, folder)).toEqual([BEFORE, paid('July')].sort());
    },
  );

  it.each(['an open note', 'a note she keeps'])(
    'win when the desk had not read them as she switched it off: %s',
    async (kind) => {
      const { desk, lap, at, copy } = await both();
      const one = note(desk, at, paid('May'));
      await settle(desk, lap);
      desk.sync.stop();
      pays(lap, 'June');
      await settle(lap);
      await lap.route('/cloud/off', { cwd: copy });
      if (kind !== 'an open note') desk.memory.items.keep(one.id, 'me');
      await desk.route('/team/reload');
      await settle(desk, lap);
      await desk.route('/cloud/on', { cwd: at });
      await settle(desk, lap, desk, lap);
      for (const [who, folder] of [[desk, at] as const, [lap, copy] as const])
        expect(notesIn(who, folder)).toEqual([BEFORE, paid('June')].sort());
    },
  );

  it.each(['an open note', 'a note she keeps'])(
    'are none when she forgot %s while it was off: it does not come back',
    async (kind) => {
      const { desk, lap, at } = await both();
      const one = note(desk, at, paid('May'));
      if (kind !== 'an open note') await keep(desk, one);
      await settle(desk, lap);
      await desk.route('/cloud/off', { cwd: at });
      await settle(desk, lap);
      desk.memory.items.forget(one.id, 'user', true);
      // For good: this computer keeps none of its words, also not what the server had of it.
      const rows = desk.memory.db.prepare('SELECT data FROM team_records').all();
      expect(JSON.stringify(rows)).not.toContain(paid('May'));
      await settle(desk, lap);
      await desk.route('/cloud/on', { cwd: at });
      await settle(desk, lap, desk, lap);
      expect([ann.words(), notesIn(desk, at)]).toEqual([[BEFORE], [BEFORE]]);
    },
  );
});

describe('at the same moment', () => {
  /** She says "off" when the server took a push, and its answer is still on the way. */
  async function offMeanwhile(desk: Computer, at: string) {
    const server = desk.sync.api!;
    const { post } = server;
    let [taken, arrives] = [() => {}, () => {}];
    const isTaken = new Promise<void>((done) => (taken = done));
    const answer = new Promise<void>((done) => (arrives = done));
    server.post = (async (path: string, body: unknown) => {
      const said = await post(path, body);
      if (path === 'push') {
        taken();
        await answer;
      }
      return said;
    }) as typeof post;
    desk.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
    const push = desk.sync.push().catch(() => {});
    await isTaken;
    server.post = post;
    expect(ann.words()).toHaveLength(3);
    await desk.route('/cloud/off', { cwd: at });
    expect(ann.words()).toEqual([]);
    arrives();
    await push;
  }
  it.each(['at once', 'after another look at the server'])(
    'a push was on its way as she said "off": with "on" %s its notes are there again',
    async (when) => {
      const { desk, lap, at } = await both();
      ann.stop(lap);
      await keep(desk, note(desk, at, 'The client pays late'));
      note(desk, at, 'Written as she switched it off');
      await offMeanwhile(desk, at);
      if (when !== 'at once') {
        await settle(desk);
        expect(ann.words()).toEqual([]);
      }
      await desk.route('/cloud/on', { cwd: at });
      await settle(desk);
      expect(ann.words()).toEqual(
        ['The client pays late', 'Written as she switched it off', BEFORE].sort(),
      );
    },
  );

  it('"off" at the desk and "on" at the laptop: both computers and the server agree in the end', async () => {
    const { desk, lap, at, copy } = await both();
    // A real server takes 120 calls a minute from each computer.
    for (let i = 0; i < (ann.server.fake ? 6 : 3); i++) {
      await Promise.all([
        desk.route('/cloud/off', { cwd: at }).catch(() => {}),
        lap.route('/cloud/on', { cwd: copy }).catch(() => {}),
        (i % 2 ? desk : lap).sync.sync().catch(() => {}),
      ]);
      await settle(desk, lap);
      const [here, there] = [await where(desk, at), await where(lap, copy)];
      expect([there.off, ann.words()]).toEqual([here.off, here.off ? [] : [BEFORE]]);
      await lap.route('/cloud/on', { cwd: copy });
      await settle(lap, desk);
    }
  });

  it.each(['before', 'after'] as const)(
    'the call is cut %s the server did it, for "off" and for "on"',
    async (when) => {
      const { fake } = ann.server;
      if (!fake) return;
      const { desk, lap, at, copy } = await both();
      const cut = () => (fake.cut = (_, path) => (path === 'switches' ? when : null));
      cut();
      expect(await desk.route('/cloud/off', { cwd: at })).toMatchObject({ later: true });
      fake.cut = null;
      await settle(desk, lap);
      expect(ann.words()).toEqual([]);
      cut();
      await desk.route('/cloud/on', { cwd: at }).catch(() => {});
      fake.cut = null;
      await settle(desk, lap);
      // Had the command failed, she would say it again.
      await desk.route('/cloud/on', { cwd: at });
      await settle(desk, lap);
      expect(ann.words()).toEqual([BEFORE]);
      expect(await where(lap, copy)).toMatchObject({ off: false, personal: true });
    },
  );
});

describe('and something else happens in between', () => {
  it('notes about her were off at the laptop: with those on again, all of it is back', async () => {
    const { desk, lap, at, copy } = await both();
    await keep(lap, note(lap, copy, 'Kept at the laptop'));
    session(lap, copy, 'A session at the laptop');
    await settle(lap, desk);
    await lap.route('/cloud/me', { on: false });
    await desk.route('/cloud/off', { cwd: at });
    await settle(desk, lap);
    expect([ann.words(), ann.words('summary')]).toEqual([[], []]);
    await keep(lap, note(lap, copy, 'Kept while all was off'));
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk, lap);
    expect(ann.words()).not.toContain('Kept while all was off');
    await lap.route('/cloud/me', { on: true });
    await settle(lap, desk);
    expect(ann.words()).toEqual(['Kept at the laptop', 'Kept while all was off', BEFORE].sort());
    expect(ann.words('summary')).toEqual(['A session at the laptop']);
  });

  it('a team had it for a while: what she keeps, and her summaries', async () => {
    const { desk, lap, at } = await both();
    await keep(desk, note(desk, at, 'The client pays late'));
    session(desk, at, 'A session before');
    await settle(desk, lap);
    await desk.route('/cloud/off', { cwd: at });
    await settle(desk, lap);
    const ben = await ann.server.person('Ben', 'ben@example.com');
    const call = async (method: string, path: string, body: object = {}) =>
      (await api<{ id: string }>(ann.server.base, ben.token, method, path, body, 3)).body;
    const team = await call('POST', 'teams', { name: 'Acme' });
    const project = await call('POST', 'projects', { name: 'site', remote: SITE, team: team.id });
    await ann.server.joinTeam!(team.id, ann.ann.id);
    await settle(desk, lap);
    expect(await where(desk, at)).toMatchObject({ personal: false, off: false });
    await call('DELETE', `projects/${project.id}`);
    await settle(desk, lap);
    expect(await where(desk, at)).toMatchObject({ off: true });
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk, lap, desk, lap);
    expect(ann.words('summary')).toEqual(['A session before']);
    expect(ann.words()).toEqual([BEFORE, 'The client pays late'].sort());
  });

  it('she gave the repository its address, and cloned it: "on" there, before the desk has seen that', async () => {
    const desk = await ann.computer('desk');
    const at = await ann.repository(null, 'desk', 'site');
    note(desk, at, BEFORE);
    await work(desk, at);
    await settle(desk);
    await desk.route('/cloud/off', { cwd: at });
    note(desk, at, 'Written while it was off');
    await settle(desk);
    git(at, 'remote', 'add', 'origin', `git@${SITE.replace('/', ':')}.git`);
    const lap = await ann.computer('lap');
    const copy = ann.clone(at, SITE, 'lap', 'site');
    note(lap, copy, 'Written at the laptop');
    await work(lap, copy);
    await settle(lap, desk);
    expect(await where(lap, copy)).toMatchObject({ off: true, synced: null });
    await lap.route('/cloud/on', { cwd: copy });
    await settle(lap, desk);
    await work(desk, at);
    await settle(desk, lap, desk, lap);
    const all = [BEFORE, 'Written at the laptop', 'Written while it was off'].sort();
    expect([ann.words(), notesIn(desk, at)]).toEqual([all, all]);
  });

  it('at the desk she shared it with her team: "off" at the laptop, which has not heard, does not touch that', async () => {
    const { desk, lap, at, copy } = await both();
    lap.sync.stop();
    const { body: team } = await api<{ slug: string }>(
      ann.server.base,
      ann.ann.token,
      'POST',
      'teams',
      { name: 'Acme' },
      3,
    );
    await desk.sync.sync();
    await desk.route('/team/share', { cwd: at, team: team.slug });
    await settle(desk);
    expect(ann.words()).toEqual([BEFORE]);
    await lap.sync.start();
    await expect(lap.route('/cloud/off', { cwd: copy })).rejects.toThrow('is shared with');
    await lap.sync.ready;
    await settle(lap, desk);
    expect(ann.words()).toEqual([BEFORE]);
    expect(await where(lap, copy)).toMatchObject({ off: false, personal: false });
  });
});
