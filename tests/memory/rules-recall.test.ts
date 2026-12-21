// Team rules by place at each prompt (0.34, STEP2 R7, R8): the rules for the files a prompt names,
// the folder the session is in and the files it edited come with the prompt, once a session. The
// first prompt's team places go to them first, then to the rules agents use most, and the brief
// says how many more team rules there are.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  BRIEF_HEADER,
  Memory,
  promptPlace,
  RECALL_HEADER,
  recordEdit,
  reachNote,
  rulesAt,
  rulesForFiles,
  TEAM_NOTE,
} from '@mypi/memory';
import { estimateTokens, isMoreRules, moreRules, type RecallWhy } from '@mypi/shared';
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
  repo = await gitRepo(join(dir.path, 'api'), {
    'README.md': '# api',
    'tests/db.test.ts': 'x',
    'tests/unit/a.test.ts': 'x',
    'src/db/pool.ts': 'x',
    'docs/guide.md': 'x',
  });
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
  options: { where?: string; author?: string; created?: number; status?: 'pinned' } = {},
) {
  const uid = `n_rule${++n}`;
  const id = memory.items.applyRemote(
    uid,
    {
      project: options.where ?? project,
      text,
      type: 'convention',
      status: options.status ?? 'active',
      supersededBy: null,
      held: false,
      author: options.author ?? 'u_ann',
      created: options.created ?? Date.now() - 1000 * (100 - n),
      paths,
    },
    'test',
  )!;
  return id;
}
/** A later prompt (the first one carries the brief). */
const ask = (
  prompt: string,
  options: { session?: string; cwd?: string; first?: boolean; dryRun?: boolean } = {},
) =>
  memory.recall(
    {
      session: options.session ?? 'claude:s1',
      cwd: options.cwd ?? repo,
      prompt,
      first: options.first ?? false,
    },
    options.dryRun ? { dryRun: true } : {},
  );
const refs = (r: { lines: { ref: string }[] }) => r.lines.map((l) => l.ref);
const lastWhy = () =>
  JSON.parse(
    String(
      (
        memory.db.prepare('SELECT why FROM recalls ORDER BY id DESC LIMIT 1').get() as {
          why: string;
        }
      ).why,
    ),
  ) as RecallWhy[];
const reach = () =>
  memory.db.prepare('SELECT session, item, how FROM note_reach ORDER BY session, item').all();
const ANYTHING = 'Please make the failing check pass again';

