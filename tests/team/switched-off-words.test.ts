import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  annsComputers,
  asleep,
  note,
  notesIn,
  offline,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// "Off" and "on" are words with a time, and the newest one counts (0.35.8), whichever computer brings it, and whenever.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let [desk, lap] = [undefined, undefined] as unknown as [Computer, Computer];
let [at, copy] = ['', ''];
const SITE = 'github.com/acme/site';
const BEFORE = 'Written before';
beforeEach(async () => {
  ann = await annsComputers();
  [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, BEFORE);
  await work(desk, at);
  await settle(desk, lap);
  copy = ann.clone(at, SITE, 'lap', 'site');
  await work(lap, copy);
  await settle(lap, desk);
  expect([notesIn(lap, copy), ann.words()]).toEqual([[BEFORE], [BEFORE]]);
});
afterEach(() => ann.close());
/** Whether it is off, for both computers and for the server. */
async function off() {
  const [here, there] = [await where(desk, at), await where(lap, copy)];
  expect(there.off).toBe(here.off);
  expect(ann.words()).toEqual(here.off ? [] : [BEFORE]);
  return here.off;
}
/** All computers of a test are one process. What the desk does here, it does with a clock of its own. */
async function withClock<T>(hours: number, act: () => Promise<T>) {
  const real = Date.now;
  Date.now = () => real() + hours * 3_600_000;
  try {
    return await act();
  } finally {
    Date.now = real;
  }
}

it('off at the desk, on at the laptop, off again at the desk', async () => {
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk, lap);
  expect(await off()).toBe(true);
  await lap.route('/cloud/on', { cwd: copy });
  await settle(lap, desk);
  expect(await off()).toBe(false);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk, lap);
  expect(await off()).toBe(true);
});

it('"off" at the desk without a network is older than what she said at the laptop since', async () => {
  const online = offline(desk);
  await desk.route('/cloud/off', { cwd: at });
  // At the laptop it still syncs. She switches it off there too, thinks again, and turns it on.
  await lap.route('/cloud/off', { cwd: copy });
  await lap.route('/cloud/on', { cwd: copy });
  await settle(lap);
  online();
  await settle(desk, lap, desk);
  expect(await off()).toBe(false);
});

it('and so is what MyPi before 0.35.8 wrote down at the laptop: it has no time', async () => {
  const { id } = lap.memory.project(copy);
  ann.stop(lap);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk);
  await desk.route('/cloud/on', { cwd: at });
  await settle(desk);
  // She had run `mypi cloud off` there too, as the guide said then.
  lap = await ann.computer('lap', (memory) => {
    memory.db
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('cloud.off', ?)")
      .run(JSON.stringify([id]));
  });
  await settle(lap, desk);
  expect(await off()).toBe(false);
});

it.each([-26, 26])(
  'the clock of a computer may be wrong by %i hours: what is told goes by its age',
  async (hours) => {
    // A real server is in this process as well, and would have the clock of the desk.
    if (!ann.server.fake) return;
    const atDesk = <T>(act: () => Promise<T>) => withClock(hours, act);
    ann.server.fake.now = Date.now;
    await atDesk(() => desk.route('/cloud/off', { cwd: at }));
    await atDesk(() => settle(desk));
    await settle(lap);
    expect(ann.words()).toEqual([]);
    await lap.route('/cloud/on', { cwd: copy });
    await settle(lap);
    await atDesk(() => settle(desk));
    await settle(lap);
    expect(await atDesk(() => where(desk, at))).toMatchObject({ off: false, personal: true });
    expect(ann.words()).toEqual([BEFORE]);
    // And without a network: she says "off" at the desk, and "on" at the laptop after that.
    const online = offline(desk);
    await atDesk(() => desk.route('/cloud/off', { cwd: at }));
    await new Promise((done) => setTimeout(done, 20));
    await lap.route('/cloud/off', { cwd: copy });
    await lap.route('/cloud/on', { cwd: copy });
    online();
    await atDesk(() => settle(desk));
    await settle(lap);
    expect(ann.words()).toEqual([BEFORE]);
    expect(await where(lap, copy)).toMatchObject({ off: false, personal: true });
  },
);

