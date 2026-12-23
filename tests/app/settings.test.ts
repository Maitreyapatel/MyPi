import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { findSetting, parseSettingArg, SETTINGS, validatePatch } from '@mypi/shared';
import { agentCheck, learningWithoutModel } from '../../apps/mypi/src/commands/basics.js';
import { MYPI, mypi, testEnv } from '../helpers/cli.js';
import { fakeAgents } from '../helpers/fake-agents.js';
import { tempDir } from '../helpers/tmp.js';

test('settings are checked: names, kinds, ranges; null resets; misspellings get a suggestion', () => {
  expect(new Set(SETTINGS.map((s) => s.cli)).size).toBe(SETTINGS.length);
  expect(findSetting('learning')?.key).toBe('extraction');
  expect(findSetting('dailyExtractions')?.cli).toBe('learning-calls-per-day');
  expect(validatePatch({ learning: false, 'max-agents': 4, dailyExtractions: 10 })).toEqual({
    extraction: false,
    researchMaxAgents: 4,
    dailyExtractions: 10,
  });
  expect(validatePatch({ 'chat-model': null })).toEqual({ chatModel: null });
  expect(() => validatePatch({ 'max-agents': 99 })).toThrow('1 to 16');
  expect(() => validatePatch({ 'research-model': 'gpt' })).toThrow('provider/model');
  expect(() => validatePatch({ 'ntfy-server': 'ntfy.sh' })).toThrow('https://');
  expect(() => validatePatch({ lerning: true })).toThrow('Unknown setting');
  try {
    validatePatch({ lerning: true });
  } catch (error) {
    expect((error as { fix?: string }).fix).toBe('Did you mean learning?');
  }
  // 0.33: a choice takes one of its values, by name.
  expect(findSetting('evidence-post')).toMatchObject({
    key: 'evidencePost',
    kind: 'choice',
    choices: ['ask', 'always', 'never'],
    default: 'ask',
  });
  expect(validatePatch({ 'evidence-post': 'always' })).toEqual({ evidencePost: 'always' });
  expect(() => validatePatch({ 'evidence-post': 'sometimes' })).toThrow(
    'evidence-post is ask, always or never.',
  );
  expect(parseSettingArg(findSetting('evidence-post')!, 'never')).toBe('never');
  // 0.34: sending how team rules are used is on unless the person turns it off.
  expect(findSetting('team-share-use')).toMatchObject({
    key: 'teamShareUse',
    group: 'Team',
    kind: 'bool',
    default: true,
  });
  expect(validatePatch({ 'team-share-use': false })).toEqual({ teamShareUse: false });
  // 0.35: how many answers a MyPi may send teammates by itself in a day.
  expect(findSetting('agent-answers-per-day')).toMatchObject({
    key: 'agentAnswersPerDay',
    group: 'Team',
    kind: 'int',
    min: 0,
    max: 500,
    default: 40,
  });
  expect(validatePatch({ 'agent-answers-per-day': 0 })).toEqual({ agentAnswersPerDay: 0 });
  expect(() => validatePatch({ 'agent-answers-per-day': 501 })).toThrow('0 to 500');
  const spec = findSetting('learning')!;
  expect(parseSettingArg(spec, 'off')).toBe(false);
  expect(parseSettingArg(spec, 'default')).toBe(null);
  expect(() => parseSettingArg(spec, 'maybe')).toThrow('on or off');
});

test('mypi settings shows and changes settings by name; memory settings still works', async () => {
  const dir = await tempDir('mypi-settings-');
  const env = testEnv(dir.path);
  try {
    await mkdir(env.HOME, { recursive: true });
    expect(await mypi(env, dir.path, 'settings', 'learning', 'off')).toContain('Saved.');
    const all = JSON.parse(await mypi(env, dir.path, 'settings', '--json')) as Record<
      string,
      unknown
    >;
    expect(all).toMatchObject({ learning: false, 'summary-hour': 8, 'ntfy-token': false });
    await mypi(env, dir.path, 'memory', 'settings', '--max-agents', '3');
    expect(await mypi(env, dir.path, 'settings', 'max-agents')).toMatch(/max-agents\s+3/);
    await mypi(env, dir.path, 'settings', 'max-agents', 'default');
    expect(await mypi(env, dir.path, 'settings', 'max-agents')).toMatch(/max-agents\s+6/);
    const bad = await new Promise<string>((resolve) =>
      execFile(MYPI, ['settings', 'max-agents', '99'], { env }, (_e, _o, stderr) =>
        resolve(stderr),
      ),
    );
    expect(bad).toContain('1 to 16');
  } finally {
    await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
    await dir.cleanup();
  }
}, 60_000);

