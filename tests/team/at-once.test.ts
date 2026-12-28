import { afterEach, describe, expect, it } from 'vitest';
import { consolidateDeterministic, setMeta } from '@mypi/memory';
import { Jobs } from '../../apps/mypi/src/daemon/jobs.js';
import {
  active,
  asks,
  atOnce,
  by,
  correct,
  daily,
  learn,
  merge,
  type Computer,
} from '../helpers/at-once.js';

// Both of Ann's computers change notes at once, or one of them is away meanwhile. No fact may be gone from all of
// them for it, and no words may stay with the team that it was not to have.
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});
const API = 'The API listens on port 8080';
const AGAIN = 'The API is listening on port 8080';
const STAGING = 'Staging runs on otter';
const BOTH = 'The API listens on port 8080 and staging runs on otter';
const TESTS = 'Tests run with vitest';
/** Notes of these texts that everybody has. */
async function world(start: 'team' | 'private', ...texts: string[]) {
  const made = await atOnce(start);
  close = made.w.close;
  const ids = texts.map((text) => String(made.w.add(made.desk, text).uid));
  await made.settle(made.desk, made.lap, made.ben);
  const keep = (who: Computer, uid: string) => who.route('/memory/here', { id: by(who, uid).id });
  return { ...made, ids, keep };
}

describe('the daily tidy-up on both computers, of two notes that say the same', () => {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
  /** Each learned it before they synced. */
  async function twice(...texts: [string, string]) {
    const made = await world('team');
    const here = String(made.w.add(made.desk, texts[0]).uid);
    await pause();
    const there = String(made.w.add(made.lap, texts[1]).uid);
    return { ...made, here, there, all: [made.desk, made.lap, made.ben] };
  }

  it.each([
    ['both sent at once', false, false],
    ['the one that was learned first is sent last', true, false],
    ['the first one was pinned since', false, true],
  ])('%s: one of the two stays, the same one everywhere', async (_, late, pin) => {
    const { desk, lap, out, settle, here, there, all } = await twice(API, AGAIN);
    for (const who of late ? [lap, desk] : [desk, lap]) await out(who);
    await settle(...all);
    if (pin) {
      desk.memory.items.pin(by(desk, here).id, true, 'user');
      await settle(...all);
    }
    // In the same moment: neither has heard what the other one did.
    expect(daily(desk, [here, there]) + daily(lap, [here, there])).toBeGreaterThan(0);
    await settle(...all);
    for (const who of all) expect(active(who)).toEqual([pin ? API : AGAIN]);
  });

  it('where the server has it the other way round, both stay: what was learned last is never dropped', async () => {
    const { w, desk, lap, ben, out, settle } = await world('team');
    const old = String(w.add(desk, API).uid);
    await settle(desk, lap, ben);
    // A day without a network: a session changes the note, and later another one learns the newest.
    learn(desk, old, 'The API listens on port 7070');
    await pause();
    const last = String(w.add(desk, 'The API is listening on port 9090').uid);
    await pause();
    await out(desk);
    expect(daily(desk, [old, last])).toBe(0);
    expect(active(desk)).toContain('The API is listening on port 9090');
  });

  it('the background service: those that sync have their turn after a sync, once a day', async () => {
    const { w, desk, out, settle, here, there, all } = await twice(API, AGAIN);
    await settle(...all);
    const lines: string[] = [];
    const { memory } = desk;
    (memory as { embedder?: unknown }).embedder = { key: 'm' };
    const options = { memory, backups: w.dir, log: (line: string) => void lines.push(line) };
    const jobs = new Jobs({ ...options, events: { emit: () => {} }, llm: () => null } as never);
    const look = () => (jobs as unknown as { daily: () => Promise<void> }).daily();
    const alike = () => {
      for (const { id } of memory.items.list({})) memory.vectors.put('item', id, 'm', [1, 0]);
    };
    alike();
    setMeta(memory.db, 'daily', 'yesterday');
    // A sync before the day's first look, which makes a copy of the memory first.
    await out(desk);
    expect(active(desk)).toHaveLength(2);
    // Two that nobody else has are tidied at once, as ever.
    const mine = [w.add(desk, 'Backups go to walnut'), w.add(desk, 'The backups go to walnut')];
    alike();
    for (const { id } of mine) memory.vectors.put('item', id, 'm', [0, 1]);
    await look();
    expect(active(desk)).toHaveLength(3);
    expect([here, there].map((uid) => by(desk, uid).status)).toEqual(['active', 'active']);
    await out(desk);
    expect([here, there].map((uid) => by(desk, uid).status)).toEqual(['superseded', 'active']);
    expect(lines.join()).toMatch(/daily: merged 1, retired 0/);
    // When it fails, the sync does not.
    setMeta(memory.db, 'cloud.tidied', 'yesterday');
    const { vectors } = memory;
    const broken = { get: () => expect.fail('no vectors') };
    (memory as { vectors: unknown }).vectors = broken;
    await out(desk);
    expect(desk.sync.state).toBe('ok');
    (memory as { vectors: unknown }).vectors = vectors;
    const again = [API, AGAIN].map((text) => w.add(desk, `Again: ${text}`));
    alike();
    await out(desk);
    expect(again.map(({ uid }) => by(desk, uid!).status)).toEqual(['active', 'active']);
  });

  it('one that the team has is not dropped for one that nobody else has', async () => {
    const { w, desk, settle, here, there, all } = await twice('Backups go to walnut', API);
    await settle(...all);
    await pause();
    const alone = (text: string) => {
      const note = w.add(desk, text);
      desk.memory.db.prepare('DELETE FROM team_outbox WHERE uid = ?').run(note.uid!);
      return String(note.uid);
    };
    const mine = alone(AGAIN);
    expect(daily(desk, [there, mine], 'here')).toBe(0);
    // The other way round nobody loses it.
    desk.memory.items.pin(by(desk, here).id, true, 'user');
    expect(daily(desk, [here, alone('The backups go to walnut')], 'here')).toBe(1);
  });

  it('three in a row, of which the ends are not alike: the oldest one is not lost with the one between', async () => {
    const { w, desk, settle, all } = await twice('Backups go to walnut', 'Tests run with vitest');
    await settle(...all);
    const unsent = (text: string) => {
      const note = w.add(desk, text);
      desk.memory.db.prepare('DELETE FROM team_outbox WHERE uid = ?').run(note.uid!);
      return note.id;
    };
    const oldest = unsent('Staging runs on otter');
    await pause();
    const middle = w.add(desk, 'Staging and the API run on otter').id;
    await settle(desk);
    await pause();
    const newest = unsent('The API runs on badger');
    const vectors = new Map(
      [oldest, middle, newest].map((id, i) => {
        const angle = (i * Math.PI) / 9;
        return [id, new Float32Array([Math.cos(angle), Math.sin(angle)])];
      }),
    );
    const { db, items } = desk.memory;
    const tidy = (pairs: 'here' | 'all') =>
      consolidateDeterministic(db, items, { get: () => vectors } as never, 'm', Date.now(), pairs);
    expect(tidy('here').merged).toBe(0);
    expect(items.require(oldest).status).toBe('active');
    // Without a server the one between goes, and the oldest stands, as ever.
    expect(tidy('all').merged).toBe(1);
    expect([oldest, middle, newest].map((id) => items.require(id).status)).toEqual([
      'active',
      'superseded',
      'active',
    ]);
  });

  it('she signed out: nobody else decides about them, and the later one stays', async () => {
    const { desk, settle, here, there, all } = await twice(API, AGAIN);
    await settle(...all);
    // What the server said of them is here still, and so is what waits for it.
    learn(desk, here, 'The API listens on port 9090');
    expect(daily(desk, [here, there], 'here')).toBe(0);
    expect(daily(desk, [here, there], 'all')).toBe(1);
    expect(active(desk)).toEqual(['The API listens on port 9090']);
    expect(desk.memory.syncs!()).toBe(true);
    desk.sync.state = 'signed-out';
    expect(desk.memory.syncs!()).toBe(true);
    desk.sync.state = 'off';
    expect(desk.memory.syncs!()).toBe(false);
    desk.sync.signInKnown = false;
    expect(desk.memory.syncs!()).toBe(true);
  });
});

