import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from '../helpers/fake-openai.js';
import { mypi, PiRpc, testEnv, type Env, piDir } from '../helpers/cli.js';

const SUMMARY = `## Goal\nPick a package manager.\n\n## Key Decisions\n- Use pnpm.\n\n## Next Steps\n1. Set up CI with pnpm.\n`;
let dir: Awaited<ReturnType<typeof tempDir>>;
let llm: FakeOpenAI;
let env: Env;
let repo: string;
const isExtract = (r: FakeRequest) =>
  messageText(r.messages[0]?.content).includes('long-term memory');
const isChat = (r: FakeRequest) =>
  !isExtract(r) && !messageText(r.messages.at(-1)?.content).includes('summar');
const chats = () => llm.requests.filter(isChat);
const allText = (r: FakeRequest) => r.messages.map((m) => messageText(m.content)).join('\n');

beforeAll(async () => {
  dir = await tempDir('mypi-e2e-');
  env = testEnv(dir.path);
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'repo'), { 'README.md': '# demo\n' });
  llm = await fakeOpenAI((request) => {
    const system = messageText(request.messages[0]?.content);
    if (system.includes('long-term memory'))
      return {
        text: JSON.stringify({
          ops: [],
          episode: { summary: 'Chose pnpm.', next_step: 'Set up CI' },
        }),
      };
    const last = messageText(request.messages.at(-1)?.content);
    if (/summar/i.test(last) || /summar/i.test(system)) return { text: SUMMARY };
    return { text: allText(request).includes('[m:1]') ? 'Use pnpm here [m:1].' : 'No notes.' };
  });
  await mypi(env, repo, 'setup');
  await configureAgent(piDir(env), llm.url);
  await mypi(
    env,
    repo,
    'remember',
    'Use pnpm, not npm, in this repo',
    '--project',
    '--type',
    'convention',
  );
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await llm.close();
  await dir.cleanup();
});

test('real Pi session: recall is visible, not persisted, prefix-stable, cited, and forgettable', async () => {
  const pi = new PiRpc(env, repo);
  try {
    await pi.prompt('Which package manager should I use to install dependencies here?');
    const first = chats()[0]!;
    const userIndex = first.messages.findIndex(
      (m) => m.role === 'user' && messageText(m.content).includes('Which package manager'),
    );
    const recall = first.messages
      .slice(userIndex + 1)
      .find((m) => messageText(m.content).includes('[m:1]'));
    expect(recall, 'recall block follows the prompt').toBeDefined();
    expect(messageText(recall!.content)).toContain('Use pnpm, not npm');

    await pi.prompt('Thanks. How should the CI job install the dependencies for this repo then?');
    const second = chats()[1]!;
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);

    const sessions = join(
      env.MYPI_DATA_DIR,
      'contexts',
      (await readdir(join(env.MYPI_DATA_DIR, 'contexts')))[0]!,
      'sessions',
    );
    const file = (await readdir(sessions)).find((f) => f.endsWith('.jsonl'))!;
    const lines = (await readFile(join(sessions, file), 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.some((l) => l.type === 'custom' && l.customType === 'mypi.recall')).toBe(true);
    const persistedMessages = lines
      .filter((l) => l.type === 'message' || l.type === 'custom_message')
      .map((l) => JSON.stringify(l));
    expect(
      persistedMessages.some((l) => l.includes('Use pnpm, not npm') && !l.includes('"assistant"')),
    ).toBe(false);

    const shown = JSON.parse(await mypi(env, repo, 'memory', 'show', '1', '--json')) as {
      useCount: number;
      injected: number;
    };
    expect(shown.useCount).toBeGreaterThanOrEqual(1);
    expect(shown.injected).toBeGreaterThanOrEqual(1);

    await mypi(env, repo, 'memory', 'forget', '1', '--yes');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await pi.prompt('And which package manager again for the dependencies install?');
    const third = chats().at(-1)!;
    expect(allText(third)).not.toContain('Use pnpm, not npm');
  } finally {
    await pi.close();
  }
  // Ending the session triggers learning: the fake model returns an episode summary.
  let status = { memory: { episodes: 0 } };
  for (let i = 0; i < 40 && status.memory.episodes === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    status = JSON.parse(await mypi(env, repo, 'status', '--json')) as typeof status;
  }
  expect(status.memory.episodes).toBeGreaterThanOrEqual(1);
  expect(llm.requests.some(isExtract)).toBe(true);
}, 120_000);
