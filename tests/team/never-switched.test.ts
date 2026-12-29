import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeProject } from '@mypi/memory';
import {
  annsComputers,
  inUse,
  note,
  offline,
  settle,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// For somebody who never says `mypi cloud off` or `on`, all is as before 0.35.8: then her computers bring the same notes in
// any order, and merge them by their parts. Here they do not.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let [desk, lap] = [undefined, undefined] as unknown as [Computer, Computer];
beforeEach(async () => {
  ann = await annsComputers();
  [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
});
afterEach(() => ann.close());
const [OLD, SHOP] = ['github.com/acme/old-shop', 'github.com/acme/shop'];

/** Nobody is signed in there. Returns how she signs in again. */
async function signedOut(who: Computer) {
  const config = join(who.root, 'config');
  cpSync(config, `${config}-before`, { recursive: true });
  rmSync(config, { recursive: true, force: true });
  await who.route('/team/reload').catch(() => {});
  return async () => {
    cpSync(`${config}-before`, config, { recursive: true });
    await who.route('/team/reload');
  };
}

it.each(['the old one into the new one', 'the new one into the old one'])(
  'she merged two projects before she signed in (%s): the notes of both arrive',
  async (how) => {
    const signIn = await signedOut(desk);
    const old = await ann.repository(OLD, 'desk', 'old-shop');
    const shop = await ann.repository(SHOP, 'desk', 'shop');
    note(desk, old, 'Tea is sold by weight');
    note(desk, shop, 'The shop opens at nine');
    const ids = [old, shop].map((at) => desk.memory.project(at).id);
    const [from, into] = how.startsWith('the old') ? ids : ids.reverse();
    changeProject(desk.memory.db, { action: 'merge', from, into });
    // Her laptop has both, each as its own project.
    const copies = [ann.clone(old, OLD, 'lap', 'old-shop'), ann.clone(shop, SHOP, 'lap', 'shop')];
    for (const at of copies) await work(lap, at);
    note(lap, copies[0]!, 'The old shop is closed on Mondays');
    note(lap, copies[1]!, 'The shop has a blog');
    await settle(lap);
    await signIn();
    for (const at of [old, shop]) await work(desk, at);
    await settle(desk, lap, desk, lap);
    const all = [
      'Tea is sold by weight',
      'The old shop is closed on Mondays',
      'The shop has a blog',
      'The shop opens at nine',
    ];
    expect(inUse(desk)).toEqual(all);
    expect(inUse(lap)).toEqual(all);
    expect(ann.words()).toEqual(all);
  },
);

describe('a note that both computers have', () => {
  let [here, there] = [0, 0];
  beforeEach(async () => {
    const at = await ann.repository(SHOP, 'desk', 'shop');
    const mine = note(desk, at, 'The shop opens at nine');
    await work(desk, at);
    await settle(desk);
    await work(lap, ann.clone(at, SHOP, 'lap', 'shop'));
    await settle(lap, desk);
    [here, there] = [mine.id, lap.sync.itemOf(mine.uid!)!.id];
  });
  const words = (who: Computer, id: number, text: string) =>
    who.memory.items.update(id, { text }, 'edit', 'user');

  it('new words that she took back do not return, when the laptop keeps the note to her computers', async () => {
    words(desk, here, 'The shop opens at ten');
    await settle(desk);
    expect(ann.words()).toEqual(['The shop opens at ten']);
    const online = offline(desk);
    desk.memory.items.undo();
    await lap.route('/memory/private', { id: there });
    await settle(lap);
    online();
    await settle(desk, lap, desk, lap);
    for (const who of [desk, lap]) expect(inUse(who)).toEqual(['The shop opens at nine']);
  });

  it('kept at both, and written anew at both: one wording counts, and the other is its earlier one', async () => {
    const online = offline(desk);
    await desk.route('/memory/private', { id: here });
    words(desk, here, 'The shop opens at ten');
    await lap.route('/memory/private', { id: there });
    words(lap, there, 'The shop opens at noon');
    await settle(lap);
    online();
    await settle(desk, lap, desk, lap);
    expect(inUse(desk)).toHaveLength(1);
    expect(inUse(lap)).toEqual(inUse(desk));
    expect(ann.words()).toEqual(['The shop opens at noon', 'The shop opens at ten']);
  });
});
