import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeProject } from '@mypi/memory';
import { mergeAsShown } from '../helpers/team-person.js';
import { git } from '../helpers/tmp.js';
import {
  annsComputers,
  asleep,
  note,
  notesIn,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// `mypi cloud on` (0.35.8) sends all that is here, however this computer heard that the project syncs. And a word is about
// the project that she said it of, not about another one that has to do with it since.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let [desk, lap] = [undefined, undefined] as unknown as [Computer, Computer];
beforeEach(async () => {
  ann = await annsComputers();
  [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
});
afterEach(() => ann.close());
const [SITE, SHOP] = ['github.com/acme/site', 'github.com/acme/shop'];
const syncs = { off: false, personal: true, synced: expect.any(String) as string };
const keep = (who: Computer, id: number) => who.route('/memory/private', { id });

it('what stayed at the desk, when the laptop had brought the project first', async () => {
  // At the desk the shop stands in the folder of the site, which is off.
  const at = await ann.repository(SITE, 'desk', 'work');
  note(desk, at, 'The site has a port');
  await work(desk, at);
  await settle(desk, lap);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk, lap);
  git(at, 'remote', 'set-url', 'origin', 'git@github.com:acme/shop.git');
  git(at, 'commit', '-q', '--amend', '--reset-author', '-m', 'the shop');
  asleep(desk);
  await work(desk, at);
  note(desk, at, 'The shop sells tea');
  const copy = ann.clone(at, SHOP, 'lap', 'shop');
  note(lap, copy, 'The shop opens at nine');
  await work(lap, copy);
  await settle(lap);
  expect(ann.words()).toEqual(['The shop opens at nine']);
  // It hears of that with her word.
  expect(await desk.route('/cloud/on', { cwd: at })).toMatchObject({ added: ['shop'] });
  await settle(desk, lap, desk);
  expect(ann.words()).toEqual(['The shop opens at nine', 'The shop sells tea']);
  expect(notesIn(lap, copy)).toEqual(['The shop opens at nine', 'The shop sells tea']);
  expect(await where(desk, at)).toMatchObject(syncs);
});

it('`--all` takes its time: what she switches off meanwhile stays off', async () => {
  asleep(desk);
  const folders: string[] = [];
  for (const name of ['one', 'two', 'three']) {
    const at = await ann.repository(`github.com/acme/${name}`, 'desk', name);
    folders.push(at);
    note(desk, at, `Fact about ${name}`);
    await work(desk, at);
    await settle(desk);
    await desk.route('/cloud/off', { cwd: at });
  }
  expect(ann.words()).toEqual([]);
  // The first of them takes a while.
  const { request } = desk.sync.api!;
  let first: () => void = () => {};
  let go: () => void = () => {};
  const began = new Promise<void>((done) => (first = done));
  const held = new Promise<void>((done) => (go = done));
  desk.sync.api!.request = (async (method: string, path: string, ...more: []) => {
    if (path === 'projects') await (first(), held);
    return request.call(desk.sync.api, method, path, ...more);
  }) as never;
  const all = desk.route('/cloud/on', { all: true });
  await began;
  await desk.route('/cloud/off', { cwd: folders[2] });
  go();
  expect(await all).toMatchObject({ added: ['one', 'two'] });
  await settle(desk);
  expect(ann.words()).toEqual(['Fact about one', 'Fact about two']);
  expect(await where(desk, folders[2]!)).toMatchObject({ off: true });
});

describe('she merged a project that is off into one that syncs, at the desk', () => {
  let [old, shop] = ['', ''];
  let copies: string[] = [];
  beforeEach(async () => {
    old = await ann.repository(SITE, 'desk', 'site');
    shop = await ann.repository(SHOP, 'desk', 'shop');
    await keep(desk, note(desk, old, 'The client pays late').id);
    note(desk, old, 'Tea is sold by weight');
    note(desk, shop, 'The shop opens at nine');
    session(desk, old, 'A session at the site');
    for (const at of [old, shop]) await work(desk, at);
    await settle(desk, lap);
    copies = [ann.clone(old, SITE, 'lap', 'site'), ann.clone(shop, SHOP, 'lap', 'shop')];
    for (const at of copies) await work(lap, at);
    await settle(lap, desk);
    await desk.route('/cloud/off', { cwd: old });
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual(['The shop opens at nine']);
    const [from, into] = [desk.memory.project(old).id, desk.memory.project(shop).id];
    changeProject(desk.memory.db, { action: 'merge', from, into });
    await settle(desk);
  });
  const ALL = ['Tea is sold by weight', 'The client pays late', 'The shop opens at nine'];

  it('all of it syncs with that one, and the laptop, which knows nothing of it, takes nothing away', async () => {
    expect(ann.words()).toEqual(ALL);
    await settle(lap, desk, lap);
    expect(ann.words()).toEqual(ALL);
    expect(ann.words('summary')).toEqual(['A session at the site']);
  });

  it('"off", said of the old one at the laptop, is not said of that one', async () => {
    await settle(lap, desk);
    // A minute later: it is a word of its own.
    const { now } = Date;
    Date.now = () => now() + 60_000;
    try {
      await lap.route('/cloud/off', { cwd: copies[0] });
      await settle(lap, desk, lap);
    } finally {
      Date.now = now;
    }
    expect(await where(desk, shop)).toMatchObject(syncs);
    expect(await where(lap, copies[1]!)).toMatchObject(syncs);
    expect(ann.words()).toContain('The shop opens at nine');
  });
});

it('and a folder that had become that project before: "off" of it at the laptop is not said of the new one either', async () => {
  const old = ann.folder('desk', 'site');
  note(desk, old, 'Tea is sold by weight');
  await work(desk, old);
  await settle(desk, lap);
  const copy = ann.folder('lap', 'site');
  await work(lap, copy);
  await lap.route('/cloud/link', { cwd: copy });
  await settle(lap, desk);
  await desk.route('/cloud/off', { cwd: old });
  await settle(desk, lap);
  // At the desk the folder becomes a repository, and that one is merged into the shop.
  git(old, 'init', '-q');
  git(old, 'config', 'user.email', 'a@b.c');
  git(old, 'config', 'user.name', 'a');
  git(old, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(old, 'remote', 'add', 'origin', 'git@github.com:acme/site.git');
  await work(desk, old);
  const shop = await ann.repository(SHOP, 'desk', 'shop');
  note(desk, shop, 'The shop opens at nine');
  await work(desk, shop);
  await settle(desk, lap);
  const [from, into] = [desk.memory.project(old).id, desk.memory.project(shop).id];
  changeProject(desk.memory.db, { action: 'merge', from, into });
  await settle(desk);
  const { now } = Date;
  Date.now = () => now() + 60_000;
  try {
    await lap.route('/cloud/off', { cwd: copy });
    await settle(lap, desk, lap);
  } finally {
    Date.now = now;
  }
  expect(await where(desk, shop)).toMatchObject(syncs);
  expect(ann.words()).toContain('The shop opens at nine');
});

it('a plain folder that syncs becomes the repository that is off: what it had sent stays there', async () => {
  const site = await ann.repository(SITE, 'lap', 'site');
  note(lap, site, 'From the laptop');
  await work(lap, site);
  await settle(lap, desk);
  await lap.route('/cloud/off', { cwd: site });
  await settle(lap, desk);
  const at = ann.folder('desk', 'draft');
  note(desk, at, 'Open in the folder');
  await keep(desk, note(desk, at, 'Kept in the folder').id);
  session(desk, at, 'A session in the folder');
  await work(desk, at);
  await settle(desk);
  const all = () => [...ann.words(), ...ann.words('summary')];
  const before = ['Kept in the folder', 'Open in the folder', 'A session in the folder'];
  expect(all()).toEqual(before);
  git(at, 'init', '-q');
  git(at, 'config', 'user.email', 'a@b.c');
  git(at, 'config', 'user.name', 'a');
  git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(at, 'remote', 'add', 'origin', 'git@github.com:acme/site.git');
  await work(desk, at);
  await settle(desk, lap, desk);
  // The repository is off. The folder never was.
  expect(await where(desk, at)).toMatchObject({ off: true, synced: null });
  expect(all()).toEqual(before);
});

describe('its name changed around "off"', () => {
  const words = (who: Computer, at: string, from: string, text: string) => {
    const all = who.memory.items.list({ project: who.memory.project(at).id, limit: 9 });
    const one = all.find((item) => item.text === from)!;
    who.memory.items.update(one.id, { text }, 'edit', 'user');
  };

  it.each(['a linked folder', 'a repository without an address'])(
    '%s gets an address at the desk, and is on again: old notes go on between both computers',
    async (kind) => {
      const plain = kind === 'a linked folder';
      const at = plain ? ann.folder('desk', 'site') : await ann.repository(null, 'desk', 'site');
      note(desk, at, 'Tea is sold by weight');
      await work(desk, at);
      await settle(desk, lap);
      const copy = plain ? ann.folder('lap', 'site') : ann.clone(at, null, 'lap', 'site');
      await work(lap, copy);
      if (plain) await lap.route('/cloud/link', { cwd: copy });
      await settle(lap, desk);
      await desk.route('/cloud/off', { cwd: at });
      await settle(desk, lap);
      if (plain) {
        git(at, 'init', '-q');
        git(at, 'config', 'user.email', 'a@b.c');
        git(at, 'config', 'user.name', 'a');
        git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
      }
      git(at, 'remote', 'add', 'origin', 'git@github.com:acme/site.git');
      await work(desk, at);
      await desk.route('/cloud/on', { cwd: at });
      await settle(desk, lap, desk);
      await work(lap, copy);
      words(lap, copy, 'Tea is sold by weight', 'Tea is sold by the cup');
      note(lap, copy, 'Written at the laptop');
      await settle(lap, desk, lap);
      const all = ['Tea is sold by the cup', 'Written at the laptop'];
      expect(notesIn(desk, at)).toEqual(all);
      expect(ann.words()).toEqual(all);
      words(desk, at, 'Tea is sold by the cup', 'Tea is sold by the pot');
      await settle(desk, lap);
      expect(notesIn(lap, copy)).toEqual(['Tea is sold by the pot', 'Written at the laptop']);
    },
  );

  it('she merged it into one that syncs, at the desk: her new words at the laptop reach that one', async () => {
    const old = await ann.repository(SITE, 'desk', 'site');
    const shop = await ann.repository(SHOP, 'desk', 'shop');
    note(desk, old, 'Tea is sold by weight');
    note(desk, shop, 'The shop opens at nine');
    for (const at of [old, shop]) await work(desk, at);
    await settle(desk, lap);
    const copies = [ann.clone(old, SITE, 'lap', 'site'), ann.clone(shop, SHOP, 'lap', 'shop')];
    for (const at of copies) await work(lap, at);
    await settle(lap, desk);
    await desk.route('/cloud/off', { cwd: old });
    await settle(desk, lap);
    const [from, into] = [desk.memory.project(old).id, desk.memory.project(shop).id];
    changeProject(desk.memory.db, { action: 'merge', from, into });
    await settle(desk, lap, desk);
    // It is a note of the shop there, too.
    words(lap, copies[1]!, 'Tea is sold by weight', 'Tea is sold by the cup');
    await settle(lap, desk);
    expect(notesIn(desk, shop)).toEqual(['Tea is sold by the cup', 'The shop opens at nine']);
  });
});

it('"off" after a merge on the server takes what is of the old project, too', async () => {
  const old = await ann.repository(SITE, 'desk', 'site');
  const shop = await ann.repository(SHOP, 'desk', 'shop');
  await keep(desk, note(desk, old, 'The client pays late').id);
  session(desk, old, 'A session at the site');
  note(desk, shop, 'The shop opens at nine');
  for (const at of [old, shop]) await work(desk, at);
  await settle(desk);
  await mergeAsShown(desk, desk.memory.project(old).id, desk.memory.project(shop).id);
  await settle(desk, lap);
  expect(ann.words('summary')).toEqual(['A session at the site']);
  await desk.route('/cloud/off', { cwd: shop });
  await settle(desk);
  expect([...ann.words(), ...ann.words('summary')]).toEqual([]);
});
