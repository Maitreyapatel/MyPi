import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { consolidateWithModel, fromKept, keptOf, keptWhenWritten, Memory } from '@mypi/memory';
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
  /** What MyPi's log says an agent was given in a session. */
  const given = (...ids: number[]) => {
    memory.db
      .prepare("INSERT INTO recalls(session, at, refs, tokens, why) VALUES ('s1', 1, ?, 1, '[]')")
      .run(JSON.stringify(ids.map((id) => `m:${id}`)));
    return { session: 's1' };
  };
  const about = (text: string) => memory.remember(text, { cwd: repo, kind: 'profile' });
  const project = () => memory.project(repo).id;

  test('is kept when it has a word of a kept note that nobody said', () => {
    keep(remember(KEPT).id);
    expect(written('Renaming the status field waits.')).toBe('me');
    expect(written('Refunds take a month.')).toBeNull();
    expect(written('Renaming waits.', { said: ['Is the renaming still planned?'] })).toBeNull();
  });
  test('stays on this computer where the server has no place for it', () => {
    keep(remember(KEPT).id);
    const features = (list: string[]) =>
      memory.db
        .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('team.features', ?)")
        .run(JSON.stringify(list));
    features(['me']);
    expect(written('Renaming the status field waits.')).toBe('me');
    features([]);
    expect(written('Renaming the status field waits.')).toBe('here');
  });
  test('goes by what the agent was given: a kept note it never had tells by two words', () => {
    const mine = keep(remember(KEPT).id);
    const other = remember('Refunds take a month.');
    expect(written('Renaming the export waits.', given(other.id))).toBeNull();
    // It may have heard of it elsewhere: in a summary, or in the shell.
    expect(written('Renaming the field of a customer waits.', { session: 's1' })).toBe('me');
    expect(written('Renaming the export waits.', given(mine.id))).toBe('me');
  });
  test('is kept for two words of a note about the person that it was given, or when it says one again', () => {
    const note = about('Prefers short answers in Dutch');
    expect(written('The export answers in seconds.', given(note.id))).toBeNull();
    expect(written('Short summaries go out in Dutch.', { session: 's1' })).toBe('me');
    // Nobody says that it had that note: ordinary words are no sign.
    expect(written('Short summaries go out in Dutch.')).toBeNull();
    expect(written('Give short answers in Dutch.')).toBe('me');
  });
  test('may have the words that the open notes of its project have', () => {
    keep(remember('The export stops for acme').id);
    expect(written('The acme import is slow', { project: project() })).toBe('me');
    remember('Invoices for acme go out on Mondays');
    expect(written('The acme import is slow', { project: project() })).toBeNull();
  });
  test('says a note about the person again, though the open notes have each of its words', () => {
    about('Earns less than the others in the team');
    for (const text of ['The team earns points', 'Less code is better', 'Others wait for the lock'])
      remember(text);
    const text = 'Note: earns less than the others in the team';
    expect(written(text, { project: project() })).toBe('me');
    expect(written(text, { project: project(), said: [text] })).toBeNull();
  });
  test('has three words of a note about the person that it was given, though the open notes have them', () => {
    const note = about('Is looking for another job since November');
    for (const text of ['The job queue drains first', 'Looking up a user is slow', 'Another cache'])
      remember(text);
    const text = 'Hand over the api, Ann is looking for another job';
    expect(written(text, { project: project() })).toBeNull();
    expect(written(text, { project: project(), ...given(note.id) })).toBe('me');
  });
  test('one that MyPi keeps by itself does not make the next one kept', () => {
    keep(remember('The export stops for acme').id);
    const save = (text: string) =>
      memory.remember(text, { cwd: repo, kind: 'project', source: 'tool:claude-code' });
    const first = save('Acme wants the nightly backup of invoices');
    expect(keptOf(first)).toBe('me');
    expect(memory.items.keptByItself(first.id)).toBe(true);
    expect(keptOf(save('A backup runs before every migration'))).toBeNull();
    // From now on it is the person's own word.
    memory.items.keep(first.id, 'me');
    expect(memory.items.keptByItself(first.id)).toBe(false);
  });
  test('new words that the person gives a kept note are theirs, also when the earlier ones are gone', () => {
    const { items } = memory;
    const mine = keep(remember('The export stops for acme').id);
    const next = items.supersede(mine.id, 'The export stops for good', 'user correction');
    items.forget(mine.id, 'user');
    expect([keptOf(items.require(next.id)), items.keptByItself(next.id)]).toEqual(['me', false]);
    // One that looks personal, by MyPi's first look, and one that is gone.
    const looks = remember('I like tabs better');
    items.keep(looks.id, 'me', { by: 'sync', line: false, personal: true });
    expect(items.keptByItself(looks.id)).toBe(true);
    items.forget(looks.id, 'user');
    expect(items.keptByItself(looks.id)).toBe(false);
  });
  test('ordinary notes stay open, however many notes about the person there are', () => {
    for (const text of [
      'Prefers short answers',
      'Uses pnpm, not npm or yarn',
      'Works on the billing service',
      'Wants the tests run before a commit',
      'Uses Postgres every day and knows SQL well',
      'Does deploys on Tuesday and Thursday',
      'Prefers environment variables over config files',
      'Uses Docker Compose for local services',
    ])
      about(text);
    const saved = [
      'Integration tests need a running Postgres: start it with docker compose up db',
      'Run pnpm db:migrate after pulling, or the api tests fail',
      'Deploys drain the queue before they stop the old workers',
      'The billing service reads its config from environment variables',
      'The release pipeline runs the tests before it tags the commit',
    ].map((text) =>
      memory.remember(text, { cwd: repo, kind: 'project', source: 'tool:claude-code' }),
    );
    expect(saved.map(keptOf)).toEqual(saved.map(() => null));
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
