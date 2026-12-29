// 0.35 (STEP3 A9): Ann, who does UI in acme/web, asks Ben to get something done in acme/api. His MyPi writes
// a plan; he reads it, changes it, and presses Start, or not. Nothing begins without him
// (requests-start.test.ts), the thread says where the work is (requests-thread.test.ts), and what he told his
// own agents stays with him (requests-private.test.ts). What runs, and what never does, is in
// requests-hostile.test.ts.
import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loggedOp, offeredOps, OPS, refusal as refusedRemotely } from '@mypi/remote';
import { sha256, type RequestView } from '@mypi/shared';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';
import { usedUp } from '../helpers/budget.js';
import { ASKED, CHECK, inState, planFor, request, workplace } from '../helpers/request-work.js';
import { git } from '../helpers/tmp.js';
import { API, list, page, until } from '../helpers/two-projects.js';
import { world, ann, ben, repo, origin, runs } from '../helpers/requests.js';

it('a paired browser reads the plan, and does nothing with it; its log does not say that there is one', async () => {
  await world.at({}, { spawn: () => {} });
  const classes = Object.entries(OPS).filter(([op]) => /^threads\/(plan|start$|decline$)/.test(op));
  expect(Object.fromEntries(classes)).toEqual({
    'threads/plan': 'read',
    'threads/plan/make': 'never',
    'threads/plan/save': 'never',
    'threads/start': 'never',
    'threads/decline': 'never',
  });
  for (const [op, cls] of classes) {
    expect([ben.routes.has(`/${op}`), EXPOSED_ROUTES.includes(op)], op).toEqual([true, true]);
    expect(
      refusedRemotely(op, {}, 'full', () => []),
      op,
    ).toBe(cls === 'read' ? null : 'Only the person at this computer can do that.');
  }
  // `goals/start` (0.36) starts a run of a goal the person took, as `research/launch` does: no request.
  expect(offeredOps('full', true).filter((op) => /plan|start|decline/.test(op))).toEqual([
    'research/plan',
    'threads/plan',
    'goals/start',
  ]);
  expect(loggedOp('threads/plan')).toBe('threads');
});

