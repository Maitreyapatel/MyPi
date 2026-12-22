// 0.35: Pi is signed in and has a model, and its provider refuses it. `mypi doctor` called that ready.
// It says so after the first call that was refused, and no more once one works again.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MYPI, mypi, piDir, testEnv, type Env } from '../helpers/cli.js';
import { configureAgent, fakeOpenAI, type FakeOpenAI } from '../helpers/fake-openai.js';
import { tempDir } from '../helpers/tmp.js';
import { login } from '../helpers/web.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let llm: FakeOpenAI;
let env: Env;
let refuse = true;
beforeAll(async () => {
  dir = await tempDir('mypi-doctor-model-');
  // Neither Claude Code nor Codex is on this PATH: Pi is the only agent there is.
  env = testEnv(dir.path, { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` });
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'run'), { recursive: true });
  llm = await fakeOpenAI(() =>
    refuse ? { status: 401, error: 'Your authentication token has expired' } : { text: 'Hello.' },
  );
  await mypi(env, dir.path, 'setup', '--local');
  await configureAgent(piDir(env), llm.url);
}, 60_000);
afterAll(async () => {
  await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
  await llm.close();
  await dir.cleanup();
});

it('doctor, and the page Settings, say that the model was refused, until it answers again', async () => {
  // What it prints, also when it ends with an error.
  const doctor = () =>
    new Promise<string>((resolve) =>
      execFile(MYPI, ['doctor'], { env, cwd: dir.path, timeout: 60_000 }, (_error, stdout) =>
        resolve(stdout),
      ),
    );
  expect(await doctor()).toContain('✓ Pi with fixture/fixture');
  const { post } = await login(env, dir.path);
  const { id } = (await post('chat/new', { scope: 'global' })).body.chat as { id: string };
  const say = async () => {
    await post('chat/send', { chat: id, text: 'Hi', page: { page: 'home' } });
    for (let i = 0; i < 200; i++) {
      const { chat } = (await post('chat/get', { chat: id })).body as { chat: { state: string } };
      if (chat.state === 'idle' || chat.state === 'error') return chat.state;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('The chat did not end.');
  };
  expect(await say()).toBe('error');
  const out = await doctor();
  expect(out).toMatch(
    /○ Pi: fixture refused Pi's sign-in \(just now\)\. Start `[\w-]+` and type \/login to sign in again\./,
  );
  expect(out).toContain('✗ An agent to do the work: none can run yet');
  const { troubles } = (await post('status')).body as { troubles: { ref: string; kind: string }[] };
  expect(troubles).toMatchObject([{ agent: 'pi', ref: 'fixture', kind: 'login' }]);
  expect(JSON.stringify(troubles)).not.toContain('expired');
  refuse = false;
  expect(await say()).toBe('idle');
  expect(await doctor()).toContain('✓ Pi with fixture/fixture');
}, 90_000);
