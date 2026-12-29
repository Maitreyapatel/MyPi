// 0.36 (STEP4 A5): the heads-up between two people's computers, through a server: what an agent hears, and what goes. The yes
// has its own file (files-yes.test.ts). Both run against the stand-in server here and against the real one in its own
// repository. Ben and Chen work in acme/api, Ann alone in acme/web.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionFlags } from '@mypi/memory';
import { FILE_LIMITS, HEADS_UP_NOTE, type BoardView } from '@mypi/shared';
import {
  acme,
  ben,
  calls,
  chen,
  cut,
  dir,
  edit,
  headsUpWorld,
  here,
  knows,
  MINUTES,
  move,
  named,
  ORDERS,
  rows,
  says,
  settled,
  state,
  yes,
} from '../helpers/heads-up.js';
import { git, gitRepo } from '../helpers/tmp.js';
import { until } from '../helpers/two-projects.js';

headsUpWorld();

describe('two people who both said yes', () => {
  beforeEach(async () => {
    await yes(ben);
    await yes(chen);
  });

  it('Ben’s agent hears of Chen’s change before its own, once a day for that file', async () => {
    const add = { project: acme.api, text: 'Retry failed uploads', take: true };
    await chen.route('/goals/add', add);
    await ben.sync.sync();
    expect(edit(ben, 'src/other.ts')).toBeNull();
    edit(chen, ORDERS, {}, 20 * MINUTES);
    await knows(ben, ORDERS);
    expect(edit(ben, ORDERS)).toBe(
      `${says(ORDERS, '20 minutes ago', 'Retry failed uploads')}\n${HEADS_UP_NOTE}`,
    );
    // Not again: in that session, in another one, nor when Chen goes on with it.
    expect(edit(ben, ORDERS)).toBeNull();
    expect(edit(ben, ORDERS, { session: 'codex:two' })).toBeNull();
    // The next day it is said once more.
    move(86_400_000);
    expect(edit(ben, ORDERS)).toContain("Chen's agent changed src/orders.ts 24 hours ago");
    expect(edit(ben, ORDERS)).toBeNull();
  });

  it('several files in one edit: the newest first, three lines, and the rest at the next one', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'];
    files.forEach((path, i) => edit(chen, path, {}, (9 - i) * MINUTES));
    await knows(ben, ...files);
    expect(edit(ben, ['src/x.ts', ...files])?.split('\n')).toEqual([
      says('src/d.ts', '6 minutes ago'),
      says('src/c.ts', '7 minutes ago'),
      says('src/b.ts', '8 minutes ago'),
      HEADS_UP_NOTE,
    ]);
    expect(edit(ben, files)).toBe(`${says('src/a.ts', '9 minutes ago')}\n${HEADS_UP_NOTE}`);
  });

  it('nobody hears of their own change, also when it was made on their other computer', async () => {
    const other = await acme.computer('ben-two', acme.accounts.ben.token);
    await here(other, 'ben-two-api');
    edit(other, ORDERS);
    await until(() => named().length === 1);
    await settled(ben);
    expect(edit(ben, ORDERS)).toBeNull();
    expect(edit(ben, ORDERS)).toBeNull();
    // A server that said so all the same is not believed.
    ben.memory.db
      .prepare('INSERT INTO teammate_files(project, path, user, name, at) VALUES (?, ?, ?, ?, ?)')
      .run(acme.api, 'src/mine.ts', ben.id, 'Ben', Date.now());
    expect(edit(ben, 'src/mine.ts')).toBeNull();
  });

  it('a name goes three days after the last change, from every computer', async () => {
    edit(chen, ORDERS);
    edit(ben, 'src/mine.ts');
    await knows(ben, ORDERS);
    move(FILE_LIMITS.keepMs);
    // Before anything was cleaned, nothing old is said.
    expect(edit(ben, ORDERS, { paused: true })).toBeNull();
    await ben.sync.sync();
    expect(rows(ben, 'teammate_files')).toEqual([]);
    expect(rows(ben, 'file_names')).toEqual([]);
  });

  it('names go together, at most every 30 seconds', async () => {
    expect(acme.ann.sync.files!.everyMs).toBe(30_000);
    const files = ben.sync.files!;
    edit(ben, 'src/a.ts');
    await until(() => named().length === 1);
    files.everyMs = 400;
    edit(ben, 'src/b.ts');
    edit(ben, 'src/c.ts');
    edit(ben, 'src/b.ts');
    expect(named()).toHaveLength(1);
    await until(() => named().length === 2);
    expect(named().map((body) => body.files.map((file) => file.path).sort())).toEqual([
      ['src/a.ts'],
      ['src/b.ts', 'src/c.ts'],
    ]);
  });

  it('the goal goes along when they have exactly one at work there', async () => {
    const goal = (text: string) =>
      ben.route<{ id: string }>('/goals/add', { project: acme.api, text, take: true });
    const { id } = await goal('Retry failed uploads');
    edit(ben, 'src/a.ts');
    await until(() => named().length === 1);
    await goal('Say why an import failed');
    edit(ben, 'src/b.ts');
    await until(() => named().length === 2);
    expect(named().map((body) => body.goal)).toEqual([id, undefined]);
    // It was deleted meanwhile, which this computer has not heard: the name goes without it.
    ben.sync.files!.everyMs = 60_000;
    edit(ben, 'src/c.ts');
    ben.memory.db
      .prepare("UPDATE file_names SET goal = ? WHERE path = 'src/c.ts'")
      .run(`g_${'x'.repeat(24)}`);
    await ben.sync.files!.flush();
    expect(named().map((body) => body.goal?.slice(0, 4))).toEqual([
      id.slice(0, 4),
      undefined,
      'g_xx',
      undefined,
    ]);
    await knows(chen, 'src/a.ts', 'src/b.ts', 'src/c.ts');
  });

  it('the board shows the file to both, with the goal it is for', async () => {
    await chen.route('/goals/add', { project: acme.api, text: 'Retry failed uploads', take: true });
    await ben.sync.sync();
    edit(chen, [ORDERS, 'src/chen.ts']);
    edit(ben, [ORDERS, 'src/ben.ts']);
    await knows(ben, ORDERS, 'src/chen.ts');
    await knows(chen, ORDERS, 'src/ben.ts');
    const board = await ben.route<BoardView>('/goals/board');
    expect(board.files).toEqual({ open: true, from: null });
    expect(board.headsUp).toMatchObject([
      {
        project: acme.api,
        path: ORDERS,
        user: chen.id,
        name: 'Chen',
        goal: 'Retry failed uploads',
      },
    ]);
    const { headsUp } = await chen.route<BoardView>('/goals/board');
    expect(headsUp).toMatchObject([{ path: ORDERS, name: 'Ben', goal: null }]);
  });

  it('a paused session hears it, and leaves no trace: not here, and not at the server', async () => {
    edit(chen, ORDERS);
    await knows(ben, ORDERS);
    expect(edit(ben, [ORDERS, 'src/secret-plan.ts'], { paused: true })).toContain('Heads-up');
    expect(edit(ben, ORDERS, { paused: true })).toBeNull();
    await settled(ben);
    expect(rows(ben, 'heads_ups')).toEqual([]);
    expect(rows(ben, 'file_names')).toEqual([]);
    expect(JSON.stringify(calls)).not.toContain('secret-plan');
  });

  it('a session that is paused before its names went: they stay here', async () => {
    const at = Date.now();
    ben.memory.db
      .prepare(
        `INSERT INTO sessions(id, file, cwd, started, last_activity, agent, paused)
         VALUES ('claude:one', 'x', '/work', ?, ?, 'claude-code', 0)`,
      )
      .run(at, at);
    edit(ben, 'src/secret-plan.ts', { session: 'claude:one' });
    setSessionFlags(ben.memory.db, 'claude:one', { paused: true });
    edit(ben, ORDERS, { session: 'claude:two' });
    await knows(chen, ORDERS);
    expect(JSON.stringify(calls)).not.toContain('secret-plan');
    expect(rows(ben, 'file_names')).toEqual([ORDERS]);
  });

  it('git is asked in the work tree a name came from, also after the service started again', async () => {
    const repo = await here(ben, 'ben-trees', 'api', { [ORDERS]: '0' });
    const tree = join(dir.path, 'ben-tree');
    git(repo, 'worktree', 'add', '-q', '-b', 'other', tree);
    writeFileSync(join(tree, '.gitignore'), 'diary/\n');
    ben.sync.files!.everyMs = 60_000;
    edit(ben, ['diary/monday.md', ORDERS], { top: tree });
    const { file_names: kept } = {
      file_names: ben.memory.db.prepare('SELECT DISTINCT top FROM file_names').all(),
    };
    expect(kept).toEqual([{ top: tree }]);
    await settled(ben);
    await knows(chen, ORDERS);
    expect(JSON.stringify(calls)).not.toContain('diary');
  });

  it('a run works in a copy: it says nothing and hears nothing', async () => {
    edit(chen, ORDERS);
    await knows(ben, ORDERS);
    const copy = await gitRepo(join(ben.root, 'copies', 't_1', 'l0'), { 'a.txt': 'a' });
    expect(edit(ben, ORDERS, { top: copy })).toBeNull();
    expect(edit(ben, ORDERS, { session: 'research:t_1' })).toBeNull();
    await settled(ben);
    expect(rows(ben, 'file_names')).toEqual([]);
    expect(edit(ben, ORDERS)).toContain('Heads-up');
  });

  it('what never goes: ignored, secret, outside, somebody else’s, and what most changes touch', async () => {
    const repo = await here(ben, 'ben-full', 'api', {
      '.gitignore': 'build/\n*.local.ts\n',
      'pnpm-lock.yaml': '0',
      [ORDERS]: '0',
    });
    for (let n = 1; n <= 24; n++) {
      writeFileSync(join(repo, 'pnpm-lock.yaml'), String(n));
      // A file in every eighth change is one that people work on.
      if (n % 8 === 0) writeFileSync(join(repo, ORDERS), String(n));
      git(repo, 'commit', '-qam', `change ${n}`);
    }
    // Ignored, and in the repository all the same: git does not ignore it.
    mkdirSync(join(repo, 'build'));
    writeFileSync(join(repo, 'build', 'kept.js'), '1');
    git(repo, 'add', '-f', 'build/kept.js');
    await gitRepo(join(repo, 'other', 'clone'), { 'theirs.ts': '1' });
    mkdirSync(join(dir.path, 'private'));
    symlinkSync(join(dir.path, 'private'), join(repo, 'link'));
    const never = [
      'build/out.js',
      'src/ben.local.ts',
      '.env',
      'keys/id_rsa',
      'deploy/prod.key',
      '.git/config',
      'other/clone/theirs.ts',
      'link/plan.md',
      '../elsewhere.ts',
      '/etc/passwd',
      'pnpm-lock.yaml',
      `src/${'x'.repeat(FILE_LIMITS.path)}.ts`,
    ];
    const goes = [ORDERS, 'build/kept.js', 'src/new file.ts', ':odd.ts'];
    edit(ben, [...never, ...goes]);
    await knows(chen, ...goes);
    await settled(ben);
    expect(
      named()
        .flatMap((body) => body.files.map((file) => file.path))
        .sort(),
    ).toEqual([...goes].sort());
    const all = JSON.stringify(calls);
    for (const path of never) expect(all, path).not.toContain(path);
    // Nor do they stay here.
    expect(rows(ben, 'file_names')).toEqual([...goes].sort());
    // Only a name and how long ago ever goes, and the goal.
    for (const body of named())
      for (const file of body.files) expect(Object.keys(file)).toEqual(['path', 'ago']);
  });

  it('with few changes in a repository, none of its files is one that most of them touch', async () => {
    const repo = await here(ben, 'ben-young', 'api', { 'pnpm-lock.yaml': '0' });
    for (let n = 1; n <= 5; n++) {
      writeFileSync(join(repo, 'pnpm-lock.yaml'), String(n));
      git(repo, 'commit', '-qam', `change ${n}`);
    }
    edit(ben, 'pnpm-lock.yaml');
    await knows(chen, 'pnpm-lock.yaml');
  });

  it('without the server: Ben hears what is known here, and his names go when it is back', async () => {
    edit(chen, ORDERS);
    await knows(ben, ORDERS);
    const back = cut(ben);
    // As when the live channel is lost: what the server can do is asked anew, and nobody answers.
    ben.sync.forgetInfo();
    await ben.sync.sync().catch(() => {});
    expect(ben.sync.state).toBe('offline');
    expect([...ben.sync.features]).toEqual([]);
    expect(edit(ben, ORDERS)).toContain("Heads-up: Chen's agent changed src/orders.ts");
    expect(await state(ben)).toMatchObject({ open: true, api: { yes: true, others: 1 } });
    await ben.sync.files!.flush();
    expect(named().flatMap((body) => body.files)).toHaveLength(1);
    back();
    await ben.sync.sync();
    await knows(chen, ORDERS);
  });

  it('a server that never answers holds no agent up', async () => {
    edit(chen, ORDERS);
    await knows(ben, ORDERS);
    const asked = vi.spyOn(ben.sync.api!, 'request').mockReturnValue(new Promise(() => {}));
    // An answer, not a promise of one.
    expect(typeof edit(ben, ORDERS)).toBe('string');
    await until(() => asked.mock.calls.some(([, path]) => path.endsWith('/files')));
    expect(edit(ben, 'src/next.ts')).toBeNull();
    expect(rows(ben, 'file_names')).toEqual(['src/next.ts', ORDERS]);
  });
});
