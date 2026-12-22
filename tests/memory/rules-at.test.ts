// Team rules where an agent edits (0.34, STEP2 R7): a `convention` the team shares, whose paths
// name the file, is given once a session, at most 3 at one edit, in about 120 tokens.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory, pathInRepo, reachCounts, rulesAt, type RulesAt } from '@mypi/memory';
import { estimateTokens, RULES_NOTE } from '@mypi/shared';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let repo: string;
let project: string;
const HANDBOOK = 'handbook:t_acme';
let n = 0;

beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a', 'src/x.ts': 'x' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  project = memory.project(repo).id;
  // The folder's project is shared with the team Acme, which has a handbook.
  const team = memory.db.prepare(
    `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
     VALUES (?, ?, ?, ?, 'member', 1, ?, 't_acme')`,
  );
  team.run('p_api', project, 'api', 'github.com/acme/api', 0);
  team.run('p_hb', HANDBOOK, 'Acme handbook', HANDBOOK, 0);
  memory.db
    .prepare("INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann'), ('u_bob', 'Bob')")
    .run();
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
/** A teammate's rule as it arrives from the server. */
function rule(
  text: string,
  paths: string[] | null,
  options: {
    where?: string;
    author?: string | null;
    type?: 'convention' | 'fact';
    held?: boolean;
    status?: 'active' | 'retired';
    created?: number;
  } = {},
) {
  const uid = `n_rule${++n}`;
  const id = memory.items.applyRemote(
    uid,
    {
      project: options.where ?? project,
      text,
      type: options.type ?? 'convention',
      status: options.status ?? 'active',
      supersededBy: null,
      held: options.held ?? false,
      author: options.author === undefined ? 'u_ann' : options.author,
      created: options.created ?? Date.now() - 1000 * (100 - n),
      paths,
    },
    'test',
  )!;
  return { id, uid };
}
const at = (paths: string[], session = 'claude:s1'): RulesAt =>
  rulesAt(memory.db, memory.items, { session, project, paths });

/** The rules alone: their text ends with the line on what they are for. */
const rulesOnly = (given: RulesAt) => {
  expect(given.text!.endsWith(`\n${RULES_NOTE}`)).toBe(true);
  return given.text!.slice(0, -RULES_NOTE.length - 1);
};

