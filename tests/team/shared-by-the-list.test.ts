import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '../helpers/backend.js';
import { git, gitRepo } from '../helpers/tmp.js';
import {
  annsComputers,
  note,
  notesIn,
  settle,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// What a team gets when Ann shares a project with it (0.35.7): the notes on the list, and no other word of hers. These
// also run against a real server. The many ways in between are in what-a-team-gets.test.ts.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let team: { id: string; slug: string };
let ben: { token: string; id: string };
const API = 'github.com/acme/api';
beforeEach(async () => {
  ann = await annsComputers();
  ben = await ann.server.person('Ben', 'ben@example.com');
  team = (await api<typeof team>(ann.server.base, ben.token, 'POST', 'teams', { name: 'Acme' }, 3))
    .body;
  await ann.server.joinTeam!(team.id, ann.ann.id);
});
afterEach(() => ann.close());

/** All that Ben can read, as his computer asks for it. */
const bens = async () =>
  (
    await api<{ records: { deleted: boolean; data: { text?: string } }[] }>(
      ann.server.base,
      ben.token,
      'GET',
      'pull',
      undefined,
      3,
    )
  ).body.records
    .filter((r) => !r.deleted && r.data.text)
    .map((r) => r.data.text!)
    .sort();
const bensProject = () =>
  api(
    ann.server.base,
    ben.token,
    'POST',
    'projects',
    { name: 'api', remote: API, team: team.id },
    3,
  );
const list = async (who: Computer, cwd: string) =>
  who.route<{ groups: { shared: { text: string }[] }; print: string }>('/team/share/preview', {
    cwd,
    team: team.slug,
  });
/** She reads the list, and says yes to it. */
async function share(who: Computer, cwd: string) {
  const { groups, print } = await list(who, cwd);
  await who.route('/team/share', { cwd, team: team.slug, print });
  return groups.shared.map((n) => n.text).sort();
}

it('the words she corrected and what she marked wrong are not on it, and stay with her', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(API, 'desk', 'api');
  const first = note(desk, at, 'The parser is a mess, and Ben wrote it');
  const wrong = note(desk, at, 'The deploy script never worked');
  note(desk, at, 'Staging runs on port 4310');
  await work(desk, at);
  await settle(desk);
  desk.memory.items.supersede(first.id, 'The parser needs work', 'user correction');
  desk.memory.items.update(wrong.id, { status: 'retired' }, 'retire', 'user');
  await settle(desk);
  const read = await share(desk, at);
  await settle(desk);
  expect(read).toEqual(['Staging runs on port 4310', 'The parser needs work']);
  expect(await bens()).toEqual(read);
  // She has them, and can bring one back. It is not shared by that.
  desk.memory.items.update(wrong.id, { status: 'active' }, 'restore', 'user');
  await settle(desk);
  expect(notesIn(desk, at)).toContain('The deploy script never worked');
  expect(await bens()).toEqual(read);
});

it('a note that waited on her laptop was not on it', async () => {
  const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  const at = await ann.repository(API, 'desk', 'api');
  note(desk, at, 'Staging runs on port 4310');
  await work(desk, at);
  await settle(desk, lap);
  // The laptop has no network, and an agent goes on there.
  lap.sync.stop();
  const copy = ann.clone(at, API, 'lap', 'api');
  const waits = note(lap, copy, 'The parser is a mess, and Ben wrote it');
  await share(desk, at);
  await lap.route('/team/reload');
  await settle(lap, desk);
  lap.memory.items.pin(waits.id, true, 'user');
  await settle(lap, desk);
  expect(await bens()).toEqual(['Staging runs on port 4310']);
  expect(notesIn(lap, copy)).toEqual([
    'Staging runs on port 4310',
    'The parser is a mess, and Ben wrote it',
  ]);
  // There it is on the list, the next time she looks.
  expect(await share(lap, copy)).toContain('The parser is a mess, and Ben wrote it');
  await settle(lap);
  expect(await bens()).toHaveLength(2);
});

it.each(['corrected', 'said better, in place'] as const)(
  'nor were new words that waited there (%s): the team has those that she read, until she shares the others',
  async (how) => {
    const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
    const at = await ann.repository(API, 'desk', 'api');
    note(desk, at, 'The parser needs work');
    await work(desk, at);
    await settle(desk);
    const copy = ann.clone(at, API, 'lap', 'api');
    await work(lap, copy);
    await settle(lap);
    lap.sync.stop();
    const there = lap.memory.items.list({ limit: 9 }).find((n) => n.text.includes('parser'))!;
    const WORDS = 'The parser is a mess, and Ben wrote it';
    if (how === 'corrected') lap.memory.items.supersede(there.id, WORDS, 'user correction');
    else lap.memory.items.update(there.id, { text: WORDS }, 'update', 'extract');
    expect(await share(desk, at)).toEqual(['The parser needs work']);
    await lap.route('/team/reload');
    await settle(lap, desk, lap);
    const next = lap.memory.items.list({ limit: 9 }).find((n) => n.text === WORDS)!;
    lap.memory.items.pin(next.id, true, 'user');
    await settle(lap, desk);
    expect(await bens()).toEqual(['The parser needs work']);
    expect([notesIn(desk, at), notesIn(lap, copy)]).toEqual([['The parser needs work'], [WORDS]]);
    expect(await share(lap, copy)).toEqual([WORDS]);
    await settle(lap, desk);
    expect(notesIn(desk, at)).toEqual([WORDS]);
    expect((await bens()).filter((text) => text === WORDS)).toHaveLength(1);
  },
);

