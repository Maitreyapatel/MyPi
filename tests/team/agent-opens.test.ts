// 0.35 (STEP3 A1, A2, A4): what a "who gets more" rule opens, for every note and session summary
// that can exist. This decides which private notes a teammate's question may reach, so each answer
// is written out by hand and nothing here is worked out by the code it tests.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { opens, rulePlace, sharedBy, sharedNotes, TeamSync, writeAgent } from '@mypi/team';
import type { AgentAllow, AgentUse, TeamWorkspace } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';

const SHARES = ['local', 'pending', 'shared', 'private', 'blocked'] as const;
const STATUSES = ['active', 'pinned', 'retired', 'superseded'] as const;
type Share = (typeof SHARES)[number];
/** Ann is in Acme and in Beta. Each project by its key, and where it is. */
const PLACES = {
  acme: 'github.com/acme/web',
  handbook: 'handbook:t_acme',
  beta: 'github.com/beta/shop',
  private: 'github.com/ann/notes',
  /** It syncs nowhere: no team has it, and her private workspace does not either. */
  nowhere: 'github.com/ann/scratch',
} as const;
type Place = keyof typeof PLACES;

/**
 * May a rule for Ben, of Acme, open this note? `yes` or `no` for each place, by `share` and
 * `privateTo`. Only notes in use (active, pinned) are in it: a note that is retired or replaced is
 * never opened. The last column is a note about Ann, when the rule opens those.
 */
