// The team rules for the files of a change (0.34, STEP2 R10), as its evidence card names them:
// team rules whose paths match a changed file, the newest first, at most 5, each with whether it
// reached the agent that did the work. Made-up people and a made-up repository: Ann, Chen, acme/api.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { CHANGE_RULES, Memory, reachNote, rulesForChange } from '@mypi/memory';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let project: string;
const HANDBOOK = 'handbook:t_acme';
let n = 0;

beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  const repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  project = memory.project(repo).id;
  // The folder's project is shared with the team Acme, which has a handbook.
  const team = memory.db.prepare(
    `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
     VALUES (?, ?, ?, ?, 'member', 1, 0, 't_acme')`,
  );
  team.run('p_api', project, 'api', 'github.com/acme/api');
  team.run('p_hb', HANDBOOK, 'Acme handbook', HANDBOOK);
  memory.db
    .prepare("INSERT INTO team_users(id, name) VALUES ('u_chen', 'Chen'), ('u_dara', 'Dara')")
    .run();
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
/** A note as it arrives from the server: a teammate's, or (author null) the person's own. */
function note(
  text: string,
  paths: string[] | null,
  options: {
    where?: string;
    author?: string | null;
    type?: 'convention' | 'fact';
    held?: boolean;
  } = {},
) {
  const uid = `n_rule${++n}`;
  const id = memory.items.applyRemote(
    uid,
    {
      project: options.where ?? project,
      text,
      type: options.type ?? 'convention',
      status: 'active',
      supersededBy: null,
      held: options.held ?? false,
      author: options.author === undefined ? 'u_chen' : options.author,
      created: 1_766_000_000_000 + n * 1000,
      paths,
    },
    'test',
  )!;
  return { id, uid };
}
/** What the team has of a note (guard.ts of @mypi/team): here all of them, as they are. */
const has = (id: number) => {
  const item = memory.items.require(id);
  return { text: item.text, author: item.author ? (item.authorName ?? null) : 'Ann' };
};
const forChange = (files: string[], session = 'claude:s1', where = project) =>
  rulesForChange(memory.db, memory.items, { project: where, files, session, has });

describe('the team rules for the files of a change', () => {
  it('lists the rules whose paths match a changed file, the newest first; a rule with no paths never', () => {
    const reset = note('Reset the database for each test file.\nIt is shared.', ['tests/**']);
    note('Commit messages say why.', null);
    note('Keep the pool small.', ['src/db/*.ts']);
    note('Tests run on Node 24.', ['tests/**'], { type: 'fact' });
    note('Wait for an OK first.', ['tests/**'], { held: true });
    const hand = note('Name a test after what it checks.', ['**/*.test.ts'], { where: HANDBOOK });
    const own = note('No sleeps in tests.', ['tests/'], { author: null });
    expect(forChange(['tests/db.test.ts', 'README.md'])).toEqual([
      { uid: own.uid, first: 'No sleeps in tests.', author: 'Ann', paths: ['tests/'], had: false },
      {
        uid: hand.uid,
        first: 'Name a test after what it checks.',
        author: 'Chen',
        paths: ['**/*.test.ts'],
        had: false,
      },
      {
        uid: reset.uid,
        first: 'Reset the database for each test file.',
        author: 'Chen',
        paths: ['tests/**'],
        had: false,
      },
    ]);
    expect(forChange(['README.md'])).toEqual([]);
    expect(forChange([])).toEqual([]);
  });

  it('had: the rule reached the agent in the session that did the work, or in the run', () => {
    const reset = note('Reset the database for each test file.', ['tests/**']);
    const pool = note('Keep the pool small.', ['src/db/*.ts'], { author: 'u_dara' });
    reachNote(memory.db, 'claude:s1', reset.id, 'edit');
    reachNote(memory.db, 'claude:s2', pool.id, 'prompt');
    reachNote(memory.db, 'research:r1', pool.id, 'lane');
    const had = (session: string) =>
      forChange(['tests/db.test.ts', 'src/db/pool.ts'], session).map((r) => [r.uid, r.had]);
    expect(had('claude:s1')).toEqual([
      [pool.uid, false],
      [reset.uid, true],
    ]);
    expect(had('research:r1')).toEqual([
      [pool.uid, true],
      [reset.uid, false],
    ]);
    expect(had('codex:other')).toEqual([
      [pool.uid, false],
      [reset.uid, false],
    ]);
  });

  it('at most 5; none in a folder no team shares', () => {
    for (let i = 0; i < 7; i++) note(`Rule ${i}.`, ['tests/**']);
    expect(CHANGE_RULES).toBe(5);
    expect(forChange(['tests/db.test.ts']).map((r) => r.first)).toEqual([
      'Rule 6.',
      'Rule 5.',
      'Rule 4.',
      'Rule 3.',
      'Rule 2.',
    ]);
    expect(forChange(['tests/db.test.ts'], 'claude:s1', 'git:elsewhere')).toEqual([]);
    memory.db.prepare('UPDATE team_projects SET personal = 1').run();
    expect(forChange(['tests/db.test.ts'])).toEqual([]);
  });
});
