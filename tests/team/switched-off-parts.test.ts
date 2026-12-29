import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryItem } from '@mypi/shared';
import {
  annsComputers,
  asleep,
  inUse,
  note,
  offline,
  settle,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// Off, and on again (0.35.8): her computers bring the notes that each has, in any order. Of every part of a note the one that
// she changed last counts: its words, whether it is in use and by what it was replaced, its type, its paths.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let [desk, lap] = [undefined, undefined] as unknown as [Computer, Computer];
let [at, copy, uid] = ['', '', ''];
const SITE = 'github.com/acme/site';
const OLD = 'The port is 8080';
const NEW = 'The port is 9443';
/** Both have the note, and everybody knows of everything. */
async function both(kept = false) {
  ann = await annsComputers();
  [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  at = await ann.repository(SITE, 'desk', 'site');
  copy = ann.clone(at, SITE, 'lap', 'site');
  const mine = note(desk, at, OLD);
  if (kept) await desk.route('/memory/private', { id: mine.id });
  await work(desk, at);
  await settle(desk);
  await work(lap, copy);
  await settle(lap, desk);
  expect(inUse(lap)).toEqual([OLD]);
  uid = mine.uid!;
}
const itsNote = (who: Computer) => who.sync.itemOf(uid)!;
const change = (who: Computer, patch: Partial<MemoryItem>) =>
  who.memory.items.update(itsNote(who).id, patch as never, 'edit', 'user');
const says = (who: Computer, word: 'on' | 'off') =>
  who.route(`/cloud/${word}`, { cwd: who === desk ? at : copy });
/** What counts of the note on a computer. */
const parts = (who: Computer) => {
  const { text, status, type, paths } = itsNote(who);
  return { text, status, type, paths: paths?.length ? paths : null };
};
/** On each computer, and on the server. */
function everywhere(is: Partial<ReturnType<typeof parts>>) {
  for (const who of [desk, lap]) expect(parts(who)).toMatchObject(is);
  const record = ann.server.records().find((r) => r.uid.startsWith(uid) && !r.deleted);
  expect(record?.data).toMatchObject(is);
}
beforeEach(() => both());
afterEach(() => ann.close());

describe('the laptop changed it and sent that; "off" is the first word at the desk, which was closed', () => {
  const CHANGES = {
    'marked wrong': { status: 'retired' },
    pinned: { status: 'pinned' },
    'limited to a folder': { paths: ['src/db/'] },
    'called a decision': { type: 'decision' },
    'written anew': { text: NEW },
  } as const;
  it.each(
    (Object.keys(CHANGES) as (keyof typeof CHANGES)[]).flatMap((what) =>
      (['desk', 'laptop'] as const).map((where) => [what, where] as const),
    ),
  )('%s, and "on" at the %s', async (what, where) => {
    asleep(desk);
    change(lap, CHANGES[what] as never);
    await settle(lap);
    await says(desk, 'off');
    await settle(lap, desk);
    expect(ann.words()).toEqual([]);
    await says(where === 'desk' ? desk : lap, 'on');
    await settle(desk, lap, desk);
    everywhere(CHANGES[what] as never);
  });

  it.each(['desk', 'laptop'])('corrected by a new note, and "on" at the %s', async (where) => {
    asleep(desk);
    lap.memory.items.supersede(itsNote(lap).id, NEW, 'user');
    await settle(lap);
    await says(desk, 'off');
    await settle(lap, desk);
    await says(where === 'desk' ? desk : lap, 'on');
    await settle(desk, lap, desk);
    for (const who of [desk, lap]) expect(inUse(who)).toEqual([NEW]);
    everywhere({ text: OLD, status: 'superseded' });
  });
});

describe('both changed it while it was off', () => {
  beforeEach(async () => {
    await says(desk, 'off');
    await settle(desk, lap);
  });

  it.each(['desk', 'laptop'])(
    'its words at one computer and its state at the other: both count ("on" at the %s)',
    async (where) => {
      change(desk, { text: NEW });
      change(lap, { status: 'pinned' });
      await says(where === 'desk' ? desk : lap, 'on');
      await settle(desk, lap, desk);
      everywhere({ text: NEW, status: 'pinned' });
    },
  );

  it.each(['desk', 'laptop'])(
    'its words at both: the last ones count ("on" at the %s)',
    async (where) => {
      change(lap, { text: 'The port is 9000' });
      // By the clock, and not by who is faster.
      const { now } = Date;
      Date.now = () => now() + 1000;
      change(desk, { text: NEW });
      Date.now = now;
      await says(where === 'desk' ? desk : lap, 'on');
      await settle(desk, lap, desk);
      everywhere({ text: NEW });
    },
  );
});

it('her words from before "off", which a laptop without a network could not send, are newer than those there', async () => {
  const online = offline(lap);
  change(lap, { text: NEW });
  // At the desk another part of the note was changed later, and that was sent.
  change(desk, { status: 'pinned' });
  await settle(desk);
  await says(desk, 'off');
  await says(desk, 'on');
  await settle(desk);
  expect(ann.words()).toEqual([OLD]);
  online();
  await settle(lap, desk, lap);
  everywhere({ text: NEW, status: 'pinned' });
});

it('she kept it to herself at the laptop, and had given it new words at the desk before', async () => {
  const online = offline(desk);
  change(desk, { text: NEW });
  await lap.route('/memory/private', { id: itsNote(lap).id });
  await settle(lap);
  await says(lap, 'off');
  online();
  await says(desk, 'on');
  await settle(desk, lap, desk);
  everywhere({ text: NEW });
  expect(ann.words()).toEqual([NEW]);
  expect(itsNote(desk).privateTo).toBe('me');
});

it('three computers: the laptop keeps the note, the desk has the newest words, and the third did nothing for weeks', async () => {
  const third = await ann.computer('third');
  const there = ann.clone(at, SITE, 'third', 'site');
  await work(third, there);
  await settle(third);
  change(third, { text: 'The port is 9000' });
  await settle(third, desk, lap);
  await says(desk, 'off');
  await settle(desk, lap, third);
  await lap.route('/memory/private', { id: itsNote(lap).id });
  change(desk, { text: NEW });
  await third.route('/cloud/on', { cwd: there });
  await settle(third, desk, lap, third, desk, lap);
  for (const who of [desk, lap, third]) expect(inUse(who)).toEqual([NEW]);
  expect(ann.words()).toEqual([NEW]);
});

it('kept, and shared again, before it was off: the newest words count when she keeps it once more', async () => {
  await desk.route('/memory/private', { id: itsNote(desk).id });
  await settle(desk, lap);
  await desk.route('/memory/share', { id: itsNote(desk).id }).catch(() => {});
  await settle(desk, lap, desk);
  await says(desk, 'off');
  await settle(desk, lap);
  await desk.route('/memory/private', { id: itsNote(desk).id });
  change(lap, { text: NEW });
  await says(desk, 'on');
  await settle(desk, lap, desk, lap);
  for (const who of [desk, lap]) expect(inUse(who)).toEqual([NEW]);
});
