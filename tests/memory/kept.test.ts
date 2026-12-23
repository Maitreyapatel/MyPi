import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { consolidateWithModel, fromKept, keptWhenWritten, Memory } from '@mypi/memory';
import { fakeLlm } from '../helpers/fake-llm.js';
import { assistantMsg, gitRepo, tempDir, userMsg, writeSession } from '../helpers/tmp.js';

// Learning reads the notes you kept from the team, so that it does not learn them twice. Their words never
// end in a note the team has, or in a new one, whatever the model writes.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const remember = (text: string) => memory.remember(text, { cwd: repo, type: 'fact' });
const keep = (id: number, privateTo: 'me' | null = 'me') =>
  memory.items.keep(id, privateTo ?? 'here');
/** One session is learned from, and the model answers with these changes. */
async function learn(turns: [user: string, agent: string], ops: object[], session = 's1') {
  await writeSession(join(dir.path, 'sessions'), session, repo, [
    userMsg(turns[0]),
    assistantMsg(turns[1]),
  ]);
  await memory.index();
  const llm = fakeLlm([() => JSON.stringify({ ops, episode: { summary: 'Worked on orders.' } })]);
  return memory.extract(session, llm);
}
const texts = () => memory.items.list({ limit: 100 }).map((n) => n.text);
const SHARED = 'An order status is one of new, paid, shipped or refunded.';
const KEPT = 'Renaming the order status field to state is planned for January.';

describe('words of a note kept from the team', () => {
  for (const privateTo of ['me', null] as const)
    test(`never go into a shared note (${privateTo ?? 'here'})`, async () => {
      const shared = remember(SHARED);
      keep(remember(KEPT).id, privateTo);
      for (const op of ['update', 'supersede']) {
        const done = await learn(
          ['Please colour the badges by the order status.', 'Done: one colour for each status.'],
          [
            {
              op,
              id: shared.id,
              text: 'The order status field, state from January, is new, paid, shipped or refunded.',
              quote: 'colour the badges',
            },
          ],
          op,
        );
        expect(done).toMatchObject({ updated: 0, skipped: 1 });
      }
      expect(texts().sort()).toEqual([SHARED, KEPT].sort());
    });

  test('nor when the agent said them: it may have had them from that note', async () => {
    const shared = remember(SHARED);
    keep(remember(KEPT).id);
    const done = await learn(
      [
        'Please colour the badges by the order status.',
        'It becomes state in January, so I wrapped it.',
      ],
      [
        {
          op: 'update',
          id: shared.id,
          text: 'The order status, state from January, is new, paid, shipped or refunded.',
          quote: 'colour the badges',
        },
        {
          op: 'add',
          kind: 'project',
          type: 'fact',
          text: 'The order status field becomes state in January.',
          quote: 'It becomes state in January',
        },
      ],
    );
    expect(done).toMatchObject({ added: 0, updated: 0, skipped: 2 });
    expect(texts().sort()).toEqual([SHARED, KEPT].sort());
  });

  test('a kept note still learns, and stays kept', async () => {
    const kept = remember(KEPT);
    keep(kept.id);
    const done = await learn(
      ['The rename of the status field moved to February.', 'Noted.'],
      [
        {
          op: 'supersede',
          id: kept.id,
          text: 'Renaming the order status field to state is planned for February.',
          quote: 'moved to February',
        },
      ],
    );
    expect(done).toMatchObject({ updated: 1 });
    const now = memory.items.list({ limit: 10 });
    expect(now).toMatchObject([{ share: 'private', privateTo: 'me' }]);
    expect(now[0]!.text).toContain('February');
  });

  test('what you say yourself, and what has nothing to do with it, is learned as before', async () => {
    const shared = remember(SHARED);
    keep(remember(KEPT).id);
    const done = await learn(
      [
        'The order status can also be cancelled now. Deploys go out on Tuesdays only.',
        'I added cancelled to the list.',
      ],
      [
        {
          op: 'supersede',
          id: shared.id,
          text: 'An order status is one of new, paid, shipped, refunded or cancelled.',
          quote: 'can also be cancelled now',
        },
        {
          op: 'add',
          kind: 'project',
          type: 'convention',
          text: 'Deploys go out on Tuesdays only.',
          quote: 'Deploys go out on Tuesdays only',
        },
      ],
    );
    expect(done).toMatchObject({ added: 1, updated: 1, skipped: 0 });
    expect(texts()).toEqual(
      expect.arrayContaining([
        'Deploys go out on Tuesdays only.',
        'An order status is one of new, paid, shipped, refunded or cancelled.',
      ]),
    );
  });

  test('without a kept note nothing changes: words that nobody said are taken as before', async () => {
    const shared = remember(SHARED);
    remember(KEPT);
    const done = await learn(
      ['Please colour the badges by the order status.', 'Done.'],
      [
        {
          op: 'update',
          id: shared.id,
          text: 'The order status field, state from January, is new, paid, shipped or refunded.',
          quote: 'colour the badges',
        },
      ],
    );
    expect(done).toMatchObject({ updated: 1 });
  });

  test('"state" is not "status", and what a command shows is not what you typed', () => {
    const kept = remember(KEPT);
    keep(kept.id);
    const notes = [memory.items.require(kept.id)];
    const from = (text: string, transcript: string) =>
      fromKept(text, notes, { transcript, before: SHARED })?.id ?? null;
    const text = 'An order status or state is one of new, paid, shipped or refunded.';
    expect(from(text, 'user: colour the order status')).toBe(kept.id);
    expect(from(text, 'user: the status is a state now')).toBeNull();
    // Two words that only the agent or a command said.
    const two = 'An order status is new, paid, shipped or refunded, and state in January.';
    expect(from(two, 'user: go on\nassistant: state, in January')).toBe(kept.id);
    expect(from(two, 'user: go on\n$ grep state january.md')).toBe(kept.id);
    expect(from(two, 'user: go on\n(tool notes.read state january)')).toBe(kept.id);
    expect(from(two, 'user: it is state\nfrom January')).toBeNull();
  });

  test('a common word that only begins like one of the note is not its word', () => {
    const kept = remember(KEPT);
    keep(kept.id);
    const notes = [memory.items.require(kept.id)];
    const from = (text: string) =>
      fromKept(text, notes, { transcript: 'user: cancel an order by its status', before: '' })
        ?.id ?? null;
    // The goal of a real plan (0.35), which was marked for its "stay".
    expect(from('An order is cancelled by its status. Refunds stay as they are.')).toBeNull();
    expect(from('An order is cancelled by its state.')).toBe(kept.id);
    expect(from('An order is cancelled by its status, which is renamed later.')).toBe(kept.id);
  });
});

