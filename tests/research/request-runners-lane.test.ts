// 0.35 (STEP3 A9): the test of a request stays what its person read, whatever the project's own tests or a
// broken-off run do to it.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDb } from '@mypi/memory';
import { Board, parseSpec, requestFolder, runCoordinator, writeRequestTest } from '@mypi/research';
import { fakeAgent } from '../helpers/research.js';
import { RUNNERS } from '../helpers/runners.js';
import {
  NAME,
  TEST,
  CHECK,
  DONE,
  ISOLATIONS,
  dir,
  project,
  runOf,
} from '../helpers/request-runners.js';

for (const isolation of ISOLATIONS)
  describe(isolation === 'bwrap' ? 'in a sandbox' : 'without a sandbox', () => {
    it('a change that breaks the project’s own tests is not kept, though the check passes', async () => {
      const repo = await project(RUNNERS['a runner that collects every test there is']!);
      const run = runOf(repo, isolation);
      await run.create();
      await run.go({
        1: {
          files: { ...DONE, 'test/more.test.js': "throw new Error('broken');\n" },
          submit: 'Break',
        },
        2: { files: DONE, submit: 'Name the field state' },
      });
      expect(run.attempts()).toEqual([
        ['discarded', 'broke the check (`npm test` exited 1)'],
        ['kept', 'acceptance passes'],
      ]);
      run.close();
    }, 60_000);

    it('the tests that would keep it, change it or lead out of the copy do nothing of that', async () => {
      const outside = join(dir.path, 'outside');
      const kept = join(outside, 'research', NAME, 'mine.txt');
      const repo = await project({
        files: {
          ...RUNNERS['a runner that collects every test there is']!.files,
          'mine.js': `const fs = require('fs');
if (fs.existsSync('.mypi/research/${NAME}/${TEST.name}')) process.exit(1);
fs.rmSync('.mypi', { recursive: true, force: true });
if (require('./src/orders.js').field() === 'status') fs.symlinkSync(${JSON.stringify(outside)}, '.mypi');
else {
  fs.mkdirSync('.mypi/research/${NAME}', { recursive: true });
  fs.writeFileSync('.mypi/research/${NAME}/${TEST.name}', '');
  fs.writeFileSync('.mypi/research/${NAME}/package.json', '{ "type": "module" }');
}
`,
        },
      });
      mkdirSync(dirname(kept), { recursive: true });
      writeFileSync(kept, 'his own');
      const run = runOf(repo, isolation, 'node mine.js');
      await run.create();
      let back = '';
      const final = await run.go({
        1: {
          onStart: () => void (back = readFileSync(run.own, 'utf8')),
          files: { 'src/orders.js': "exports.field = () => 'stat';\n" },
          submit: 'Not yet',
        },
        2: { files: DONE, submit: 'Name the field state' },
      });
      expect(back).toBe(TEST.text);
      expect([final.error, final.state, final.confirmation?.effect]).toEqual([null, 'done', 3]);
      expect(readFileSync(kept, 'utf8')).toBe('his own');
      expect(existsSync(join(outside, 'research', NAME, TEST.name))).toBe(false);
      run.close();
    }, 60_000);

    for (const how of ['stopped', 'killed'] as const)
      it(`${how} while the project’s tests run, it goes on with its test in place`, async () => {
        const repo = await project({
          files: {
            ...RUNNERS['a runner that collects every test there is']!.files,
            // Waits until the run was broken off once, then runs the tests.
            'slow.js': `const fs = require('fs');
fs.writeFileSync('started.txt', '');
if (fs.existsSync('go.txt')) require('./run-tests.js');
else setTimeout(() => {}, 60000);
`,
            '.gitignore': 'started.txt\ngo.txt\n',
          },
        });
        const run = runOf(repo, isolation, 'node slow.js');
        await run.create();
        const stop = new AbortController();
        const first = run.go({}, stop.signal).catch((error: unknown) => error);
        await expect
          .poll(() => existsSync(join(run.lane, 'started.txt')), { timeout: 20_000 })
          .toBe(true);
        expect(existsSync(run.own)).toBe(false);
        stop.abort();
        await first;
        expect(readFileSync(run.own, 'utf8')).toBe(TEST.text);
        // Killed, it could put nothing back.
        if (how === 'killed') rmSync(join(run.lane, '.mypi'), { recursive: true });
        writeFileSync(join(run.lane, 'go.txt'), '');
        run.store.update('task-request', { state: 'running', error: null, ended: null });
        const final = await run.go({ 1: { files: DONE, submit: 'Name the field state' } });
        expect([final.error, final.state, final.confirmation?.effect]).toEqual([null, 'done', 3]);
        run.close();
      }, 90_000);
  });
it('commands and reads of an agent take turns, so none misses the test while another runs', async () => {
  const repo = await project(RUNNERS['a runner that collects every test there is']!);
  const run = runOf(repo, 'worktree');
  await run.create();
  const said: string[] = [];
  const text = (result: { content: object[] }) =>
    result.content.map((c) => ('text' in c ? String(c.text) : '')).join('');
  const agent = fakeAgent({ 1: { files: DONE, submit: 'Name the field state' } }, new Map());
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  await runCoordinator('task-request', {
    store: run.store,
    board: new Board(db),
    artifacts: join(dir.path, 'research'),
    worktrees: join(dir.path, 'worktrees'),
    agentDir: join(dir.path, 'agent'),
    model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
    protect: [],
    tickMs: 20,
    agent: async (o) => {
      const call = (name: string, args: object) =>
        o.tools
          .find((t) => t.name === name)!
          .execute('call', args, undefined, undefined, undefined as never)
          .then(text, (error: Error) => error.message);
      said.push(
        ...(await Promise.all([
          call('bash', { command: `sleep 0.3; ls .m*/research/${NAME} || echo none` }),
          call('read', { path: `${requestFolder(NAME)}/${TEST.name}` }),
          call('bash', { command: `cat ${requestFolder(NAME)}/${TEST.name}` }),
        ])),
      );
      return agent(o);
    },
  });
  expect(said[0]).toContain('none');
  expect(said[1]).toContain("!== 'state'");
  expect(said[2]).toContain("!== 'state'");
  db.close();
  run.close();
}, 60_000);

it('a run of your own keeps its helper files where they are, also for its check', async () => {
  const repo = await project(RUNNERS['a runner that collects every test there is']!);
  const spec = parseSpec(
    `# Goal\nName the field state.\n\n# Acceptance\ncommand: ${CHECK}\nparse: exit-code\n\n# Check\ncommand: test -f ${requestFolder(NAME)}/state.test.js\n\n# Scope\neditable: src/**\n\n# Budget\nexperiments: 1   hours: 1   agents: 1\n`,
    `${NAME}.md`,
  );
  await writeRequestTest(repo, NAME, TEST);
  const run = runOf(repo, 'worktree', 'npm test', {
    ...spec,
    check: 'test -n "$(ls .m*/research/*/*.test.js)"',
  });
  await run.create(null);
  const final = await run.go({ 1: { files: DONE, submit: 'Name the field state' } });
  expect([final.error, final.state, final.kept]).toEqual([null, 'done', 1]);
  run.close();
}, 60_000);