it('"on" at the desk while the server does not answer: it is told later, and the project is back', async () => {
  asleep(desk);
  await lap.route('/cloud/off', { cwd: copy });
  await settle(lap);
  const online = offline(desk);
  // The desk has not heard of "off", and for it the project syncs still.
  expect(await desk.route('/cloud/on', { cwd: at })).toEqual({ added: [], later: 'site' });
  await expect(desk.route('/cloud/on', { cwd: at, all: true })).rejects.toThrow('does not answer');
  online();
  await settle(desk, lap, desk);
  expect(await off()).toBe(false);
});

it('"on" where it syncs already is a word too: "off" at a laptop without a network was said before', async () => {
  const online = offline(lap);
  await withClock(-0.1, () => lap.route('/cloud/off', { cwd: copy }));
  expect(await desk.route('/cloud/on', { cwd: at })).toMatchObject({ added: [] });
  online();
  await settle(lap, desk, lap);
  expect(await off()).toBe(false);
});

it('"off", said once more without a network, counts from that moment', async () => {
  await lap.route('/cloud/off', { cwd: copy });
  await settle(lap, desk);
  asleep(lap);
  await desk.route('/cloud/on', { cwd: at });
  // The laptop does not know of that. She says it again there, on the train.
  const online = offline(lap);
  expect(await lap.route('/cloud/off', { cwd: copy })).toMatchObject({ later: true });
  online();
  await settle(lap, desk, lap);
  expect(await off()).toBe(true);
});

describe('a clock that is set right in between', () => {
  it.each([-3, 3])(
    'of a computer, by %i hours: off and on while it slept, and its summaries go again',
    async (hours) => {
      if (!ann.server.fake) return;
      ann.server.fake.now = Date.now;
      // The laptop has not heard of what the desk sent last.
      asleep(lap);
      await withClock(hours, async () => {
        await desk.route('/cloud/off', { cwd: at });
        await desk.route('/cloud/on', { cwd: at });
        session(desk, at, 'A session at the desk');
        await settle(desk);
      });
      expect(ann.words('summary')).toEqual(['A session at the desk']);
      asleep(desk);
      await lap.route('/cloud/off', { cwd: copy });
      expect(ann.words('summary')).toEqual([]);
      await lap.route('/cloud/on', { cwd: copy });
      await settle(desk, lap);
      expect(ann.words('summary')).toEqual(['A session at the desk']);
      expect(await off()).toBe(false);
    },
  );

  it('of the server: "on" was said ten minutes in the future, and "off" since then counts', async (ctx) => {
    const { fake } = ann.server;
    if (!fake) return ctx.skip();
    const right = Date.now;
    fake.now = () => right() + 600_000;
    await desk.route('/cloud/off', { cwd: at });
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk, lap);
    fake.now = right;
    await desk.route('/cloud/off', { cwd: at });
    await settle(desk, lap, desk);
    expect(await off()).toBe(true);
    await lap.route('/cloud/on', { cwd: copy });
    await settle(lap, desk);
    expect(await off()).toBe(false);
  });
});

it('"on" that the server did not answer, and "off" at the laptop since: that is the last word, for a linked folder too', async (ctx) => {
  const { fake } = ann.server;
  if (!fake) return ctx.skip();
  const [here, there] = [ann.folder('desk', 'draft'), ann.folder('lap', 'draft')];
  note(desk, here, 'Written in the folder');
  await work(desk, here);
  await settle(desk, lap);
  await work(lap, there);
  await lap.route('/cloud/link', { cwd: there });
  await settle(lap, desk);
  asleep(desk);
  // It did what was asked, and nobody heard so.
  const online = offline(desk);
  await desk.route('/cloud/on', { cwd: here });
  await lap.route('/cloud/off', { cwd: there });
  online();
  await settle(desk, lap, desk);
  expect(await where(desk, here)).toMatchObject({ off: true, synced: null });
  expect(await where(lap, there)).toMatchObject({ off: true, synced: null });
  expect(ann.words()).toEqual([BEFORE]);
});
