// `mypi try` (0.32) with a real service: it measures goals, starts one, and says how that ended. What it shows
// while it measures, and how it names a model, is in research-cli.test.ts.
import { expect, test } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRepo } from '../helpers/tmp.js';
import { http } from '../helpers/web.js';
import { execFile } from 'node:child_process';
import { MYPI, mypi } from '../helpers/cli.js';
import { dir, env, provider } from '../helpers/research-cli.js';

test('0.32: mypi try measures the goals and starts the one picked, never over another spec', async () => {
  const toy = await gitRepo(join(dir.path, 'try-toy'), {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/one.js': 'export const one = 1;\n',
    // A sleep keeps the time steady on a busy machine.
    'test/one.test.js': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { one } from '../src/one.js';",
      "test('one', async () => {",
      '  await new Promise((done) => setTimeout(done, 1200));',
      '  assert.equal(one, 1);',
      '});',
      '',
    ].join('\n'),
  });
  // A spec of that name with other text is the person's own: the goal starts under another name.
  await mkdir(join(toy, '.mypi', 'research'), { recursive: true });
  await writeFile(join(toy, '.mypi', 'research', 'test-time.md'), '# Goal\nMy own.\n');
  const said = await mypi(env, toy, 'try', '--pick', '1', '--no-follow', '--agent', 'pi');
  expect(said).toContain('Pi will do the work.');
  expect(said).toContain('(this takes a few minutes)');
  expect(said).toMatch(/Found 1 goal in \d+ s\./);
  expect(said).toMatch(
    / {2}1\. Make the tests faster: [\d.]+ s, (noise ± [\d.]+ s over 3 runs|no noise), [\d.]+ s per measure/,
  );
  expect(said).toContain('Started "test-time-2": make the tests faster, with Pi.');
  // 0.32: what to do with the spec MyPi leaves in the repository.
  expect(said).toContain(
    "MyPi keeps this run's spec in `.mypi/research/test-time-2.md`. Commit `.mypi/` to run it again later, or add `.mypi/` to .gitignore.",
  );
  // 0.32: the link carries its one-time ticket, so it opens the run's page once, signed in.
  const link =
    /Its page: (http:\/\/127\.0\.0\.1:\d+)\/#\/research\/[\w-]+\?ticket=([\w-]+) \(this link signs this browser in once, within 15 minutes; later, run `mypi ui`\)\./.exec(
      said,
    );
  expect(link).toBeTruthy();
  const opened = await http(`${link![1]}/session`, { method: 'POST', body: { ticket: link![2] } });
  expect(opened.status).toBe(200);
  const again = await http(`${link![1]}/session`, { method: 'POST', body: { ticket: link![2] } });
  expect(again.status).toBe(401);
  expect(said).toContain('`mypi research status test-time-2 --follow`');
  expect(readFileSync(join(toy, '.mypi', 'research', 'test-time.md'), 'utf8')).toBe(
    '# Goal\nMy own.\n',
  );
  const spec = readFileSync(join(toy, '.mypi', 'research', 'test-time-2.md'), 'utf8');
  expect(spec).toContain('command: node .mypi/research/test-time-2/time.mjs -- npm test');
  expect(spec).toContain('.mypi/research/test-time-2/**');
  expect(existsSync(join(toy, '.mypi', 'research', 'test-time-2', 'time.mjs'))).toBe(true);
  const status = JSON.parse(
    await mypi(env, toy, 'research', 'status', 'test-time-2', '--json'),
  ) as { task: { name: string; autonomy: string; agentsTarget: number; model: string | null } };
  expect(status.task).toMatchObject({
    name: 'test-time-2',
    autonomy: 'auto',
    agentsTarget: 2,
    model: 'fixture/fixture',
  });
  await mypi(env, toy, 'research', 'stop', 'test-time-2', '--now');
  // Outside a repository it says what to do instead.
  await expect(mypi(env, dir.path, 'try')).rejects.toThrow('try the sample: `mypi try --sample`');
}, 90_000);