// The model that learns reads notes about you beside those of the project, too (found by the review of 0.35).
describe('words of a note about you', () => {
  const ABOUT = 'Is interviewing at a competitor and wants the migration finished before leaving.';
  const about = () => memory.remember(ABOUT, { cwd: repo, kind: 'profile', type: 'convention' });
  const says = (text: string, quote: string) => ({
    op: 'add',
    kind: 'project',
    type: 'convention',
    text,
    quote,
  });

  test('never become a note of the project, whole or in part', async () => {
    about();
    const shared = remember('The migration runs every night.');
    const done = await learn(
      ['Please group the badges by status. The migration comes later.', 'Done.'],
      [
        says(ABOUT, 'group the badges by status'),
        says(
          'The migration must finish before the interviewing ends.',
          'group the badges by status',
        ),
        {
          op: 'update',
          id: shared.id,
          text: 'The migration runs every night, and is finished before anyone starts leaving.',
          quote: 'The migration comes later',
        },
      ],
    );
    expect(done).toMatchObject({ added: 0, updated: 0, skipped: 3 });
    expect(memory.items.list({ kind: 'project', limit: 10 }).map((n) => n.text)).toEqual([
      'The migration runs every night.',
    ]);
  });

  test('what you type yourself is learned for the project, though a note about you says it as well', async () => {
    memory.remember('Prefers pnpm, and tests that run before each commit.', {
      cwd: repo,
      kind: 'profile',
      type: 'preference',
    });
    const done = await learn(
      ['Here we use pnpm, and the tests run before each commit.', 'Understood.'],
      [
        says('Use pnpm. The tests run before each commit.', 'we use pnpm'),
        says('Deploys go out from main.', 'Here we use pnpm'),
      ],
    );
    expect(done).toMatchObject({ added: 2, skipped: 0 });
  });
});

describe('a note that a model writes for its person', () => {
  const written = (text: string, more: Parameters<typeof keptWhenWritten>[3] = {}) =>
    keptWhenWritten(memory.db, memory.items, text, more);
  test('is kept when it has a word of a kept note that nobody said', () => {
    keep(remember(KEPT).id);
    expect(written('Renaming the status field waits.')).toBe('here');
    expect(written('Refunds take a month.')).toBeNull();
    expect(written('Renaming waits.', { said: ['Is the renaming still planned?'] })).toBeNull();
  });
  test('goes to the other computers too, where the server has a place for it', () => {
    keep(remember(KEPT).id);
    memory.db
      .prepare("INSERT INTO meta(key, value) VALUES ('team.features', ?)")
      .run(JSON.stringify(['me']));
    expect(written('Renaming the status field waits.')).toBe('me');
  });
  test('is not kept for one common word of a note about the person, or that looks personal', () => {
    memory.remember('Prefers short answers in Dutch', { cwd: repo, kind: 'profile' });
    memory.remember('I leave the company in April', { cwd: repo, kind: 'project' });
    expect(written('The export answers in seconds.')).toBeNull();
    expect(written('Short answers go out in Dutch.')).toBe('here');
    expect(written('The company moves its export in April.')).toBe('here');
  });
});
test('the tidy keeps a note that looks personal so, and apart from the open ones', async () => {
  const [open, mine, more] = [
    'The export runs at two',
    'I leave the company in April',
    'I like tabs',
  ].map((text) => remember(text).id);
  const groups: string[] = [];
  const llm = fakeLlm([
    (_system, user) => {
      groups.push(user);
      const ids = [mine!, more!];
      return JSON.stringify({
        actions: user.includes('April')
          ? [{ action: 'merge', ids, text: 'The company loses tabs in April' }]
          : [],
      });
    },
    () => JSON.stringify({ actions: [] }),
  ]);
  await consolidateWithModel(memory.db, memory.items, llm);
  expect(groups.some((g) => g.includes('April') && g.includes('export'))).toBe(false);
  expect(memory.items.require(mine!).text).toBe('I leave the company in April');
  expect(memory.items.require(open!).status).toBe('active');
});