test('journal ids undo one change; pause stops learning; doctor runs fully before setup', async () => {
  const dir = await tempDir('mypi-memory-cli-');
  const env = testEnv(dir.path);
  const run = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(MYPI, args, { env, cwd: dir.path, timeout: 60_000 }, (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
  try {
    await mkdir(env.HOME, { recursive: true });
    const doctor = await run('doctor');
    expect(doctor.out).toContain('○ Memory not created yet');
    expect(doctor.out).toContain('git');
    expect(doctor.out).toContain('/login');
    expect(doctor.code).toBe(1); // no model login in the test
    await mypi(env, dir.path, 'remember', 'Deploys run on Fridays');
    await mypi(env, dir.path, 'remember', 'Use pnpm, not npm');
    const journal = await mypi(env, dir.path, 'memory', 'journal');
    const ids = [...journal.matchAll(/^(\S{8})\s{2}/gm)].map((m) => m[1]!);
    expect(ids).toHaveLength(2);
    // The older change (the first note) is the second id listed.
    await mypi(env, dir.path, 'memory', 'undo', ids[1]!);
    const list = await mypi(env, dir.path, 'memory', 'list', '--everywhere');
    expect(list).not.toContain('Fridays');
    expect(list).toContain('pnpm');
    expect(await mypi(env, dir.path, 'memory', 'pause')).toContain('paused');
    expect(JSON.parse(await mypi(env, dir.path, 'settings', '--json')).learning).toBe(false);
    await mypi(env, dir.path, 'memory', 'resume');
    expect(JSON.parse(await mypi(env, dir.path, 'settings', '--json')).learning).toBe(true);
  } finally {
    await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
    await dir.cleanup();
  }
}, 90_000);

// 0.32: a newcomer with Claude Code signed in read "✗ Model login" and doctor exited 1.
test('doctor: one agent to do the work is enough, and lists each with its fix', () => {
  const login =
    'Start `mypi` and type /login (OpenAI → Sign in with ChatGPT, or another provider).';
  const noModel = { ok: false, label: 'Model login', fix: login };
  const claude = { label: 'Claude Code', version: '2.1.327', ready: true };
  const codex = { label: 'Codex', ready: false, why: 'Install Codex.' };
  expect(agentCheck(noModel, [claude, codex])).toEqual({
    state: 'ok',
    lines: [
      '✓ An agent to do the work',
      `    ○ Pi: ${login}`,
      '    ✓ Claude Code 2.1.327',
      '    ○ Codex: Install Codex.',
    ],
  });
  const signedOut = {
    ...claude,
    ready: false,
    why: 'Sign in to Claude Code: `claude auth login`.',
  };
  expect(agentCheck(noModel, [signedOut, codex])).toEqual({
    state: 'bad',
    lines: [
      '✗ An agent to do the work: none can run yet, so fix one below',
      `    ○ Pi: ${login}`,
      '    ○ Claude Code: Sign in to Claude Code: `claude auth login`.',
      '    ○ Codex: Install Codex.',
    ],
  });
  expect(
    agentCheck({ ok: true, label: 'Model: openai/gpt-6.1-sol', fix: '' }, [signedOut]).lines,
  ).toEqual([
    '✓ An agent to do the work',
    '    ✓ Pi with openai/gpt-6.1-sol',
    '    ○ Claude Code: Sign in to Claude Code: `claude auth login`.',
  ]);
});

// 0.32: a newcomer whose Claude Code did the run read "Learning: waiting for a model" as a fault.
test('status: learning without a model is optional, and says how only when sessions wait', () => {
  expect(learningWithoutModel(0)).toBe('Learning: off until Pi has a model (optional).');
  expect(learningWithoutModel(1)).toBe(
    'Learning: off until Pi has a model (optional). 1 session waits to be learned from: start `mypi` and type /login.',
  );
  expect(learningWithoutModel(3)).toContain(' 3 sessions wait to be learned from: ');
});

test('doctor passes with Claude Code signed in and Pi without a model', async () => {
  const dir = await tempDir('mypi-doctor-');
  const bin = fakeAgents(dir.path, {
    claude: { signedIn: true },
    codex: { signedIn: false },
  });
  const env = testEnv(dir.path, { PATH: `${bin}:${process.env.PATH ?? ''}` });
  const run = () =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(MYPI, ['doctor'], { env, cwd: dir.path, timeout: 60_000 }, (error, stdout) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, out: stdout }),
      ),
    );
  try {
    await mkdir(env.HOME, { recursive: true });
    const doctor = await run();
    expect(doctor.out).toContain('✓ An agent to do the work\n');
    expect(doctor.out).toContain('    ○ Pi: Start `mypi` and type /login');
    expect(doctor.out).toContain('    ✓ Claude Code 2.1.327\n');
    expect(doctor.out).toContain('    ○ Codex: Sign in to Codex: `codex login`.');
    expect(doctor.out).not.toContain('✗');
    expect(doctor.out).toContain('All set.');
    expect(doctor.code).toBe(0);
  } finally {
    await dir.cleanup();
  }
}, 60_000);
