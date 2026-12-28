// One home with a service, a project with a spec, and a stand-in model (tests/e2e/research*-cli.test.ts).
import { afterAll, beforeAll } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { steadyClock } from './steady-clock.js';
import { gitRepo, tempDir } from './tmp.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from './fake-openai.js';
import { mypi, testEnv, type Env, piDir } from './cli.js';

export const SPEC = `# Goal
Lower the iteration count.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: params.json
read-only: metric.js

# Budget
experiments: 2   experiment timeout: 60s   metric timeout: 30s
`;
export let dir: Awaited<ReturnType<typeof tempDir>>;
export let llm: FakeOpenAI;
export let env: Env;
export let repo: string;
/** What the stand-in provider does: refuse the experiments' sign-in, as an expired one is refused (0.32). */
export const provider = { refuses: false };
export function reply(request: FakeRequest) {
  const system = messageText(request.messages[0]?.content);
  if (system.includes('automated experiment log'))
    return {
      text: JSON.stringify({
        lessons: ['Halving iterations to 500 lowered the score.'],
        next: ['Try 250.'],
      }),
    };
  if (system.includes('long-term memory')) return { text: '{"ops":[],"episode":null}' };
  const all = request.messages.map((m) => messageText(m.content)).join('\n');
  if (provider.refuses && /Experiment \d+ of/.test(all))
    return { status: 401, error: 'Incorrect API key provided.' };
  const n = Number(/Experiment (\d+) of/.exec(all)?.[1] ?? 0);
  const tools = request.messages.filter((m) => m.role === 'tool').length;
  const value = n === 1 ? 500 : 900;
  if (tools === 0)
    return {
      toolCalls: [
        {
          name: 'write',
          arguments: { path: 'params.json', content: `{"iterations": ${value}}\n` },
        },
      ],
    };
  return {
    toolCalls: [
      {
        name: 'submit_experiment',
        // The first agent says what it expects (0.27); the second calls it as before.
        arguments: {
          hypothesis: `Set iterations to ${value}`,
          summary: 'ok',
          ...(n === 1 ? { cause: 'Too many iterations', expected: 480 } : {}),
        },
      },
    ],
  };
}
beforeAll(async () => {
  dir = await tempDir('mypi-research-e2e-');
  env = testEnv(dir.path);
  await mkdir(env.HOME, { recursive: true });
  env.PATH = `${await steadyClock(env.HOME)}:${env.PATH}`;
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