describe('from a request to checked work', () => {
  it('a plan, Start, a run, and the thread says where it is on both computers', async () => {
    const { ready, start, ended, store, plan: read } = await world.at();
    const id = await request(ann, ASKED);
    await inState(ann, id, 'passed');
    const { plan, sandbox } = await ready(id);
    expect(plan).toMatchObject({
      goal: 'The orders route names its field `state` in place of `status`.',
      check: CHECK(id),
      test: { name: 'state.test.js' },
      files: ['src/**', 'test/**'],
      tests: 'npm test',
      condition: '',
      network: false,
      pr: false,
      project: { key: API, name: 'api' },
      base: { branch: 'main', commit: git(origin, 'rev-parse', 'main') },
      trial: { state: sandbox ? 'fails' : 'later' },
      stops: null,
      marks: [],
    });
    expect(await start(id, { unsandboxed: true })).toMatchObject({ started: true });
    expect((await inState(ann, id, 'working', 'checked')).words).toMatch(
      /is working on it|is done/,
    );
    const task = await ended(id);
    expect([task.error, task.state, task.kept]).toEqual([null, 'done', 1]);
    expect((await inState(ann, id, 'checked')).words).toBe(
      'The work is done. Ben looks at it now.',
    );
    expect(await read(id)).toMatchObject({
      run: { id: task.id, line: 'The check passed 3 of 3 times.', ended: true },
    });
    // The result is on a branch of its own, and holds the change alone.
    expect(git(repo, 'diff', '--name-only', task.baseCommit!, task.branch!)).toBe('src/orders.js');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(store.forRequest(id)!.id).toBe(task.id);
    // Under Runs it says for whom it is. Nothing of that is in what a team's card is made from.
    const { tasks } = await ben.route<{ tasks: Record<string, unknown>[] }>('/research/list');
    expect(tasks).toMatchObject([{ id: task.id, request: id, askedBy: 'Ann' }]);
    expect(
      JSON.stringify(
        world.server.fake.seen.filter((c: { path: string }) => c.path.startsWith('push')),
      ),
    ).not.toMatch(/askedBy|"request"|Ann\b/);
  }, 90_000);

  it('nobody knows the folder of its test before: each plan has another', async () => {
    const { ready, plan } = await world.at({}, { spawn: () => {} });
    const folder = (view: RequestView) =>
      /\.mypi\/research\/(request-[0-9a-f]{10})\/state\.test\.js$/.exec(view.plan!.check)?.[1];
    const id = await request(ann, ASKED);
    const first = folder(await ready(id));
    expect(first).toBeTruthy();
    // It says nothing of the thread, whose id the asker chose.
    expect(first).not.toContain(sha256(id).slice(0, 6));
    await ben.route('/threads/plan/make', { id });
    await until(async () => {
      const view = await plan(id);
      return view.state === 'ready' && folder(view) !== first;
    });
    const second = folder(await ready(id));
    expect(second).toBeTruthy();
    // It stays with the plan, also when he changes that.
    const now = (await plan(id)).plan!;
    await ben.route('/threads/plan/save', { id, print: now.print, goal: 'Name it state.' });
    expect(folder(await plan(id))).toBe(second);
  }, 60_000);

  it('starts from the remote’s newest code, whatever is checked out or not pushed here', async () => {
    writeFileSync(join(repo, 'src/orders.js'), "exports.field = () => 'MOONDRIFT';\n");
    git(repo, 'checkout', '-q', '-b', 'mine');
    git(repo, 'commit', '-q', '-am', 'MOONDRIFT, not pushed');
    writeFileSync(join(repo, 'src/orders.js'), 'BROKEN(');
    const { ready, start, ended } = await world.at();
    const id = await request(ann, ASKED);
    const { plan } = await ready(id);
    expect(plan!.base!.commit).toBe(git(origin, 'rev-parse', 'main'));
    // Someone pushes before he presses Start.
    writeFileSync(join(origin, 'NEWER.md'), '');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'newer');
    await start(id, { unsandboxed: true });
    const task = await ended(id);
    expect([task.state, task.baseCommit]).toEqual(['done', git(origin, 'rev-parse', 'main')]);
    expect(git(repo, 'log', '-p', '--format=%B', task.branch!)).not.toContain('MOONDRIFT');
    expect(readFileSync(join(repo, 'src/orders.js'), 'utf8')).toBe('BROKEN(');
    expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('mine');
  }, 90_000);

  it('a remote that does not answer: it says so, and offers the last code it has, by its date', async () => {
    const { ready, start, ended } = await world.at();
    const id = await request(ann, ASKED);
    await ready(id);
    const known = git(repo, 'rev-parse', 'refs/remotes/origin/main');
    git(repo, 'config', '--unset', `url.${origin}.insteadOf`);
    git(repo, 'remote', 'set-url', 'origin', join(world.dir, 'nowhere'));
    git(repo, 'config', `url.${join(world.dir, 'nowhere')}.insteadOf`, `https://${API}.git`);
    git(repo, 'remote', 'set-url', 'origin', `https://${API}.git`);
    const answer = await start(id, { unsandboxed: true });
    expect(answer).toEqual({
      started: false,
      offer: {
        branch: 'main',
        commit: known,
        at: Number(git(repo, 'log', '-1', '--format=%ct', known)) * 1000,
        why: 'The project’s remote could not be reached.',
      },
    });
    expect([runs(), (await page(ben, id)).state]).toEqual([0, 'passed']);
    // Another commit than the one he was offered is offered again, not taken.
    expect(await start(id, { unsandboxed: true, base: 'f'.repeat(40) })).toMatchObject({
      started: false,
    });
    expect(await start(id, { unsandboxed: true, base: known })).toMatchObject({ started: true });
    expect((await ended(id)).baseCommit).toBe(known);
  }, 90_000);
});
describe('when there is no plan', () => {
  it('no folder of the project here: he hears of the request, and why; another computer may take it', async () => {
    // His second computer has the folder. The first leaves the request to it for a moment.
    const token = world.server.fake.addComputer(ben.id);
    const desk = await world.acme.computer('desk', token);
    await desk.sync.sync();
    await world.at({}, { folder: null, leaveMs: 1500 });
    const second = await workplace(desk, repo, world.script(), { leaveMs: 1500 });
    try {
      const id = await request(ann, ASKED, { project: API }).catch(() => request(ann, ASKED));
      const view = await second.ready(id);
      expect(view.plan!.project.key).toBe(API);
      await until(async () => (await page(ben, id)).state === 'passed');
      expect(await world.current().plan(id)).toMatchObject({
        state: 'none',
        why: 'There is no plan for this on this computer.',
        projects: [],
      });
    } finally {
      await second.close();
    }
    // Nobody else takes the next one: it reaches him all the same.
    const id = await request(ann, ASKED);
    await inState(ann, id, 'passed');
    const why = await until(async () => {
      const view = await world.current().plan(id);
      return view.state === 'none' && view.why?.startsWith('No folder') && view.why;
    });
    expect(why).toContain('No folder of the project it is about is on this computer.');
    expect((await list(ben, { needs: true })).map((t) => t.id)).toContain(id);
  }, 60_000);

  it('he may not look in his code, no model, past the day: why is said, and he can write one himself', async () => {
    const { plan } = await world.at({}, { spawn: () => {} });
    const why = async (id: string) =>
      until(async () => {
        const view = await plan(id).catch(() => null);
        const said = view?.state === 'none' && view.why;
        return said && !said.includes('has not looked at it yet') && said;
      });
    await world.acme.on(ben, { code: false });
    expect(await why(await request(ann, ASKED))).toContain('may not look in your code');
    await world.acme.on(ben, { code: true });
    usedUp(ben.memory.db, { draft: 30 });
    const id = await request(ann, ASKED);
    expect(await why(id)).toContain('wrote its drafts for today');
    const { goal, files } = planFor(id);
    const saved = await ben.route<Awaited<ReturnType<typeof plan>>>('/threads/plan/save', {
      id,
      project: API,
      goal,
      files,
      check: `node -e "if (require('./src/orders.js').field() !== 'state') process.exit(1)"`,
    });
    expect(saved).toMatchObject({ state: 'ready', plan: { stops: null, marks: [], why: '' } });
    ben.memory.db.exec("DELETE FROM budget WHERE purpose LIKE 'draft%'");
    // Or he has one made after all.
    await ben.route('/threads/plan/make', { id });
    await until(async () => (await plan(id)).plan?.why === 'The field is set in one place.');
  }, 60_000);
});