describe('at a later prompt, the team rules for where the session works', () => {
  it('a rule for tests/** comes with a prompt that names tests/db.test.ts, and only once', async () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    const pool = rule('Close every pool connection after use.', ['src/db/*.ts']);
    const given = await ask('Fix the flaky check in tests/db.test.ts today, please.');
    expect(refs(given)).toEqual([`m:${reset}`]);
    expect(given.text).toBe(
      [
        `${RECALL_HEADER} ${TEAM_NOTE}`,
        `- [m:${reset}] convention · just now · from Ann · for tests/** — Reset fixtures between cases.`,
      ].join('\n'),
    );
    expect(lastWhy()).toEqual([
      expect.objectContaining({ ref: `m:${reset}`, via: 'here', where: 'tests/db.test.ts' }),
    ]);
    // Reached with a prompt: once a session, and not again at an edit there.
    expect(reach()).toEqual([{ session: 'claude:s1', item: reset, how: 'prompt' }]);
    expect(refs(await ask('Fix the flaky check in tests/db.test.ts again, please.'))).toEqual([]);
    expect(
      rulesAt(memory.db, memory.items, {
        session: 'claude:s1',
        project,
        paths: ['tests/db.test.ts'],
      }).text,
    ).toBeNull();
    // Another session gets it again; a prompt about another file gets the rule for that one.
    expect(refs(await ask('Look at tests/db.test.ts first.', { session: 'codex:t2' }))).toEqual([
      `m:${reset}`,
    ]);
    expect(refs(await ask('Tidy up src/db/pool.ts now.', { session: 'codex:t2' }))).toEqual([
      `m:${pool}`,
    ]);
  });

  it('a path the prompt names counts only when it exists inside the repository', async () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    expect(refs(await ask('Write tests/new.test.ts from scratch, please.'))).toEqual([]);
    expect(refs(await ask('Compare /etc/hosts with the docs, please.'))).toEqual([]);
    // An absolute path inside it does.
    expect(refs(await ask(`Open ${join(repo, 'tests', 'db.test.ts')} and fix it.`))).toEqual([
      `m:${reset}`,
    ]);
  });

  it('comes with a session in tests/, and not with one in docs/', async () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    expect(refs(await ask(ANYTHING, { cwd: join(repo, 'docs'), session: 'claude:d' }))).toEqual([]);
    expect(refs(await ask(ANYTHING, { cwd: join(repo, 'tests', 'unit') }))).toEqual([`m:${reset}`]);
    expect(lastWhy()[0]).toMatchObject({ via: 'here', where: 'tests/unit/' });
    // At the repository's top no folder says anything.
    expect(refs(await ask(ANYTHING, { session: 'claude:top' }))).toEqual([]);
  });

  it('comes after an edit there, as the edit hook reported it', async () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    recordEdit(memory.db, 'claude:s1', 'src/db/pool.ts');
    expect(refs(await ask(ANYTHING))).toEqual([]);
    recordEdit(memory.db, 'claude:s1', 'tests/unit/a.test.ts');
    expect(refs(await ask(ANYTHING))).toEqual([`m:${reset}`]);
    expect(lastWhy()[0]).toMatchObject({ via: 'here', where: 'tests/unit/a.test.ts' });
  });

  it('a rule given at an edit is not given again with a prompt, even when the caller forgot it', async () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    const at = rulesAt(memory.db, memory.items, {
      session: 'pi-1',
      project,
      paths: ['tests/db.test.ts'],
    });
    expect(at.lines.map((l) => l.ref)).toEqual([`m:${reset}`]);
    // Pi after a restart sends no list of what it saw: the memory knows.
    expect(refs(await ask('Fix tests/db.test.ts now, please.', { session: 'pi-1' }))).toEqual([]);
    expect(reach()).toEqual([{ session: 'pi-1', item: reset, how: 'edit' }]);
  });

  it('gives at most 3 in about 120 tokens: what the prompt names first, then edits, then the folder', async () => {
    const folder = rule('Keep unit runs fast.', ['tests/unit/'], { created: 9_000 });
    const edited = rule('Close every pool connection after use.', ['src/db/*.ts'], {
      created: 8_000,
    });
    const named = rule('Reset fixtures between cases.', ['tests/db.test.ts'], { created: 1_000 });
    const broad = rule('Name each case after the behaviour.', ['tests/**'], { created: 2_000 });
    const handbook = rule('Never call the network there.', ['tests/unit/*.ts'], {
      created: 3_000,
      where: HANDBOOK,
      author: 'u_bob',
    });
    recordEdit(memory.db, 'claude:s1', 'src/db/pool.ts');
    const unit = join(repo, 'tests', 'unit');
    const given = await ask('Fix tests/db.test.ts now, please.', { cwd: unit });
    // The prompt's file: the most specific pattern first, then the newest. Then the edit.
    expect(refs(given)).toEqual([`m:${named}`, `m:${broad}`, `m:${edited}`]);
    const placed = given.text.split('\n').slice(1).join('\n');
    expect(estimateTokens(placed)).toBeLessThanOrEqual(120);
    // The next prompt gets the ones for the folder, the most specific first.
    const next = await ask('Fix tests/db.test.ts again, please.', { cwd: unit });
    expect(refs(next)).toEqual([`m:${handbook}`, `m:${folder}`]);
    expect(next.lines[0]!.label).toBe('convention · team handbook · Bob');
  });

  it('a rule too long for the room is left for the edit; the next one comes', async () => {
    const long = `${'Seed every case from the shared fixtures folder. '.repeat(9)}`.trim();
    rule(long, ['tests/**'], { created: 2_000 });
    const short = rule('Reset fixtures between cases.', ['tests/**'], { created: 1_000 });
    expect(refs(await ask('Fix tests/db.test.ts now, please.'))).toEqual([`m:${short}`]);
  });

  it('an eval changes nothing, and replays an edit only from before its time', async () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    recordEdit(memory.db, 'claude:s1', 'tests/db.test.ts', 2_000);
    const at = (now: number) =>
      memory.recall(
        { session: 'claude:s1', cwd: '', prompt: ANYTHING },
        { now, project, dryRun: true },
      );
    expect(refs(await at(1_000))).toEqual([]);
    expect(refs(await at(3_000))).toEqual([`m:${reset}`]);
    expect(reach()).toEqual([]);
    expect(memory.db.prepare('SELECT count(*) AS n FROM recalls').get()).toEqual({ n: 0 });
  });

  it('a folder no team shares gets no rule by place', async () => {
    rule('Reset fixtures between cases.', ['tests/**']);
    memory.db.prepare('DELETE FROM team_projects').run();
    expect(refs(await ask('Fix tests/db.test.ts now, please.'))).toEqual([]);
    expect(reach()).toEqual([]);
  });
});

