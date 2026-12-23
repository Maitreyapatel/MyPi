// 0.35 (STEP3 A9): from a request to work that is checked, in projects whose test command finds tests in its
// own way. The plan brings a small test that fails until the work is done. The project's tests pass today,
// and Start must see that: the first try with a real model was refused here.
import { afterEach, describe, expect, it } from 'vitest';
import { bwrapAvailable } from '@mypi/research';
import {
  annAndBen,
  ASKED,
  CHECK,
  DONE,
  inState,
  request,
  submit,
} from '../helpers/request-work.js';
import { RUNNERS } from '../helpers/runners.js';
import { git } from '../helpers/tmp.js';

let world: Awaited<ReturnType<typeof annAndBen>> | undefined;
afterEach(() => world?.close());

const bash = (command: string) => ({ name: 'bash', arguments: { command } });

for (const sandboxed of [true, false])
  describe.skipIf(sandboxed && !bwrapAvailable())(
    sandboxed ? 'in a sandbox' : 'without a sandbox',
    () => {
      // A sandbox shows the first Node of the system or the home, which may be too old for vitest: that one
      // is in tests/research/request-runners.test.ts, with the Node that runs the tests.
      for (const [name, runner] of Object.entries(RUNNERS))
        it.skipIf(sandboxed && name === 'vitest')(
          `${name}: a plan, Start, and the work is checked`,
          async () => {
            world = await annAndBen('mypi-runner-', runner.files);
            const { ann, repo } = world;
            runner.install?.(repo);
            const heard: string[] = [];
            const {
              ready,
              start,
              ended,
              plan: read,
            } = await world.at(
              {
                work: () => [
                  bash('npm test && echo THEY-PASS'),
                  bash(`${CHECK(world!.last())} || echo NOT-YET`),
                  DONE,
                  submit('Name the field state'),
                ],
                heard: (text) => void heard.push(text),
              },
              { sandboxed },
            );
            const id = await request(ann, ASKED);
            const { plan } = await ready(id);
            expect(plan).toMatchObject({
              tests: 'npm test',
              test: { name: 'state.test.js' },
              trial: { state: sandboxed ? 'fails' : 'later' },
              stops: null,
            });
            expect(await start(id, { unsandboxed: true })).toMatchObject({ started: true });
            const task = await ended(id);
            expect([task.error, task.state, task.kept]).toEqual([null, 'done', 1]);
            expect((await read(id)).run!.line).toBe('The check passed 3 of 3 times.');
            await inState(ann, id, 'checked');
            // What the agent was told by the same commands.
            expect(heard.join('\n')).toContain('THEY-PASS');
            expect(heard.join('\n')).toContain('NOT-YET');
            expect(git(repo, 'diff', '--name-only', task.baseCommit!, task.branch!)).toBe(
              'src/orders.js',
            );
            expect(git(repo, 'status', '--porcelain')).toBe('');
          },
          90_000,
        );
    },
  );
