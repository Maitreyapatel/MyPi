// 0.35 (STEP3 A2, A3, A4): which notes a model may read for a teammate. Every note that can exist
// is put in one memory, and both lists are held against a table written out by hand: nothing here
// is worked out by the code it tests.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerSources, draftSources, noteWords, writeAgent } from '@mypi/team';
import { benWith, PLACES, TOKEN, type Ben, type Place } from '../helpers/ben.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let ben: Ben;
beforeEach(async () => {
  dir = await tempDir();
  ben = benWith(dir.path);
});
afterEach(async () => {
  ben.close();
  await dir.cleanup();
});
const ANN = { team: 't_acme', asker: 'u_ann' };
const asks = (reads: string[], patch = {}) => answerSources(ben.sync, { ...ANN, reads, ...patch });
const ids = (list: { id: number }[]) => list.map((n) => n.id).sort((a, b) => a - b);
const why = (list: { id: number; why: string }[]) =>
  Object.fromEntries(list.map((n) => [n.id, n.why]));

/**
 * The columns: what Ben chose for the project (`use`), and whether Ann reads it.
 *
 *                      people    team      ask       never
 *                      in  out   in  out   in  out   in  out
 */
const USES = ['people', 'team', 'ask', 'never'] as const;
/** One line of 8 for each "who gets more" rule for Ann: none, notes, about him, both. */
const RULES = [null, [true, false], [false, true], [true, true]] as const;
/** S `shared`: she can read it. T `team`. O `opened`: only the rule gives it. `-`: left out. */
type Cells = readonly [none: string, notes: string, about: string, both: string];
const LEFT_OUT: Cells = [
  '- -  - -  - -  - -',
  '- -  - -  - -  - -',
  '- -  - -  - -  - -',
  '- -  - -  - -  - -',
];
/** A note the team has. A rule gives it too, also to someone who is not in the project. */
const TEAM_HAS: Cells = [
  'S -  S T  - -  - -',
  'S O  S T  S O  - -',
  'S -  S T  - -  - -',
  'S O  S T  S O  - -',
];
/** A note of the project he kept to his own computers. */
const KEPT: Cells = [
  '- -  - -  - -  - -',
  'O O  O O  O O  - -',
  '- -  - -  - -  - -',
  'O O  O O  O O  - -',
];
/** The same when it looks personal: only with notes about him. */
const KEPT_PERSONAL: Cells = [
  '- -  - -  - -  - -',
  '- -  - -  - -  - -',
  '- -  - -  - -  - -',
  'O O  O O  O O  - -',
];
/** A note about him. */
const ABOUT: Cells = [
  '- -  - -  - -  - -',
  '- -  - -  - -  - -',
  'O O  O O  O O  - -',
  'O O  O O  O O  - -',
];
/** What the team's server has of the note. */
const RECORDS = {
  live: {},
  held: { held: true },
  deleted: { deleted: 1 },
  unsent: { version: 0 },
  none: undefined,
};
type OnServer = keyof typeof RECORDS;
const EVERY: OnServer[] = ['live', 'held', 'deleted', 'unsent', 'none'];
/**
 * Every `share` and `privateTo`, with each thing the server may have: a note of the project, one
 * that looks personal, and one about him. Then the draft: S the team has it, P private, `-` not used.
 */