describe('the first prompt: the team places, and how many more rules there are', () => {
  it('goes to the rules for where the session is, then the most used, then as before', async () => {
    const here = rule('Reset fixtures between cases.', ['tests/**'], { created: 1_000 });
    const elsewhere = rule('Close every pool connection after use.', ['src/db/*.ts'], {
      where: HANDBOOK,
    });
    const pinned = rule('Commit messages say why.', null, {
      where: HANDBOOK,
      status: 'pinned',
      author: 'u_bob',
    });
    const cited = rule('Keep each pull request small.', null, { where: HANDBOOK });
    memory.db.prepare('UPDATE items SET cited = 3 WHERE id = ?').run(cited);
    const used = rule('Write the changelog entry first.', null, { where: HANDBOOK });
    for (const session of ['claude:old-1', 'codex:old-2'])
      reachNote(memory.db, session, used, 'edit');
    reachNote(memory.db, 'claude:old-1', cited, 'prompt');

    const brief = await ask(ANYTHING, { cwd: join(repo, 'tests'), first: true });
    // The place first, then the most reached, then the most cited of those reached as much.
    expect(refs(brief)).toEqual([`m:${here}`, `m:${used}`, `m:${cited}`]);
    expect(brief.text).toBe(
      [
        `${BRIEF_HEADER} ${TEAM_NOTE}`,
        `- [m:${here}] convention · just now · from Ann · for tests/** — Reset fixtures between cases.`,
        `- [m:${used}] convention · just now · team handbook · from Ann — Write the changelog entry first.`,
        `- [m:${cited}] convention · just now · team handbook · from Ann — Keep each pull request small.`,
        '2 more team rules. Search memory when you work in a new area.',
      ].join('\n'),
    );
    expect(lastWhy().map((w) => [w.via, w.where])).toEqual([
      ['here', 'tests/'],
      ['handbook', undefined],
      ['handbook', undefined],
    ]);
    // About 15 tokens; the team's places keep to 150.
    expect(estimateTokens(moreRules(2))).toBeLessThanOrEqual(18);
    expect(isMoreRules(brief.text.split('\n').at(-1)!)).toBe(true);
    const places = brief.text.split('\n').slice(1, 4).join('\n');
    expect(estimateTokens(places)).toBeLessThanOrEqual(150);
    // Each counts as reached with a prompt; the pinned and the one for src/db were left out.
    expect(reach()).toContainEqual({ session: 'claude:s1', item: here, how: 'prompt' });
    expect(refs(brief)).not.toContain(`m:${pinned}`);
    expect(refs(brief)).not.toContain(`m:${elsewhere}`);
  });

  it('a rule for another place never comes unasked, from the project or the handbook', async () => {
    const pool = rule('Close every pool connection after use.', ['src/db/*.ts']);
    const net = rule('Never call the network from a test.', ['tests/'], { where: HANDBOOK });
    const brief = await ask(ANYTHING, { cwd: join(repo, 'docs'), first: true });
    expect(refs(brief)).toEqual([]);
    // It still comes when the prompt names a file it is for.
    const named = await ask('First read src/db/pool.ts, please.', {
      session: 'claude:s2',
      first: true,
    });
    expect(refs(named)).toEqual([`m:${pool}`]);
    expect(named.text.split('\n').at(-1)).toBe(moreRules(1));
    expect(refs(named)).not.toContain(`m:${net}`);
  });

  it('as before when no rule names a place and none was used: pinned, then standing', async () => {
    const standing = rule('Keep each pull request small.', null, { where: HANDBOOK });
    const pinned = rule('Commit messages say why.', null, { where: HANDBOOK, status: 'pinned' });
    const brief = await ask(ANYTHING, { first: true });
    expect(refs(brief)).toEqual([`m:${pinned}`, `m:${standing}`]);
    // Nothing left out: no line about more rules.
    expect(brief.text.split('\n').some(isMoreRules)).toBe(false);
  });

  it('counts the rules left out, not those the session was given before', async () => {
    const ids = [1, 2, 3, 4, 5].map((i) =>
      rule(`Rule number ${['one', 'two', 'three', 'four', 'five'][i - 1]} holds.`, null, {
        where: HANDBOOK,
      }),
    );
    reachNote(memory.db, 'claude:s1', ids[0]!, 'edit');
    const brief = await ask(ANYTHING, { first: true });
    expect(refs(brief)).toHaveLength(3);
    expect(brief.text.split('\n').at(-1)).toBe(
      '1 more team rule. Search memory when you work in a new area.',
    );
    // A later prompt never says it.
    expect((await ask('Explain rule number five again, please.')).text).not.toContain('more team');
  });

  it('a personal project keeps its notes with paths in its brief, as before', async () => {
    memory.db.prepare('DELETE FROM team_projects').run();
    const mine = memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project,
        text: 'Reset fixtures between cases.',
        source: 'user',
        paths: ['tests/**'],
      },
      'user',
    );
    const brief = await ask(ANYTHING, { cwd: join(repo, 'docs'), first: true });
    expect(refs(brief)).toEqual([`m:${mine.id}`]);
    expect(lastWhy()[0]!.via).toBe('standing');
    expect(brief.text).not.toContain('more team');
  });
});

