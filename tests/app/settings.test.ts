import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { findSetting, parseSettingArg, SETTINGS, validatePatch } from '@mypi/shared';
import { MYPI, mypi, testEnv } from '../helpers/cli.js';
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
