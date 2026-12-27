// The check of a request beside the project's own test runner (tests/research/request-runners*.test.ts).
import { afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  Board,
  bwrapAvailable,
  requestFolder,
  runCoordinator,
  runInputs,
  TaskStore,
  tryCheck,
  workSpec,
  writeRequestTest,
  type SandboxConfig,
} from '@mypi/research';
import { fakeAgent, type Step } from './research.js';
import type { Runner } from './runners.js';
import { git, gitRepo, tempDir } from './tmp.js';

export const NAME = 'request-1a2b3c';
export const TEST = {
  name: 'state.test.js',
  text: "const { field } = require('../../../src/orders.js');\nif (field() !== 'state') throw new Error(field());\n",
};
export const CHECK = `node ${requestFolder(NAME)}/${TEST.name}`;
export const DONE = { 'src/orders.js': "exports.field = () => 'state';\n" };
export const ISOLATIONS = [...(bwrapAvailable() ? (['bwrap'] as const) : []), 'worktree' as const];

export let dir: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => (dir = await tempDir('mypi-runners-')));
afterEach(() => dir.cleanup());

export const project = async (runner: Runner) => {
  const repo = await gitRepo(join(dir.path, 'api'), runner.files);
  runner.install?.(repo);
  return repo;
};
export const specOf = (tests: string | null, check = CHECK) => {
  const { spec } = workSpec({
    name: NAME,
    goal: 'The orders module names its field state.',
    check,
    files: ['src/**', 'test/**'],
    tests,
    network: false,
  });
  // The Node that runs this test, wherever it is: a sandbox shows the system's folders and the home's.
  spec.scope.path = [dirname(process.execPath)];
  return spec;
};
export const sandboxAs = (isolation: SandboxConfig['isolation']) => (copy: string) => ({
  isolation,
  worktree: copy,
  readOnly: [],
  data: [],
  path: [dirname(process.execPath)],
  network: false,
  cache: join(dir.path, 'cache'),
  protect: [],
});
/** Try the check as Start does: the project's own tests too. */
export const trial = (
  repo: string,
  isolation: SandboxConfig['isolation'],
  tests = 'npm test',
  check = CHECK,
) =>
  tryCheck({
    repo,
    commit: git(repo, 'rev-parse', 'HEAD'),
    spec: specOf(tests, check),
    test: TEST,
    path: join(dir.path, 'worktrees', 'trial'),
    sandbox: sandboxAs(isolation),
    tests: true,
  });
/** A run for a request, with what its agent does; `go` runs it to its end, or until it is stopped. */
export function runOf(
  repo: string,
  isolation: SandboxConfig['isolation'],
  tests = 'npm test',
  given = specOf(tests),
) {
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const store = new TaskStore(db);
  const id = 'task-request';
  const artifacts = join(dir.path, 'research');
  const lane = join(dir.path, 'worktrees', id, 'l1');
  return {
    store,
    lane,
    own: join(lane, requestFolder(NAME), TEST.name),
    async create(request: string | null = 'th_1') {
      await writeRequestTest(runInputs(join(artifacts, id)), NAME, TEST);
      store.create({
        id,
        name: NAME,
        project: 'p-api',
        repo,
        specPath: `.mypi/research/${NAME}.md`,
        specHash: 'h',
        spec: given,
        kind: 'build',
        isolation,
        direction: null,
        ...(request ? { request, base: git(repo, 'rev-parse', 'HEAD') } : {}),
      });
    },
    go: (steps: Record<number, Step>, signal?: AbortSignal) =>
      runCoordinator(id, {
        store,
        board: new Board(db),
        artifacts,
        worktrees: join(dir.path, 'worktrees'),
        agentDir: join(dir.path, 'agent'),
        model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
        protect: [],
        tickMs: 20,
        agent: fakeAgent(steps, new Map()),
        ...(signal ? { signal } : {}),
      }),
    attempts: () => store.experiments(id).map((e) => [e.status, e.note]),
    log: (name: string) => readFileSync(join(artifacts, id, name), 'utf8'),
    close: () => db.close(),
  };
}
export const bash = (command: string) => ({
  tool: 'bash',
  args: { command: `${command}; echo "exit $?"` },
});