it('a team that got the project a moment ago gets nothing by `cloud on`, or as she works there', async () => {
  const desk = await ann.computer('desk', (memory) =>
    memory.updateSettings({ cloudSyncAll: false } as never),
  );
  const at = await ann.repository(API, 'desk', 'api');
  note(desk, at, 'The parser is a mess, and Ben wrote it');
  await settle(desk);
  await bensProject();
  await desk.route('/cloud/on', { cwd: at });
  await work(desk, at);
  await settle(desk);
  expect(await bens()).toEqual([]);
  expect(await share(desk, at)).toEqual(['The parser is a mess, and Ben wrote it']);
  await settle(desk);
  expect(await bens()).toEqual(['The parser is a mess, and Ben wrote it']);
});

it('what she takes back of an earlier time does not share: a note forgotten before', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(API, 'desk', 'api');
  note(desk, at, 'Staging runs on port 4310');
  const gone = note(desk, at, 'The parser is a mess, and Ben wrote it');
  await work(desk, at);
  await settle(desk);
  desk.memory.items.forget(gone.id, 'user', false, 'forget:then');
  await settle(desk);
  await share(desk, at);
  await settle(desk);
  desk.memory.items.undo('forget:then');
  await settle(desk);
  expect(notesIn(desk, at)).toContain('The parser is a mess, and Ben wrote it');
  expect(await bens()).toEqual(['Staging runs on port 4310']);
});

it('a folder of hers that becomes that repository takes nothing along, and nothing away', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(API, 'desk', 'api');
  await bensProject();
  await settle(desk);
  await work(desk, at);
  note(desk, at, 'Staging runs on port 4310');
  await settle(desk);
  expect(await bens()).toEqual(['Staging runs on port 4310']);
  const other = ann.folder('desk', 'trial');
  note(desk, other, 'The parser is a mess, and Ben wrote it');
  await work(desk, other);
  await settle(desk);
  await gitRepo(other, { 'b.txt': 'b' });
  git(other, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  for (let i = 0; i < 2; i++) {
    await work(desk, other);
    await settle(desk);
  }
  expect(await bens()).toEqual(['Staging runs on port 4310']);
});

it('130 notes that are out of use stay with her: a few calls, not one for each', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(API, 'desk', 'api');
  const wrong = Array.from({ length: 130 }, (_, i) =>
    note(desk, at, `Machine ${i} has a full disk`),
  );
  note(desk, at, 'Staging runs on port 4310');
  await work(desk, at);
  await settle(desk);
  // A server takes 120 calls a minute from one person.
  for (const { id } of wrong) desk.memory.items.update(id, { status: 'retired' }, 'retire', 'user');
  await settle(desk);
  expect(await share(desk, at)).toEqual(['Staging runs on port 4310']);
  await settle(desk);
  expect(await bens()).toEqual(['Staging runs on port 4310']);
  expect(desk.memory.items.list({ status: ['retired'], limit: 500 })).toHaveLength(130);
}, 60_000);

it('her laptop was closed as she tidied up and shared: what is out of use is so there too, and it offers none of it', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(API, 'desk', 'api');
  const first = note(desk, at, 'The parser reads YAML');
  const wrong = note(desk, at, 'The export runs at noon');
  note(desk, at, 'Staging runs on port 4310');
  await work(desk, at);
  await settle(desk);
  const lap = await ann.computer('lap');
  const there = await ann.repository(API, 'lap', 'api');
  await work(lap, there);
  await settle(lap);
  expect(notesIn(lap, there)).toHaveLength(3);
  lap.sync.stop();
  desk.memory.items.supersede(first.id, 'The parser reads TOML', 'user correction');
  desk.memory.items.update(wrong.id, { status: 'retired' }, 'retire', 'user');
  await settle(desk);
  const read = await share(desk, at);
  expect(read).toEqual(['Staging runs on port 4310', 'The parser reads TOML']);
  await settle(desk);
  await lap.sync.reload();
  await settle(desk, lap);
  expect(notesIn(lap, there).sort()).toEqual(read);
  expect((await list(lap, there)).groups.shared.map((n) => n.text).sort()).toEqual(read);
  expect(await bens()).toEqual(read);
});
