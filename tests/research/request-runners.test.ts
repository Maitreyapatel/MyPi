// 0.35 (STEP3 A9): a request may bring a test of its own, which fails until the work is done. The project's
// own test command must not meet it, whatever that command collects: not when it is tried at Start, not
// before the first attempt, not in an attempt, neither by MyPi nor by the agent.
import { describe, expect, it } from 'vitest';
import { requestFolder } from '@mypi/research';
import { seen } from '../helpers/research.js';
import { RUNNERS } from '../helpers/runners.js';
import { git } from '../helpers/tmp.js';
import {
  NAME,
  TEST,
  CHECK,
  DONE,
  ISOLATIONS,
  project,
  trial,
  runOf,
  bash,
} from '../helpers/request-runners.js';

for (const isolation of ISOLATIONS)
  describe(isolation === 'bwrap' ? 'in a sandbox' : 'without a sandbox', () => {
    for (const [name, runner] of Object.entries(RUNNERS))
      it(`${name}: passes at Start and in every attempt, and the check still decides`, async () => {
        const repo = await project(runner);
        const tried = await trial(repo, isolation);
        expect(tried, tried.tail).toMatchObject({
          state: 'fails',
          text: 'It fails today, as it should.',
        });
        const run = runOf(repo, isolation);
        await run.create();
        const final = await run.go({
          1: {
            calls: [bash('npm test'), bash(CHECK), bash(`ls ${requestFolder(NAME)}`)],
            files: { 'src/orders.js': "exports.field = () => 'stat';\n" },
            submit: 'Not yet',
          },
          2: { files: DONE, submit: 'Name the field state' },
        });
        expect([final.error, final.state, final.confirmation?.effect]).toEqual([null, 'done', 3]);
        expect(run.attempts().map(([status]) => status)).toEqual(['discarded', 'kept']);
        // The agent's `npm test` passes before the work is done, as MyPi's does. Its check does not.
        const [tests, check, listed] = seen.get(1)!;
        expect(tests, tests).toContain('exit 0');
        expect(tests).not.toContain(TEST.name);
        expect(check).toContain('Error: status');
        expect(check).toContain('exit 1');
        expect(listed).toContain(TEST.name);
        expect(run.log('check.log')).not.toContain(TEST.name);
        // It is in nothing that the work leaves.
        expect(git(repo, 'diff', '--name-only', 'main', final.branch!)).toBe('src/orders.js');
        expect(git(repo, 'status', '--porcelain')).toBe('');
        run.close();
      }, 90_000);
  });