const NOTES: [string, string | null, OnServer[], Cells, Cells, Cells, draft: string][] = [
  ['local', null, EVERY, LEFT_OUT, LEFT_OUT, ABOUT, 'P'],
  ['pending', null, EVERY, LEFT_OUT, LEFT_OUT, ABOUT, 'P'],
  ['shared', null, ['live'], TEAM_HAS, TEAM_HAS, ABOUT, 'S'],
  ['shared', null, ['held', 'deleted', 'unsent', 'none'], LEFT_OUT, LEFT_OUT, ABOUT, 'P'],
  ['private', null, EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
  ['blocked', null, EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
  ['local', 'me', EVERY, KEPT, KEPT_PERSONAL, ABOUT, 'P'],
  ['pending', 'me', EVERY, KEPT, KEPT_PERSONAL, ABOUT, 'P'],
  ['shared', 'me', EVERY, KEPT, KEPT_PERSONAL, ABOUT, 'P'],
  ['private', 'me', EVERY, KEPT, KEPT_PERSONAL, ABOUT, 'P'],
  ['blocked', 'me', EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
  // Values this MyPi does not know.
  ['elsewhere', null, EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
  ['elsewhere', 'me', EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
  ['shared', 'friends', EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
  ['private', 'friends', EVERY, LEFT_OUT, LEFT_OUT, LEFT_OUT, '-'],
];
const STATUSES = ['active', 'pinned', 'retired', 'superseded'];
const KINDS = [
  { place: 'api', text: 'The port is 8080' },
  { place: 'api', text: 'My review is in March', personal: true },
  { place: undefined, text: 'Likes short answers' },
  { place: 'shop', text: 'The port is 8080' },
  { place: 'own', text: 'The port is 8080' },
  { place: 'nowhere', text: 'The port is 8080' },
] as { place?: Place; text: string; personal?: boolean }[];

describe('every note that can exist', () => {
  /** Put them all in, and say for each what the table says. */
  function everything() {
    const all: { id: number; what: string; cells: Cells; draft: string }[] = [];
    ben.db.exec('BEGIN');
    for (const [share, privateTo, servers, plain, personal, about, draft] of NOTES)
      for (const server of servers)
        for (const kind of KINDS)
          for (const status of STATUSES)
            for (const hidden of [0, 1])
              for (const held of [0, 1])
                for (const author of [null, 'u_chen']) {
                  const { place, text } = kind;
                  const id = ben.note(text, {
                    share,
                    privateTo,
                    status,
                    hidden,
                    held,
                    author,
                    ...(place ? { place } : {}),
                    ...(RECORDS[server] ? { record: RECORDS[server] } : {}),
                  });
                  // In use, his own, not hidden and not waiting for an OK: else it is never used.
                  const usable =
                    (status === 'active' || status === 'pinned') && !hidden && !held && !author;
                  // The rules below are about the project `api`, and one opens notes about him.
                  const row = kind.personal ? personal : place ? plain : about;
                  const here = place === 'api' || !place;
                  // A draft also has his private workspace. No team has a note there, or one about him.
                  const used = here || place === 'own';
                  all.push({
                    id,
                    what: [share, privateTo, server, place, status, hidden, held, author].join(' '),
                    cells: usable && here ? row : LEFT_OUT,
                    draft: !usable || !used ? '-' : draft === 'S' && place !== 'api' ? 'P' : draft,
                  });
                }
    ben.db.exec('COMMIT');
    return all;
  }

  it('is in an answer, and in a draft, exactly where the table says', () => {
    const all = everything();
    expect(all.length).toBe(14 * 5 * 6 * 4 * 2 * 2 * 2);
    const seen = new Map<string, number>();
    for (const [u, use] of USES.entries())
      for (const [r, rule] of RULES.entries()) {
        ben.forget();
        ben.on();
        ben.use('api', use);
        if (rule) ben.allow('api', { notes: rule[0], about: rule[1] });
        for (const [i, reads] of [['p_api', 'p_shop', 'p_own'], []].entries()) {
          const found = why(asks(reads).notes);
          const wrong = all.filter(({ id, cells }) => {
            const cell = cells[r]!.replace(/ /g, '')[u * 2 + i]!;
            seen.set(cell, (seen.get(cell) ?? 0) + 1);
            const said = { shared: 'S', team: 'T', opened: 'O' }[found[id] ?? ''] ?? '-';
            return said !== cell;
          });
          expect(
            wrong.map((n) => `${n.what}: ${found[n.id]}`),
            `${use} ${rule} ${reads}`,
          ).toEqual([]);
        }
        const draft = new Map(draftSources(ben.sync, ANN).notes.map((n) => [n.id, n.private]));
        const wrong = all.filter((n) => {
          const said = !draft.has(n.id) ? '-' : draft.get(n.id) ? 'P' : 'S';
          // Set to never: nothing of that project. What is about him, or elsewhere, stays.
          const wanted = use === 'never' && n.what.includes(' api ') ? '-' : n.draft;
          return said !== wanted;
        });
        expect(
          wrong.map((n) => n.what),
          `a draft, ${use}`,
        ).toEqual([]);
      }
    // Every answer of the table was met.
    expect([...seen.keys()].sort()).toEqual(['-', 'O', 'S', 'T']);
  }, 120_000);

  it('session summaries: only through a rule for her, or in a draft', () => {
    const summaries = Object.fromEntries(
      (['api', 'shop', 'own', 'nowhere', null] as (Place | null)[]).flatMap((place) =>
        ['local', 'pending', 'shared', 'blocked', 'elsewhere'].map((share) => [
          `${place} ${share}`,
          ben.summary(`Goal ${place} ${share}`, place, share),
        ]),
      ),
    ) as Record<string, number>;
    const secret = ben.summary('Rotate keys', 'api', 'local', `The new one is ${TOKEN}.`);
    ben.on();
    expect(asks(['p_api']).summaries).toEqual([]);
    ben.use('api', 'team');
    expect(asks(['p_api']).summaries).toEqual([]);
    ben.allow('api', { notes: false, about: true });
    expect(asks(['p_api']).summaries).toEqual([]);
    ben.allow('api', { notes: true, about: false });
    const ofApi = [summaries['api local']!, summaries['api pending']!, summaries['api shared']!];
    const opened = asks([]).summaries;
    expect(ids(opened)).toEqual(ofApi);
    expect(opened.every((s) => s.why === 'opened')).toBe(true);
    const drafted = ids(draftSources(ben.sync, ANN).summaries);
    expect(drafted).toEqual([
      ...ofApi,
      summaries['own local']!,
      summaries['own pending']!,
      summaries['own shared']!,
    ]);
    expect(drafted).not.toContain(secret);
    ben.use('api', 'never');
    expect(asks(['p_api']).summaries).toEqual([]);
    expect(ids(draftSources(ben.sync, ANN).summaries)).toHaveLength(3);
  });
});

describe('what no rule opens, with every rule that could open it switched on', () => {
  /** Ben is on everywhere, every project is for the whole team, and Ann gets everything. */
  function everyRuleOn() {
    for (const team of ['t_acme', 't_beta']) {
      ben.on(team);
      for (const place of Object.keys(PLACES) as Place[])
        for (const person of ['u_ann', 'people'])
          ben.allow(place, { notes: true, about: true }, person, team);
    }
    for (const place of Object.keys(PLACES) as Place[]) ben.use(place, 'team');
  }
  const ALL_READS = Object.values(PLACES).map((p) => p.id ?? 'p_x');
  const both = (id: number) => [
    ids(asks(ALL_READS).notes).includes(id),
    ids(draftSources(ben.sync, ANN).notes).includes(id),
  ];

  it('another team’s project', () => {
    everyRuleOn();
    const notes = [
      ben.shared('The shop runs on port 9000', 'shop'),
      ben.note('The shop is late', { place: 'shop' }),
    ];
    const summary = ben.summary('Fix the shop', 'shop');
    for (const id of notes) expect(both(id)).toEqual([false, false]);
    expect(ids(asks(ALL_READS).summaries)).not.toContain(summary);
    expect(ids(draftSources(ben.sync, ANN).summaries)).not.toContain(summary);
    // It is there for someone of that team: the note was not left out for another reason.
    const beta = { team: 't_beta', asker: 'u_ann', reads: ALL_READS };
    expect(ids(answerSources(ben.sync, beta).notes)).toEqual(notes);
  });

  it('a note kept on this computer only', () => {
    everyRuleOn();
    for (const place of ['api', 'own', undefined] as (Place | undefined)[]) {
      const id = ben.note('Only here', { privateTo: null, ...(place ? { place } : {}) });
      expect(both(id), place).toEqual([false, false]);
    }
  });

  it('a blocked note, and one with a secret that nothing marked', () => {
    everyRuleOn();
    for (const place of ['api', 'own', undefined] as (Place | undefined)[])
      for (const [text, share] of [
        ['It holds a secret', 'blocked'],
        [`Deploy with ${TOKEN}`, 'private'],
        [`Deploy with ${TOKEN}`, 'local'],
      ] as const)
        expect(both(ben.note(text, { share, ...(place ? { place } : {}) }))).toEqual([
          false,
          false,
        ]);
    expect(both(ben.shared(`Deploy with ${TOKEN}`))).toEqual([false, false]);
  });

  it('a project set to never', () => {
    everyRuleOn();
    const notes = [ben.shared('The port is 8080'), ben.note('It is slow', { place: 'api' })];
    for (const id of notes) expect(both(id)).toEqual([true, true]);
    ben.use('api', 'never');
    for (const id of notes) expect(both(id)).toEqual([false, false]);
    const mine = ben.note('Try this at home', { place: 'own' });
    expect(both(mine)).toEqual([true, true]);
    ben.use('own', 'never');
    expect(both(mine)).toEqual([false, false]);
  });

  it('a project that syncs nowhere, and a teammate’s note', () => {
    everyRuleOn();
    expect(both(ben.note('Scratch', { place: 'nowhere' }))).toEqual([false, false]);
    expect(both(ben.shared('Chen says so', 'api', { author: 'u_chen' }))).toEqual([false, false]);
  });
});

describe('who asks, and when Ben’s MyPi answers at all', () => {
  const nothing = { page: false, notes: [], summaries: [] };
  let shared: number;
  let kept: number;
  beforeEach(() => {
    shared = ben.shared('The port is 8080');
    kept = ben.note('It is slow', { place: 'api' });
    ben.summary('Make it fast');
  });

  it('nobody, until it is on in that team; and with answers off only a draft', () => {
    ben.allow('api', { notes: true, about: true });
    expect(asks(['p_api'])).toEqual(nothing);
    expect(draftSources(ben.sync, ANN)).toEqual(nothing);
    ben.on('t_beta');
    expect(asks(['p_api'])).toEqual(nothing);
    ben.on('t_acme', { answers: false });
    expect(asks(['p_api'])).toEqual(nothing);
    expect(ids(draftSources(ben.sync, ANN).notes)).toEqual([shared, kept]);
    ben.on();
    expect(asks(['p_api']).page).toBe(true);
    expect(ids(asks(['p_api']).notes)).toEqual([shared, kept]);
    ben.on('t_acme', { on: false });
    expect(asks(['p_api'])).toEqual(nothing);
  });

  it('only a plain yes is a yes', () => {
    ben.on();
    const set = (patch: Record<string, unknown>) =>
      ben.db
        .prepare(
          "UPDATE agent_records SET data = json_patch(data, ?) WHERE what = 'team' AND deleted = 0",
        )
        .run(JSON.stringify(patch));
    for (const patch of [{ on: 'yes' }, { on: 1 }, { on: null }, { answers: 'yes' }]) {
      set({ on: true, answers: true });
      expect(asks(['p_api']).page).toBe(true);
      set(patch);
      expect(asks(['p_api']), JSON.stringify(patch)).toEqual(nothing);
    }
  });

  it('nobody once he left the team, or while there is a rule this MyPi cannot read', () => {
    ben.on();
    ben.page('I own the API.');
    expect(asks(['p_api']).page).toBe(true);
    const workspaces = ben.sync.workspaces;
    ben.sync.workspaces = workspaces.filter((w) => w.id !== 't_acme');
    expect(asks(['p_api'])).toEqual(nothing);
    expect(draftSources(ben.sync, ANN)).toEqual(nothing);
    ben.sync.workspaces = workspaces;
    ben.db
      .prepare("INSERT INTO agent_records(uid, what, data, at) VALUES (?, 'hours', '{}', 5)")
      .run(`u_ben:hours:${'a'.repeat(40)}`);
    expect(asks(['p_api'])).toEqual(nothing);
    expect(draftSources(ben.sync, ANN)).toEqual(nothing);
  });

  it('a rule’s value this MyPi does not know opens nothing', () => {
    ben.on();
    ben.allow('api', { notes: true, about: true });
    ben.db
      .prepare(
        "UPDATE agent_records SET data = json_set(data, '$.notes', 'most', '$.about', 1) WHERE what = 'allow'",
      )
      .run();
    expect(why(asks(['p_api']).notes)).toEqual({ [shared]: 'shared' });
    ben.use('api', 'team');
    ben.db
      .prepare(
        "UPDATE agent_records SET data = json_set(data, '$.use', 'friends') WHERE what = 'project'",
      )
      .run();
    expect(asks(['p_api']).notes).toEqual([]);
    expect(draftSources(ben.sync, ANN).notes).toEqual([]);
  });

  it('a rule for someone else gives Ann nothing; one for everyone, only when she reads it', () => {
    ben.on();
    ben.allow('api', { notes: true, about: false }, 'u_chen');
    expect(asks([]).notes).toEqual([]);
    expect(why(asks([], { asker: 'u_chen' }).notes)).toEqual({
      [shared]: 'opened',
      [kept]: 'opened',
    });
    ben.allow('api', { notes: true, about: false }, 'people');
    expect(asks([]).notes).toEqual([]);
    // The server says she reads another project, or one with an id nobody here knows.
    expect(asks(['p_shop', 'p_hand', 'api', PLACES.api.key]).notes).toEqual([]);
    for (const reads of ['p_api, p_web', null, undefined, { p_api: true }, [['p_api']]])
      expect(asks(reads as unknown as string[]).notes).toEqual([]);
    expect(why(asks(['p_api']).notes)).toEqual({ [shared]: 'shared', [kept]: 'opened' });
  });

  it('an asker who is nobody, Ben himself, or called "people"', () => {
    ben.on();
    for (const person of ['people', 'u_ben'])
      ben.allow('api', { notes: true, about: true }, person);
    for (const asker of ['', 'u_ben', 'people', 'u ann', null, undefined])
      expect(asks(['p_api'], { asker }), String(asker)).toEqual(nothing);
  });

  it('the handbook’s notes, as those of any project of the team', () => {
    const id = ben.shared('We deploy on Tuesdays', 'handbook');
    ben.on();
    expect(asks([]).notes).toEqual([]);
    expect(why(asks(['p_hand']).notes)).toEqual({ [id]: 'shared' });
    ben.use('handbook', 'team');
    expect(why(asks([]).notes)).toEqual({ [id]: 'team' });
  });

  it('a project of his private workspace: only for a person he names, never by `reads`', () => {
    const id = ben.note('Try this at home', { place: 'own', share: 'shared', privateTo: null });
    ben.on();
    ben.use('own', 'team');
    expect(asks(['p_own']).notes).toEqual([]);
    ben.allow('own', { notes: true, about: false }, 'people');
    expect(asks(['p_own']).notes).toEqual([]);
    ben.allow('own', { notes: true, about: false });
    expect(why(asks([]).notes)).toEqual({ [id]: 'opened' });
  });
});

describe('the words of a note', () => {
  it('a shared one: the team’s record, not the copy here', () => {
    const id = ben.shared('The port is 8080, and I hate it', 'api', {
      record: { text: 'The port is 8080', learned: 1_600_000_000_000 },
    });
    expect(noteWords(ben.sync, { id, onServer: true })).toEqual({
      uid: 'n_1',
      text: 'The port is 8080',
      project: 'api',
      at: 1_600_000_000_000,
    });
    // Without a record, with one that has no words, or with a secret in it: none, never the copy.
    for (const text of [undefined, null, '', 7, `Deploy with ${TOKEN}`]) {
      ben.db
        .prepare('UPDATE team_records SET data = ? WHERE uid = ?')
        .run(JSON.stringify({ text }), 'n_1');
      expect(noteWords(ben.sync, { id, onServer: true }), String(text)).toBeNull();
    }
    ben.db.exec('DELETE FROM team_records');
    expect(noteWords(ben.sync, { id, onServer: true })).toBeNull();
  });

  it('one of his own: its words, with home folders as ~, and no project but a team’s', () => {
    const inTeam = ben.note('Logs are in /home/ben/logs', { place: 'api' });
    const atHome = ben.note('Try this', { place: 'own' });
    const about = ben.note('Likes tea');
    const words = (id: number) => noteWords(ben.sync, { id, onServer: false });
    expect(words(inTeam)).toMatchObject({ text: 'Logs are in ~/logs', project: 'api' });
    expect(words(atHome)).toMatchObject({ text: 'Try this', project: null });
    expect(words(about)).toMatchObject({ text: 'Likes tea', project: null });
    expect(words(999)).toBeNull();
  });
});

it('a rule taken back closes at once what it opened', () => {
  const id = ben.note('It is slow', { place: 'api' });
  ben.on();
  ben.allow('api', { notes: true, about: false });
  expect(ids(asks([]).notes)).toEqual([id]);
  const rule = { team: 't_acme', person: 'u_ann', project: PLACES.api.key };
  writeAgent(ben.sync, { what: 'allow', ...rule, notes: true, about: false }, true);
  expect(asks([]).notes).toEqual([]);
});