describe('the words of a prompt that name a place', () => {
  it('takes paths that exist in the repository, relative or absolute, files and folders', () => {
    const prompt = [
      'See tests/db.test.ts:12, (src/db/pool.ts) and README.md.',
      `Also ${join(repo, 'docs')}/ and tests/unit/a.test.ts#L3-L9; then docs/missing.md.`,
      'Not https://example.com/tests/db.test.ts, ~/notes.md, /etc/hosts or e.g. or v0.34.0.',
    ].join(' ');
    expect(promptPlace(prompt, repo, repo)).toEqual({
      files: ['tests/db.test.ts', 'src/db/pool.ts', 'README.md', 'tests/unit/a.test.ts'],
      folders: ['docs'],
    });
  });
  it('looks from the session folder, then from the top', () => {
    expect(
      promptPlace('Fix a.test.ts and src/db/pool.ts.', join(repo, 'tests', 'unit'), repo),
    ).toEqual({
      files: ['tests/unit/a.test.ts', 'src/db/pool.ts'],
      folders: [],
    });
  });
  it('tries at most 20 words', () => {
    const many = Array.from({ length: 25 }, (_, i) => `x/f${i}.ts`).join(' ');
    expect(promptPlace(`${many} tests/db.test.ts`, repo, repo)).toEqual({ files: [], folders: [] });
  });
});

describe("a research run's files", () => {
  it('gives each lane the rules for the files it may change, counted once for the run', () => {
    const reset = rule('Reset fixtures between cases.', ['tests/**']);
    const pool = rule('Close every pool connection after use.', ['src/db/*.ts']);
    const run = { session: 'research:r1', project };
    const ids = (files: string[]) =>
      rulesForFiles(memory.db, memory.items, { ...run, files }).map((item) => item.id);
    expect(ids(['tests/db.test.ts', 'tests/unit/a.test.ts'])).toEqual([reset]);
    // Every lane gets them again: a lane is a new agent.
    expect(ids(['tests/db.test.ts'])).toEqual([reset]);
    expect(ids(['docs/guide.md'])).toEqual([]);
    expect(ids(['src/db/pool.ts', 'tests/db.test.ts'])).toEqual([pool, reset]);
    expect(reach()).toEqual(
      [
        { session: 'research:r1', item: reset, how: 'lane' },
        { session: 'research:r1', item: pool, how: 'lane' },
      ].sort((a, b) => a.item - b.item),
    );
  });
  it('a run in a folder no team shares gets none', () => {
    rule('Reset fixtures between cases.', ['tests/**']);
    memory.db.prepare('DELETE FROM team_projects').run();
    expect(
      rulesForFiles(memory.db, memory.items, {
        session: 'research:r1',
        project,
        files: ['tests/db.test.ts'],
      }),
    ).toEqual([]);
  });
});
