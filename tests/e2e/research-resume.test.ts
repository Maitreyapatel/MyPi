import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from '../helpers/fake-openai.js';
import { mypi, testEnv, type Env, piDir } from '../helpers/cli.js';

const SPEC = `# Goal
Lower the iteration count.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: params.json
read-only: metric.js

# Budget
experiments: 3   experiment timeout: 60s   metric timeout: 30s
`;
let dir: Awaited<ReturnType<typeof tempDir>>;
let llm: FakeOpenAI;
let env: Env;
let repo: string;
let slow = true;
function reply(request: FakeRequest) {
  const system = messageText(request.messages[0]?.content);
  if (system.includes('automated experiment log')) return { text: '{"lessons":[],"next":[]}' };
  if (system.includes('long-term memory')) return { text: '{"ops":[],"episode":null}' };
  const all = request.messages.map((m) => messageText(m.content)).join('\n');
  const n = Number(/Experiment (\d+) of/.exec(all)?.[1] ?? 0);
  const tools = request.messages.filter((m) => m.role === 'tool').length;
  // The first agent stalls so the test can kill its coordinator mid-experiment.
  const delayMs = n === 1 && slow ? 60_000 : 0;
  if (tools === 0)
    return {
      delayMs,
      toolCalls: [
        {
          name: 'write',
          arguments: { path: 'params.json', content: `{"iterations": ${1000 - n * 100}}\n` },
        },
      ],
    };
  return {
    toolCalls: [
      {
        name: 'submit_experiment',
        arguments: { hypothesis: `iterations ${1000 - n * 100}`, summary: 'ok' },
      },
    ],
  };
}
beforeAll(async () => {
  dir = await tempDir('mypi-resume-e2e-');
  env = testEnv(dir.path, {
    MYPI_WATCHDOG_MS: '1000',
    MYPI_STALE_MS: '20000',
    MYPI_AGENT_RETRIES: '0',
  });
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': "console.log(JSON.stringify({ score: require('./params.json').iterations }));\n",
    'params.json': '{"iterations": 1000}\n',
    '.mypi/research/speed.md': SPEC,
  });
  llm = await fakeOpenAI(reply);
  await mypi(env, repo, 'setup');
  await configureAgent(piDir(env), llm.url);
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await llm.close();
  await dir.cleanup();
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Snapshot = {
  task: { id: string; state: string; experiments: number; kept: number; best: number };
  experiments: { n: number; status: string; note: string | null }[];
  notes: { text: string }[];
};
test('a killed coordinator is restarted; the interrupted attempt is cancelled and the run finishes', async () => {
  await mypi(env, repo, 'research', 'run', 'speed', '--worktree-only');
  const snap = async () =>
    JSON.parse(await mypi(env, repo, 'research', 'status', 'speed', '--json')) as Snapshot;
  let detail = await snap();
  for (let i = 0; i < 100 && !detail.experiments.some((e) => e.status === 'running'); i++) {
    await sleep(200);
    detail = await snap();
  }
  expect(detail.experiments[0]?.status).toBe('running');
  // Steering from the CLI is stored and shows up in the run.
  expect(
    await mypi(env, repo, 'research', 'steer', 'speed', 'Keep params.json valid JSON'),
  ).toContain('Sent to the team');

  const contexts = await readdir(join(env.MYPI_DATA_DIR, 'contexts'));
  const vault = join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite');
  const db = new DatabaseSync(vault, { readOnly: true });
  const pid = Number(
    (db.prepare('SELECT pid FROM tasks WHERE id = ?').get(detail.task.id) as { pid: number }).pid,
  );
  db.close();
  expect(pid).toBeGreaterThan(0);
  process.kill(pid, 'SIGKILL');
  slow = false;
  for (let i = 0; i < 200 && !['done', 'failed', 'stopped'].includes(detail.task.state); i++) {
    await sleep(300);
    detail = await snap();
  }
  expect(detail.task.state).toBe('done');
  expect(detail.experiments[0]).toMatchObject({ status: 'cancelled' });
  expect(detail.experiments.filter((e) => e.status !== 'cancelled')).toHaveLength(3);
  expect(detail.task.experiments).toBe(3);
  expect(detail.notes.map((n) => n.text)).toContain('Keep params.json valid JSON');
  const log = await mypi(env, repo, 'research', 'log', 'speed');
  expect(log).toContain('note to the team');
  expect(contexts).toHaveLength(1);
}, 120_000);

test('a run that failed in setup restarts with the edited spec when resumed', async () => {
  const path = join(repo, '.mypi', 'research', 'early.md');
  const spec = (setup: string) =>
    SPEC.replace('experiments: 3', 'experiments: 1') +
    (setup ? `\n# Setup\ncommand: ${setup}\n` : '');
  await writeFile(
    path,
    spec(`node -e "console.error('git remote origin found'); process.exit(1)"`),
  );
  await mypi(env, repo, 'research', 'run', 'early', '--worktree-only');
  const snap = async () =>
    JSON.parse(await mypi(env, repo, 'research', 'status', 'early', '--json')) as Snapshot & {
      task: { error: string | null };
    };
  let detail = await snap();
  for (let i = 0; i < 100 && detail.task.state !== 'failed'; i++) {
    await sleep(200);
    detail = await snap();
  }
  expect(detail.task.state).toBe('failed');
  expect(detail.task.error).toContain("Setup failed in the run's copy");
  expect(detail.experiments).toHaveLength(0);
  // For people a failed run reads "stopped", and the list says why. `--json` keeps `failed`.
  expect(await mypi(env, repo, 'research', 'status')).toMatch(
    /early\s+stopped\s+0 of 1 attempts done, 0 kept · .* · error: Setup failed in the run's copy/,
  );
  expect(await mypi(env, repo, 'status')).toMatch(/early\s+stopped\s+0 of 1 attempts done, 0 kept/);
  // The owner removes the setup step and resumes: the run starts over on the edited spec.
  await writeFile(path, spec(''));
  await mypi(env, repo, 'research', 'resume', 'early');
  detail = await snap();
  for (let i = 0; i < 200 && !['done', 'failed'].includes(detail.task.state); i++) {
    await sleep(300);
    detail = await snap();
  }
  expect(detail.task.state).toBe('done');
  expect(detail.experiments).toHaveLength(1);
  const db = new DatabaseSync(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'), {
    readOnly: true,
  });
  const row = db.prepare('SELECT spec FROM tasks WHERE id = ?').get(detail.task.id) as {
    spec: string;
  };
  db.close();
  expect(JSON.parse(row.spec).setup).toBeNull();
}, 120_000);