describe('other words beside a note on the server', () => {
  it('are no question when they are the same, and go when the note gets new ones', async () => {
    const { desk, lap, ben, blind, settle, rec, ids } = await world('team', API);
    const api = ids[0]!;
    learn(desk, api, 'The API listens on port 7070');
    learn(lap, api, 'The API listens on port 9090');
    await blind(desk);
    await blind(lap);
    // In that moment she could choose.
    expect(rec(api).data).toMatchObject({ conflict: { value: 'The API listens on port 9090' } });
    await settle(desk, lap, ben);
    // The change that came second stands, as ever, and nobody is asked about the same words twice.
    for (const who of [desk, lap, ben])
      expect(active(who)).toEqual(['The API listens on port 9090']);
    for (const who of [desk, lap]) expect(await asks(who)).toEqual([]);
    learn(desk, api, 'The API listens on port 6060');
    await settle(desk, lap, ben);
    expect(JSON.stringify(rec(api).data)).not.toMatch(/7070|9090/);
  });

  it('stay a question until she answers: the laptop was closed before it sent its own again', async () => {
    const { desk, lap, ben, blind, settle, rec, ids } = await world('team', API);
    const api = ids[0]!;
    learn(desk, api, 'The API listens on port 7070');
    learn(lap, api, 'The API listens on port 9090');
    await blind(desk);
    await blind(lap);
    await settle(desk, ben);
    // Neither a pin nor new words here say what becomes of the other ones.
    desk.memory.items.pin(by(desk, api).id, true, 'user');
    await settle(desk, ben);
    learn(desk, api, 'The API listens on port 6060');
    await settle(desk, ben);
    expect(rec(api).data).toMatchObject({ conflict: { value: 'The API listens on port 9090' } });
    expect(await asks(desk)).toHaveLength(1);
    await desk.route('/team/conflict', { uid: api, choice: 'other' });
    await settle(desk, ben);
    expect(active(ben)).toEqual(['The API listens on port 9090']);
  });

  it('stay a question when they only share an ordinary word with a note that she keeps', async () => {
    const { desk, lap, ben, blind, settle, rec, keep, ids } = await world(
      'team',
      API,
      'Invoices go out on Friday',
    );
    const [api, invoices] = ids as [string, string];
    learn(desk, api, 'The API listens on port 7070');
    learn(lap, api, 'The API listens on port 9090 since Friday');
    await blind(desk);
    await blind(lap);
    await keep(desk, invoices);
    await settle(desk, ben);
    expect(rec(api).data).toMatchObject({
      conflict: { value: 'The API listens on port 9090 since Friday' },
    });
    expect(await asks(desk)).toHaveLength(1);
  });

  it('go when they are of a note that she keeps, and after its change was taken back', async () => {
    const { desk, lap, ben, blind, settle, team, keep, ids } = await world('team', API, STAGING);
    const [api, staging] = ids as [string, string];
    // The tidy-up joins two notes, and at the same moment the laptop learns new words for one of them.
    const { batch } = await merge(desk, [api, staging], BOTH);
    learn(lap, api, 'The API listens on port 9090');
    await blind(lap);
    await blind(desk);
    await settle(desk, lap, ben);
    // She takes the tidy-up back, and keeps one of the two notes at the laptop.
    desk.memory.items.undo(batch);
    await settle(desk, lap, ben);
    await keep(lap, staging);
    await settle(desk, lap, ben);
    expect(team()).not.toContain('otter');
    for (const who of [desk, lap]) expect(by(who, staging).text).toBe(STAGING);
  });

  it('go with the same push in which she keeps the note, also while the other computer is closed', async () => {
    const { desk, lap, ben, due, blind, settle, team, rec, keep, ids } = await world(
      'team',
      API,
      STAGING,
    );
    const [api, staging] = ids as [string, string];
    // The desk joined the two and is closed at once: its words wait beside those of the laptop.
    await merge(desk, [api, staging], BOTH);
    const open = { status: 'active', supersededBy: null } as const;
    desk.memory.items.update(by(desk, staging).id, open, 'restore', 'user');
    learn(lap, api, 'The API listens on port 9090');
    await blind(lap);
    await blind(desk);
    await settle(lap, ben);
    expect(rec(api).data).toMatchObject({ conflict: { value: BOTH } });
    await keep(lap, staging);
    due(lap);
    await lap.sync.push();
    expect(team()).not.toContain('otter');
    expect(rec(api).data.text).toBe('The API listens on port 9090');
    // It is no word of hers that she shares this note by itself (`sharedByAct`).
    expect(rec(api).data.conflict).not.toBeNull();
  });

  it('that an older MyPi left there: those of a kept note go with the first sync, once', async () => {
    const { desk, lap, ben, settle, rec, keep, w, ids } = await world('team', API, STAGING, TESTS);
    const [api, staging, tests] = ids as [string, string, string];
    await keep(lap, staging);
    await settle(desk, lap, ben);
    const left = (uid: string, value: string, seq: number) => {
      const record = [...w.fake.records.values()].find((r) => r.uid === uid)!;
      const conflict = { field: 'text', value, by: w.a.id, at: 1 };
      const data = { ...record.data, conflict };
      Object.assign(record, { data, version: record.version + 1, seq });
    };
    left(api, BOTH, 5_000_000);
    left(tests, 'Tests run with jest', 5_000_001);
    await settle(desk, lap, ben);
    expect(JSON.stringify(rec(api).data)).not.toContain('otter');
    const versions = [api, tests].map((uid) => rec(uid).version);
    await settle(desk, lap, ben);
    expect([api, tests].map((uid) => rec(uid).version)).toEqual(versions);
    // The other one is a question, as it was.
    expect(rec(tests).data).toMatchObject({ conflict: { value: 'Tests run with jest' } });
  });
});

it('a note corrected on one computer stays corrected, whatever the tidy-up does on the other', async () => {
  const { desk, lap, ben, out, settle, ids } = await world('team', API, STAGING);
  const [api, staging] = ids as [string, string];
  await merge(desk, [api, staging], BOTH);
  await correct(lap, staging, 'Staging runs on badger');
  await out(lap);
  await settle(desk, lap, ben);
  for (const who of [desk, lap, ben])
    expect(active(who).filter((text) => text === STAGING)).toEqual([]);
});