const NOTES: [Share, 'me' | null, Record<Place | 'about', 'yes' | 'no'>][] = [
  // Not sent yet. In a team that is a note from before she joined: she never said what to do with
  // it. In her private workspace it is one of her own, on its way there.
  [
    'local',
    null,
    { acme: 'no', handbook: 'no', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  // On its way. In a team these are the minutes she has to keep it private.
  [
    'pending',
    null,
    { acme: 'no', handbook: 'no', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  // The team has it: nothing private to open. In her private workspace only she has it.
  [
    'shared',
    null,
    { acme: 'no', handbook: 'no', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  // Kept on this computer only: never.
  [
    'private',
    null,
    { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no', about: 'no' },
  ],
  // It holds a secret: never.
  [
    'blocked',
    null,
    { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no', about: 'no' },
  ],
  // Kept to her own computers: what a rule is for. `share` may still say what it was before.
  [
    'local',
    'me',
    { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  [
    'pending',
    'me',
    { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  [
    'shared',
    'me',
    { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  [
    'private',
    'me',
    { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no', about: 'yes' },
  ],
  [
    'blocked',
    'me',
    { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no', about: 'no' },
  ],
];
/**
 * The same for a project note that looks personal, with a rule that does not open notes about her:
 * `about` where it would open with them, and is counted; `no` where no rule opens it, and nothing
 * says that it is there.
 */
const PERSONAL: [Share, 'me' | null, Record<Place, 'about' | 'no'>][] = [
  ['local', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'about', nowhere: 'no' }],
  ['pending', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'about', nowhere: 'no' }],
  // She shared it all the same: the team has it, so it is no private note.
  ['shared', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'about', nowhere: 'no' }],
  ['private', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['blocked', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  [
    'local',
    'me',
    { acme: 'about', handbook: 'about', beta: 'no', private: 'about', nowhere: 'no' },
  ],
  [
    'pending',
    'me',
    { acme: 'about', handbook: 'about', beta: 'no', private: 'about', nowhere: 'no' },
  ],
  [
    'shared',
    'me',
    { acme: 'about', handbook: 'about', beta: 'no', private: 'about', nowhere: 'no' },
  ],
  [
    'private',
    'me',
    { acme: 'about', handbook: 'about', beta: 'no', private: 'about', nowhere: 'no' },
  ],
  ['blocked', 'me', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
];
/**
 * Whether a note is one the project shares, by `share` and `privateTo`, when the team's server has
 * it: a "who gets more" rule gives those too. Only a team's project shares any.
 */
const SHARED: [Share, 'me' | null, Record<Place, 'yes' | 'no'>][] = [
  ['local', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['pending', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  // Of another team's project: that team's people have it, and this rule gives none of it.
  ['shared', null, { acme: 'yes', handbook: 'yes', beta: 'no', private: 'no', nowhere: 'no' }],
  ['private', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['blocked', null, { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['local', 'me', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['pending', 'me', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['shared', 'me', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['private', 'me', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
  ['blocked', 'me', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
];
/** The same for a session summary, by its `share` (it has no `privateTo`). */
const SUMMARIES: [string, Record<Place, 'yes' | 'no'>][] = [
  ['local', { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no' }],
  ['pending', { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no' }],
  ['shared', { acme: 'yes', handbook: 'yes', beta: 'no', private: 'yes', nowhere: 'no' }],
  // The server refused it: it seems to hold a secret.
  ['blocked', { acme: 'no', handbook: 'no', beta: 'no', private: 'no', nowhere: 'no' }],
];

let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let sync: TeamSync;
const TOKEN = ['ghp', 'abcdefghij0123456789'].join('_');
const local = (place: Place) => `p:${place}`;
const team = (id: string, name: string, personal = false): TeamWorkspace => ({
  id,
  slug: name.toLowerCase(),
  name,
  personal,
  role: 'member',
});
let made = 0;
/** One note, put in the table as it would be there. Returns its text, its only name here. */
function note(
  what: {
    place?: Place;
    share?: string;
    privateTo?: 'me' | null;
    status?: string;
    author?: string;
    hidden?: number;
    held?: number;
    text?: string;
  } = {},
) {
  const text = `${what.text ?? 'Note'} ${++made}`;
  memory.db
    .prepare(
      `INSERT INTO items(kind, type, project, text, source, status, created, updated, share,
         private_to, author, hidden, held) VALUES (?, 'fact', ?, ?, 'user', ?, ?, 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      what.place ? 'project' : 'profile',
      what.place ? local(what.place) : null,
      text,
      what.status ?? 'active',
      made,
      what.share ?? 'private',
      what.privateTo === undefined ? 'me' : what.privateTo,
      what.author ?? null,
      what.hidden ?? 0,
      what.held ?? 0,
    );
  return text;
}
function summary(place: Place | null, share = 'shared', patch: Record<string, string> = {}) {
  const goal = `Goal ${++made}`;
  memory.db
    .prepare(
      `INSERT INTO episodes(project, session, source, ended, goal, summary, decisions, open_threads,
         next_step, share) VALUES (?, ?, 'extract', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      place ? local(place) : null,
      `s${made}`,
      made,
      goal,
      patch.summary ?? 'Moved the port.',
      patch.decisions ?? '["Keep 8080"]',
      patch.openThreads ?? '[]',
      patch.nextStep ?? null,
      share,
    );
  return goal;
}
const rule = (place: Place, patch: Partial<AgentAllow> = {}) => ({
  team: 't_acme',
  person: 'u_ben',
  project: PLACES[place] as string,
  notes: true,
  about: true,
  ...patch,
});
const SERVER: Record<Place, string> = {
  acme: 'p1',
  handbook: 'p2',
  beta: 'p3',
  private: 'p4',
  nowhere: 'p9',
};
/** The server has the note with this text, as its record there says. Returns the note's id. */
function onServer(
  text: string,
  place: Place,
  patch: { deleted?: number; version?: number; held?: boolean } = {},
) {
  const row = memory.db.prepare('SELECT id, uid FROM items WHERE text = ?').get(text) as {
    id: number;
    uid: string;
  };
  memory.db
    .prepare(
      `INSERT INTO team_records(kind, uid, team, author, updated_by, version, deleted, data, seq, created, updated)
       VALUES ('note', ?, ?, 'u_ann', 'u_ann', ?, ?, ?, 1, 1, 1)`,
    )
    .run(
      row.uid,
      SERVER[place],
      patch.version ?? 1,
      patch.deleted ?? 0,
      JSON.stringify({ text, ...(patch.held === undefined ? {} : { held: patch.held }) }),
    );
  return row.id;
}
const texts = (list: { text: string }[]) => list.map((n) => n.text);
const all = (opened: ReturnType<typeof opens>) => [
  ...texts(opened.notes),
  ...texts(opened.about),
  ...opened.summaries.map((s) => s.goal),
];

beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  sync = new TeamSync({
    memory,
    state: dir.path,
    config: dir.path,
    publishMinutes: () => 10,
    log: () => {},
    emit: () => {},
  });
  sync.link = {
    server: 'http://127.0.0.1:9',
    team: 'Acme',
    user: { id: 'u_ann', name: 'Ann', email: 'ann@example.com' },
    joined: 0,
  };
  sync.workspaces = [
    team('t_own', 'Private', true),
    team('t_acme', 'Acme'),
    team('t_beta', 'Beta'),
  ];
  const synced = memory.db.prepare(
    `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
     VALUES (?, ?, ?, ?, 'member', 0, ?, ?)`,
  );
  synced.run('p1', local('acme'), 'web', PLACES.acme, 0, 't_acme');
  synced.run('p2', local('handbook'), 'Acme handbook', PLACES.handbook, 0, 't_acme');
  synced.run('p3', local('beta'), 'shop', PLACES.beta, 0, 't_beta');
  synced.run('p4', local('private'), 'notes', PLACES.private, 1, 't_own');
  synced.run('p5', 'me:', 'Me', 'me:', 1, 't_own');
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});

describe('what a "who gets more" rule opens', () => {
  it('has an answer here for every share and privateTo there is', () => {
    for (const table of [NOTES, PERSONAL, SHARED]) {
      const said = table.map(([share, to]) => `${share} ${to}`);
      expect(new Set(said).size).toBe(said.length);
      for (const share of SHARES)
        for (const to of [null, 'me']) expect(said, `${share} ${to}`).toContain(`${share} ${to}`);
    }
  });

  for (const [share, privateTo, answers] of NOTES) {
    const what = `${share}${privateTo ? ', kept to her computers' : ''}`;
    for (const status of STATUSES) {
      const live = status === 'active' || status === 'pinned';
      it(`a project note that is ${what}, ${status}: exactly where the table says`, () => {
        const written = Object.fromEntries(
          (Object.keys(PLACES) as Place[]).map((place) => [
            place,
            note({ place, share, privateTo, status }),
          ]),
        ) as Record<Place, string>;
        for (const place of Object.keys(PLACES) as Place[])
          expect(all(opens(sync, rule(place))), place).toEqual(
            live && answers[place] === 'yes' ? [written[place]] : [],
          );
      });

      it(`a note about her that is ${what}, ${status}: only when the rule says so`, () => {
        const written = note({ share, privateTo, status });
        const wanted = live && answers.about === 'yes' ? [written] : [];
        for (const place of ['acme', 'handbook', 'private'] as Place[]) {
          const opened = opens(sync, rule(place));
          expect(texts(opened.about), place).toEqual(wanted);
          expect(opened.notes, place).toEqual([]);
          expect(all(opens(sync, rule(place, { about: false }))), place).toEqual([]);
        }
        // A rule about another team's project, or one that syncs nowhere, opens not even these.
        for (const place of ['beta', 'nowhere'] as Place[])
          expect(all(opens(sync, rule(place))), place).toEqual([]);
      });
    }
  }

  for (const [share, privateTo, answers] of PERSONAL) {
    const what = `${share}${privateTo ? ', kept to her computers' : ''}`;
    for (const status of STATUSES)
      it(`a project note that looks personal, ${what}, ${status}: only with notes about her`, () => {
        const live = status === 'active' || status === 'pinned';
        const written = Object.fromEntries(
          (Object.keys(PLACES) as Place[]).map((place) => [
            place,
            note({ place, share, privateTo, status, text: 'My review is in March' }),
          ]),
        ) as Record<Place, string>;
        for (const place of Object.keys(PLACES) as Place[]) {
          const counted = live && answers[place] === 'about';
          const without = opens(sync, rule(place, { about: false }));
          expect(all(without), place).toEqual([]);
          expect(without.personal, place).toBe(counted ? 1 : 0);
          const withThem = opens(sync, rule(place));
          expect(all(withThem), place).toEqual(counted ? [written[place]] : []);
          expect(withThem.personal, place).toBe(0);
          // It is a note of the project: a rule for notes about her alone opens none of it.
          const alone = opens(sync, rule(place, { notes: false }));
          expect([alone.notes, alone.personal], place).toEqual([[], 0]);
        }
      });
  }

  it('what looks personal is judged now: by its words, its type, and her name as it is', () => {
    const plain = note({ place: 'acme', text: 'The port is 8080' });
    note({ place: 'acme', text: 'I prefer small pull requests' });
    note({ place: 'acme', text: 'The user wants tabs' });
    note({ place: 'acme', text: 'Ann reviews on Mondays' });
    note({ place: 'acme', text: 'Tabs' });
    memory.db.prepare("UPDATE items SET type = 'preference' WHERE text LIKE 'Tabs%'").run();
    const named = note({ place: 'acme', text: 'Bea answers for the billing' });
    const closed = () => opens(sync, rule('acme', { about: false }));
    expect([texts(closed().notes), closed().personal]).toEqual([[named, plain], 4]);
    // She changed her name on the server: nothing was marked again.
    sync.link = { ...sync.link!, user: { ...sync.link!.user, name: 'Bea' } };
    expect(texts(closed().notes)).toEqual([expect.stringContaining('Ann reviews'), plain]);
    expect(texts(opens(sync, rule('acme')).notes)).toHaveLength(6);
  });

  for (const [share, privateTo, answers] of SHARED)
    it(`a note the server has, ${share}${privateTo ? ', kept to her computers' : ''}: shared exactly where the table says`, () => {
      for (const status of STATUSES) {
        const live = status === 'active' || status === 'pinned';
        const ids = Object.fromEntries(
          (Object.keys(PLACES) as Place[]).map((place) => [
            place,
            onServer(note({ place, share, privateTo, status }), place),
          ]),
        ) as Record<Place, number>;
        for (const place of Object.keys(PLACES) as Place[]) {
          const wanted = live && answers[place] === 'yes' ? [ids[place]] : [];
          expect(sharedBy(sync, rule(place)), `${place} ${status}`).toEqual(wanted);
          expect(opens(sync, rule(place)).shared, `${place} ${status}`).toBe(wanted.length);
        }
        memory.db.exec('DELETE FROM items');
      }
    });

  it('only counts what is shared, and gives it to one who is not in the project', () => {
    const id = onServer(
      note({ place: 'acme', share: 'shared', privateTo: null, text: 'My port is 8080' }),
      'acme',
    );
    const opened = opens(sync, rule('acme', { about: false }));
    expect([opened.shared, opened.personal, all(opened)]).toEqual([1, 0, []]);
    expect(sharedBy(sync, rule('acme', { person: 'u_not_in_web' }))).toEqual([id]);
    // Not for a rule about her alone, nor for the other team, nor once the project is never used.
    expect(sharedBy(sync, rule('acme', { notes: false }))).toEqual([]);
    expect(sharedBy(sync, rule('acme', { team: 't_beta' }))).toEqual([]);
    writeAgent(sync, { what: 'project', project: PLACES.acme, use: 'ask' });
    expect(sharedBy(sync, rule('acme'))).toEqual([id]);
    writeAgent(sync, { what: 'project', project: PLACES.acme, use: 'never' });
    expect(sharedBy(sync, rule('acme'))).toEqual([]);
    expect(opens(sync, rule('acme')).shared).toBe(0);
  });

  it('a note is shared only when the team’s server has it, whole and with an OK', () => {
    const shared = (patch: Parameters<typeof note>[0] = {}) =>
      note({ place: 'acme', share: 'shared', privateTo: null, ...patch });
    const ok = onServer(shared(), 'acme', { held: false });
    shared({ text: 'Not on the server' });
    onServer(shared(), 'acme', { deleted: 1 });
    onServer(shared(), 'acme', { version: 0 });
    // Learned from research or the web, it waits for a teammate's OK: here `held` says 0.
    onServer(shared(), 'acme', { held: true });
    // The server has it in another project (it moved since).
    onServer(shared(), 'beta');
    onServer(shared({ author: 'u_ben' }), 'acme');
    onServer(shared({ hidden: 1 }), 'acme');
    onServer(shared({ text: `Deploy with ${TOKEN}` }), 'acme');
    expect(sharedNotes(sync, PLACES.acme)).toEqual([ok]);
    // Her private workspace marks its notes shared too: nobody but her has them.
    onServer(note({ place: 'private', share: 'shared', privateTo: null }), 'private');
    expect(sharedNotes(sync, PLACES.private)).toEqual([]);
    expect(sharedNotes(sync, 'me:')).toEqual([]);
  });

  for (const [share, answers] of SUMMARIES)
    it(`a session summary that is ${share}: exactly where the table says`, () => {
      const written = Object.fromEntries(
        (Object.keys(PLACES) as Place[]).map((place) => [place, summary(place, share)]),
      ) as Record<Place, string>;
      // Of no project: never.
      summary(null, share);
      for (const place of Object.keys(PLACES) as Place[]) {
        expect(all(opens(sync, rule(place))), place).toEqual(
          answers[place] === 'yes' ? [written[place]] : [],
        );
        expect(all(opens(sync, rule(place, { notes: false }))), place).toEqual([]);
      }
    });

  it('a value of share this MyPi does not know opens nothing', () => {
    for (const place of ['acme', 'private'] as Place[]) {
      note({ place, share: 'elsewhere' });
      summary(place, 'elsewhere');
      expect(all(opens(sync, rule(place)))).toEqual([]);
    }
  });

  it('never a teammate’s note, a hidden one, or one with a secret that nothing marked', () => {
    for (const place of ['acme', 'private'] as Place[]) {
      note({ place, author: 'u_ben' });
      note({ place, author: 'u_chen', share: 'shared', privateTo: null });
      note({ place, hidden: 1 });
      // One kept to her own computers is stopped on its way there, and stays marked `private`.
      note({ place, text: `Deploy with ${TOKEN}` });
      summary(place, 'local', { summary: `Used ${TOKEN}.` });
      summary(place, 'local', { decisions: JSON.stringify([`Use ${TOKEN}`]) });
      summary(place, 'local', { openThreads: JSON.stringify([`Rotate ${TOKEN}`]) });
      summary(place, 'local', { nextStep: `Rotate ${TOKEN}` });
      expect(all(opens(sync, rule(place))), place).toEqual([]);
    }
    note({ text: `My token is ${TOKEN}` });
    expect(opens(sync, rule('acme')).about).toEqual([]);
  });

  it('opens what it names, no more: another project, another team and another person’s rule apart', () => {
    const web = note({ place: 'acme' });
    const mine = note({ place: 'private' });
    note({ place: 'beta' });
    const session = summary('acme');
    expect(all(opens(sync, rule('acme')))).toEqual([web, session]);
    expect(all(opens(sync, rule('private')))).toEqual([mine]);
    // The same project named for a person of her other team: it is not that team's.
    expect(all(opens(sync, rule('acme', { team: 't_beta' })))).toEqual([]);
    expect(all(opens(sync, rule('acme', { team: 't_other' })))).toEqual([]);
    // Her private workspace, for a team she is not in (any more).
    expect(all(opens(sync, rule('private', { team: 't_other' })))).toEqual([]);
    // "Everyone in the project" is nobody but her in her private workspace.
    expect(all(opens(sync, rule('acme', { person: 'people' })))).toEqual([web, session]);
    expect(all(opens(sync, rule('private', { person: 'people' })))).toEqual([]);
    // Her own `me:` project is no project a rule can name.
    expect(rulePlace(sync, { ...rule('acme'), project: 'me:' })).toBeNull();
    expect(all(opens(sync, { ...rule('acme'), project: 'me:' }))).toEqual([]);
  });

  it('nothing of a project set to never, notes about her included; a rule goes before "ask"', () => {
    for (const place of ['acme', 'private'] as Place[]) {
      const written = [note({ place }), note()];
      const use = (value: AgentUse) =>
        writeAgent(sync, { what: 'project', project: PLACES[place], use: value });
      const sorted = () => all(opens(sync, rule(place))).sort();
      expect(sorted()).toEqual(expect.arrayContaining(written));
      use('never');
      expect(sorted(), place).toEqual([]);
      use('ask');
      expect(sorted(), place).toEqual(expect.arrayContaining(written));
    }
  });

  it('lists them for a person to read, newest first', () => {
    note({ place: 'acme', text: 'Older' });
    note({ place: 'acme', text: 'Newer' });
    summary('acme', 'local', { nextStep: 'Add a test', openThreads: '["The port"]' });
    const opened = opens(sync, rule('acme'));
    expect(opened.notes.map((n) => n.text.split(' ')[0])).toEqual(['Newer', 'Older']);
    expect(opened.notes[0]).toEqual({
      id: expect.any(Number),
      type: 'fact',
      text: expect.stringContaining('Newer'),
      created: expect.any(Number),
    });
    expect(opened.summaries).toEqual([
      {
        id: expect.any(Number),
        at: expect.any(Number),
        goal: expect.stringContaining('Goal'),
        summary: 'Moved the port.',
        decisions: ['Keep 8080'],
        openThreads: ['The port'],
        nextStep: 'Add a test',
      },
    ]);
  });
});