describe('a team rule at an edit', () => {
  it('reaches an edit of a file it names, not of another, and counts as reached', () => {
    const reset = rule('Reset the database for each test file.', ['tests/**']);
    expect(at(['src/a.ts'])).toEqual({ text: null, rules: [], lines: [] });
    const given = at(['tests/a.test.ts']);
    expect(given.text).toBe(
      `Team rules for tests/a.test.ts: [m:${reset.id}] Reset the database for each test file (Ann).\n${RULES_NOTE}`,
    );
    expect(given.rules).toEqual([reset.uid]);
    expect(given.lines).toEqual([
      {
        ref: `m:${reset.id}`,
        label: 'convention · Ann',
        text: `[m:${reset.id}] Reset the database for each test file (Ann).`,
      },
    ]);
    expect(memory.db.prepare('SELECT session, item, how FROM note_reach').all()).toEqual([
      { session: 'claude:s1', item: reset.id, how: 'edit' },
    ]);
    expect(reachCounts(memory.db, [reset.id]).get(reset.id)).toBe(1);
  });

  it('is given once a session; another session gets it again', () => {
    const reset = rule('Reset the database for each test file.', ['tests/']);
    expect(at(['tests/a.test.ts']).rules).toEqual([reset.uid]);
    expect(at(['tests/a.test.ts']).text).toBeNull();
    expect(at(['tests/b.test.ts']).text).toBeNull();
    expect(at(['tests/a.test.ts'], 'codex:t2').rules).toEqual([reset.uid]);
    expect(reachCounts(memory.db, [reset.id]).get(reset.id)).toBe(2);
  });

  it('gives at most 3, the most specific pattern first, then the newest', () => {
    const old = rule('Use the fixtures helper.', ['tests/**'], { created: 1_000 });
    const db = rule('Close each connection.', ['tests/db/*.ts'], { created: 2_000 });
    const fresh = rule('Name each test after the behaviour.', ['tests/**'], { created: 3_000 });
    const any = rule('Keep files short.', ['*.ts'], { created: 4_000 });
    const handbook = rule('Never call the network in tests.', ['tests/'], {
      where: HANDBOOK,
      author: 'u_bob',
      created: 3_500,
    });
    const first = at(['tests/db/pool.ts']);
    expect(first.lines.map((l) => l.ref)).toEqual([
      `m:${db.id}`,
      `m:${any.id}`,
      `m:${handbook.id}`,
    ]);
    expect(first.text).toBe(
      [
        'Team rules for tests/db/pool.ts:',
        `- [m:${db.id}] Close each connection (Ann).`,
        `- [m:${any.id}] Keep files short (Ann).`,
        `- [m:${handbook.id}] Never call the network in tests (Bob).`,
        RULES_NOTE,
      ].join('\n'),
    );
    expect(first.lines[2]!.label).toBe('convention · team handbook · Bob');
    // The next edit gets the ones left, still at most 3.
    expect(at(['tests/db/pool.ts']).lines.map((l) => l.ref)).toEqual([
      `m:${fresh.id}`,
      `m:${old.id}`,
    ]);
    expect(at(['tests/db/pool.ts']).text).toBeNull();
  });

  it('names the files the rules are for, several at one edit', () => {
    rule('Reset the database for each test file.', ['tests/**']);
    rule('Write a migration for each schema change.', ['db/**']);
    const text = at(['src/a.ts', 'tests/a.test.ts', 'db/schema.sql', 'tests/b.test.ts']).text!;
    expect(text.split('\n')[0]).toBe(
      'Team rules for tests/a.test.ts, db/schema.sql and 1 more file:',
    );
  });

  it('keeps to about 120 tokens: the third goes first, then the second, never mid-sentence', () => {
    const long = (word: string) =>
      `${`${word} `.repeat(30).trim()}. Keep it that way in every file you touch here.`;
    const a = rule(long('alpha'), ['tests/**'], { created: 3_000 });
    const b = rule(long('beta'), ['tests/**'], { created: 2_000 });
    rule(long('gamma'), ['tests/**'], { created: 1_000 });
    const two = at(['tests/a.test.ts']);
    expect(two.lines.map((l) => l.ref)).toEqual([`m:${a.id}`]);
    expect(estimateTokens(rulesOnly(two))).toBeLessThanOrEqual(120);
    expect(two.text).toContain('Keep it that way in every file you touch here (Ann).');
    // In another session, the same: one whole rule.
    expect(at(['tests/a.test.ts'], 'claude:s9').lines.map((l) => l.ref)).toEqual([`m:${a.id}`]);
    expect(at(['tests/a.test.ts']).lines.map((l) => l.ref)).toEqual([`m:${b.id}`]);
  });

  it('a rule too long alone keeps its first sentences whole and says there is more', () => {
    const first = 'Reset the database for each test file.';
    const rest = ' Seed it from the fixtures folder, never from a copy of production data.'.repeat(
      8,
    );
    const big = rule(`${first}${rest}`.slice(0, 600), ['tests/**']);
    const given = at(['tests/a.test.ts']);
    expect(given.rules).toEqual([big.uid]);
    expect(estimateTokens(rulesOnly(given))).toBeLessThanOrEqual(120);
    expect(given.text).toMatch(/^Team rules for tests\/a\.test\.ts: \[m:\d+\] Reset the database/);
    expect(rulesOnly(given)).toMatch(/production data \(Ann; more in memory\)\.$/);
  });

  it('never gives a held, retired, deleted, hidden or untyped rule, nor one without paths', () => {
    rule('Held rule.', ['tests/**'], { held: true });
    rule('Retired rule.', ['tests/**'], { status: 'retired' });
    const gone = rule('Deleted rule.', ['tests/**']);
    memory.items.applyRemote(gone.uid, null, 'test');
    const hidden = rule('Hidden rule.', ['tests/**']);
    memory.db.prepare('UPDATE items SET hidden = 1 WHERE id = ?').run(hidden.id);
    rule('A fact, not a rule.', ['tests/**'], { type: 'fact' });
    // Everywhere: it comes with prompts, not at an edit.
    rule('Applies everywhere.', null);
    expect(at(['tests/a.test.ts']).text).toBeNull();
  });

  it('never gives a personal note: kept from the team, or in a private workspace', () => {
    const mine = memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project,
        text: 'My own habit.',
        source: 'user',
        paths: ['tests/**'],
      },
      'user',
    );
    memory.db
      .prepare("UPDATE items SET share = 'private', private_to = 'me' WHERE id = ?")
      .run(mine.id);
    expect(at(['tests/a.test.ts']).text).toBeNull();
    // A project in a private workspace is not a team's.
    memory.db.prepare('UPDATE team_projects SET personal = 1 WHERE id = ?').run('p_api');
    rule('Reset the database for each test file.', ['tests/**']);
    expect(at(['tests/a.test.ts']).text).toBeNull();
  });

  it('your own shared rule reaches your agent too, named as yours', () => {
    const mine = memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project,
        text: 'Reset the database for each test file.',
        source: 'user',
        paths: ['tests/**'],
      },
      'user',
    );
    expect(at(['tests/a.test.ts']).text).toBe(
      `Team rules for tests/a.test.ts: [m:${mine.id}] Reset the database for each test file (you).\n${RULES_NOTE}`,
    );
  });

  it('a teammate’s 499 rules made to be slow do not keep another rule from its file', () => {
    const real = rule('Reset the database for each test file.', ['tests/**'], { created: 1 });
    for (let i = 0; i < 499; i++)
      rule(
        `Noise ${i}`,
        Array.from({ length: 8 }, (_, k) => `**/*${'a'.repeat(180)}${(i * 8 + k).toString(36)}`),
      );
    const deep = `tests/${`${'a'.repeat(240)}/`.repeat(16)}a.test.ts`;
    expect(at([deep]).rules).toEqual([real.uid]);
    expect(
      at(
        Array.from({ length: 20 }, (_, i) => deep.replace('a.test', `a${i}.test`)),
        'claude:s2',
      ).rules,
    ).toEqual([real.uid]);
  });

  it('a pattern with too many wildcards, from an older record, names nothing', () => {
    const many = rule('Reset the database for each test file.', ['tests/**']);
    memory.db
      .prepare('UPDATE items SET paths = ? WHERE id = ?')
      .run(JSON.stringify([`tests/${'*?'.repeat(20)}*`]), many.id);
    expect(at(['tests/abcdefghijklmnopqrstuvwxyz.test.ts']).text).toBeNull();
    memory.db
      .prepare('UPDATE items SET paths = ? WHERE id = ?')
      .run(JSON.stringify([`tests/${'*?'.repeat(20)}*`, 'tests/*.ts']), many.id);
    expect(at(['tests/abcdefghijklmnopqrstuvwxyz.test.ts']).rules).toEqual([many.uid]);
  });

  it('a folder no team shares gets nothing', () => {
    rule('Reset the database for each test file.', ['tests/**']);
    memory.db.prepare('DELETE FROM team_projects').run();
    expect(at(['tests/a.test.ts']).text).toBeNull();
  });
});

describe('paths at an edit', () => {
  it('takes a path inside the repository relative to its top folder', () => {
    expect(pathInRepo(repo, join(repo, 'tests', 'a.test.ts'))).toBe('tests/a.test.ts');
    expect(pathInRepo(repo, 'tests/./a.test.ts')).toBe('tests/a.test.ts');
    expect(pathInRepo(join(repo, 'src'), '../tests/a.test.ts')).toBe('tests/a.test.ts');
    expect(pathInRepo(repo, '/etc/hosts')).toBeNull();
    expect(pathInRepo(repo, repo)).toBeNull();
    expect(pathInRepo(dir.path, join(dir.path, 'x.ts'))).toBeNull();
  });
});