test('0.32: mypi try picks the agent, lists the goals and finds a free name', async () => {
  const { freeName, pickAgent, reportLines } = await import('../../apps/mypi/src/commands/try.js');
  const agents = [
    {
      agent: 'pi',
      label: 'Pi',
      ready: true,
      default: 'fixture/fixture',
      models: [{ id: 'other/one' }, { id: 'fixture/fixture' }],
    },
    { agent: 'claude-code', label: 'Claude Code', ready: true },
    { agent: 'codex', label: 'Codex', ready: false, why: 'Install Codex.' },
  ];
  // The first ready of Claude Code, Codex and Pi; the setting wins; the one asked for wins over both.
  expect(pickAgent(agents, null)).toEqual({
    ok: true,
    agent: 'claude-code',
    label: 'Claude Code',
    send: 'claude-code',
  });
  expect(pickAgent(agents, 'openai/gpt-6')).toEqual({
    ok: true,
    agent: 'pi',
    label: 'Pi',
    send: undefined,
  });
  expect(pickAgent(agents, null, 'pi')).toMatchObject({ ok: true, send: 'fixture/fixture' });
  // Pi's default only when it can be used here; else the first model that can.
  const unusable = [{ ...agents[0]!, default: 'gone/model' }];
  expect(pickAgent(unusable, null, 'pi')).toMatchObject({ ok: true, send: 'other/one' });
  expect(pickAgent(agents, null, 'codex')).toEqual({
    ok: false,
    lines: ['Codex is not ready: Install Codex.'],
  });
  expect(pickAgent(agents, 'codex/default')).toMatchObject({ ok: false });
  expect(() => pickAgent(agents, null, 'gpt')).toThrow('"gpt" is not an agent MyPi knows.');
  const none = agents.map((a) => ({ ...a, ready: false, why: `${a.label} cannot run.` }));
  expect(pickAgent(none, null)).toEqual({
    ok: false,
    lines: [
      'Pi: Pi cannot run.',
      'Claude Code: Claude Code cannot run.',
      'Codex: Codex cannot run.',
    ],
  });
  const goal = {
    name: 'test-time',
    kind: 'optimize' as const,
    title: 'Make the tests faster',
    why: 'Your tests take about 2 s; faster tests mean faster work.',
    text: 'command: node .mypi/research/test-time/time.mjs -- npm test\n',
    files: [{ path: '.mypi/research/test-time/time.mjs', content: 'x' }],
    value: 2,
    sd: 0.05,
    seconds: 2.1,
    runs: [2, 2.05, 1.95],
    unit: 's',
    direction: 'minimize' as const,
  };
  expect(
    reportLines({
      repo: '/r',
      goals: [goal],
      dropped: [{ title: 'Fix lint problems', reason: 'It printed no number.' }],
      problems: [],
      line: 'Found 1 goal in 9 s.',
      ms: 9000,
    }),
  ).toEqual([
    'Found 1 goal in 9 s.',
    // The noise names its runs (0.32): the run's page measures it over more.
    '  1. Make the tests faster: 2 s, noise ± 0.05 s over 3 runs, 2.1 s per measure',
    '     Your tests take about 2 s; faster tests mean faster work.',
    'Left out: Fix lint problems (It printed no number).',
  ]);
  // A free name: its own, unless another spec or helper file with that name differs.
  const repo = await gitRepo(join(dir.path, 'names'), { 'a.txt': 'a\n' });
  expect(freeName(repo, goal).name).toBe('test-time');
  await mkdir(join(repo, '.mypi', 'research', 'test-time'), { recursive: true });
  await writeFile(join(repo, '.mypi', 'research', 'test-time', 'time.mjs'), 'other');
  const renamed = freeName(repo, goal);
  expect(renamed).toEqual({
    name: 'test-time-2',
    text: 'command: node .mypi/research/test-time-2/time.mjs -- npm test\n',
    files: [{ path: '.mypi/research/test-time-2/time.mjs', content: 'x' }],
  });
});

test('0.32: mypi try ends a run whose agent cannot run with its error and fix, and exits 1', async () => {
  const toy = await gitRepo(join(dir.path, 'try-refused'), {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/one.js': 'export const one = 1;\n',
    'test/one.test.js': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { one } from '../src/one.js';",
      "test('one', async () => {",
      '  await new Promise((done) => setTimeout(done, 1200));',
      '  assert.equal(one, 1);',
      '});',
      '',
    ].join('\n'),
  });
  provider.refuses = true;
  try {
    const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>((resolve) =>
      execFile(
        MYPI,
        ['try', '--pick', '1', '--agent', 'pi'],
        { env, cwd: toy, timeout: 150_000 },
        (error, out) =>
          resolve({ code: error ? ((error.code as number) ?? null) : 0, stdout: out }),
      ),
    );
    const lines = stdout.trim().split('\n');
    // The run failed at once, and the last line says why and what to do.
    expect(code, stdout).toBe(1);
    expect(stdout).toMatch(/stopped: Pi could not run\n/);
    expect(lines.at(-1)).toMatch(
      /^Pi could not run: .*Incorrect API key provided.*\. Run `[\w-]+`, type \/login and sign in again, then run it again\.$/,
    );
    expect(stdout).not.toContain('Done:');
    expect(stdout).not.toContain('no improvement');
    // One or two attempts, not the whole budget.
    expect(stdout.match(/attempt \d+: broke/g)?.length ?? 0).toBeLessThanOrEqual(2);
    const status = JSON.parse(
      await mypi(env, toy, 'research', 'status', 'test-time', '--json'),
    ) as { task: { state: string; error: string } };
    expect(status.task.state).toBe('failed');
    expect(status.task.error).toBe(lines.at(-1));
  } finally {
    provider.refuses = false;
  }
}, 180_000);
