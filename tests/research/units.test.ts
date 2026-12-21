import { describe, expect, test } from 'vitest';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  confine,
  decide,
  experimentPrompt,
  globMatcher,
  parseMetric,
  parseSpec,
  SPEC_TEMPLATE,
  SPEC_TEMPLATES,
} from '@mypi/research';
import { tempDir } from '../helpers/tmp.js';

const SPEC = `# Goal
Make it faster.

# Metric
command: node metric.js
parse: json:score
direction: minimize
repeat: 2
min improvement: 1%

# Scope
editable: src/**, params.json
read-only: metric.js
path: .tooling/bin, /opt/tool/bin
network: off

# Budget
experiments: 5   hours: 1   experiment timeout: 90s   metric timeout: 2m   plateau: 3

# Ideas
Try caching.
`;

describe('spec', () => {
  test('parses every section', () => {
    const spec = parseSpec(SPEC, '/repo/.mypi/research/speed.md');
    expect(spec.name).toBe('speed');
    expect(spec.goal).toBe('Make it faster.');
    expect(spec.metric).toMatchObject({
      command: 'node metric.js',
      parse: { kind: 'json', path: 'score' },
      direction: 'minimize',
      repeat: 2,
      minImprovement: { value: 1, percent: true },
    });
    expect(spec.scope).toMatchObject({
      editable: ['src/**', 'params.json'],
      readOnly: ['metric.js', '.mypi/**'],
      path: ['.tooling/bin', '/opt/tool/bin'],
      network: false,
    });
    expect(spec.budget).toMatchObject({
      experiments: 5,
      hours: 1,
      experimentTimeoutMs: 90_000,
      metricTimeoutMs: 120_000,
      plateau: 3,
      costUsd: null,
    });
    expect(spec.ideas).toBe('Try caching.');
    expect(() => parseSpec(SPEC_TEMPLATE)).not.toThrow();
    // Each kind's template (the new-run form's start) parses as that kind.
    for (const [kind, text] of Object.entries(SPEC_TEMPLATES))
      expect(parseSpec(text).kind, kind).toBe(kind);
  });
  test('agents learn the check command, the sandbox and the PATH folders', () => {
    const spec = parseSpec(
      SPEC.replace('# Budget', '# Check\ncommand: node test.js\n\n# Budget'),
      '/repo/.mypi/research/speed.md',
    );
    const task = (isolation: string) =>
      ({ baseline: 10, best: 10, isolation }) as Parameters<typeof experimentPrompt>[0];
    const sandboxed = experimentPrompt(task('bwrap'), spec, 1, []);
    expect(sandboxed).toContain('A kept change must also pass `node test.js`');
    expect(sandboxed).toContain('hides the home folder');
    expect(sandboxed).toContain('First on PATH: .tooling/bin, /opt/tool/bin.');
    expect(experimentPrompt(task('worktree'), spec, 1, [])).not.toContain('sandbox');
  });
  test('notes from memory come with one sentence on how to name them; no notes, no section', () => {
    const spec = parseSpec(SPEC, '/repo/.mypi/research/speed.md');
    const task = { baseline: 10, best: 10, isolation: 'worktree' } as Parameters<
      typeof experimentPrompt
    >[0];
    const lessons = '- [m:12] convention · 3d ago — Reset the database for each test file.';
    const prompt = experimentPrompt(task, spec, 1, [], { lessons });
    expect(prompt).toContain(
      [
        '# Notes from memory',
        'If a note shaped your change, name it in your summary by its [m:ID].',
        lessons,
        '',
        '# Ideas from the owner',
      ].join('\n'),
    );
    // A lane that was shown no note reads what it read before 0.33: nothing about memory.
    const plain = experimentPrompt(task, spec, 1, []);
    expect(plain).toBe(experimentPrompt(task, spec, 1, [], { lessons: '' }));
    expect(plain).not.toContain('memory');
    expect(plain).not.toContain('[m:');
    expect(prompt.replace(/# Notes from memory\n[^]*?\n\n/, '')).toBe(plain);
  });
  test('a target finishes the run when reached', () => {
    expect(
      parseSpec(SPEC.replace('min improvement: 1%', 'min improvement: 1%\ntarget: 3')).metric
        .target,
    ).toBe(3);
    expect(parseSpec(SPEC).metric.target).toBeUndefined();
    expect(() =>
      parseSpec(SPEC.replace('min improvement: 1%', 'min improvement: 1%\ntarget: all')),
    ).toThrow(/target must be a number/);
  });
  test('errors point at the line and say what is allowed', () => {
    expect(() => parseSpec(SPEC.replace('direction: minimize', 'direction: sideways'))).toThrow(
      /direction: minimize/,
    );
    expect(() => parseSpec(SPEC.replace('parse: json:score', 'speed: 9'))).toThrow(
      /line 6: unknown key "speed" in metric \(allowed:/,
    );
    expect(() => parseSpec(SPEC.replace('# Ideas', '# Notes'))).toThrow(
      /unknown section "# Notes"/,
    );
    expect(() =>
      parseSpec(SPEC.replace('editable: src/**, params.json', 'editable: ../x')),
    ).toThrow(/inside the repo/);
    expect(() => parseSpec('# Goal\nx\n# Metric\ncommand: x\ndirection: max\n')).toThrow(/Scope/);
  });
  test('globs', () => {
    const match = globMatcher(['src/**', '*.json', 'docs/']);
    expect(match('src/a/b.ts')).toBe(true);
    expect(match('src/x.ts')).toBe(true);
    expect(match('params.json')).toBe(true);
    expect(match('nested/params.json')).toBe(false);
    expect(match('docs/readme.md')).toBe(true);
    expect(match('metric.js')).toBe(false);
  });
});

describe('metric', () => {
  test('parses json paths, regexes and the last number', () => {
    expect(
      parseMetric('log line\n{"score": 3.5, "x": {"y": 2}}\n', { kind: 'json', path: 'score' }),
    ).toBe(3.5);
    expect(parseMetric('{"x": {"y": 2}}', { kind: 'json', path: 'x.y' })).toBe(2);
    expect(
      parseMetric('val_loss=1.25 then val_loss=1.10', {
        kind: 'regex',
        pattern: 'val_loss=([0-9.]+)',
      }),
    ).toBe(1.1);
    expect(parseMetric('epoch 3 accuracy 0.91', { kind: 'last-number' })).toBe(0.91);
    expect(parseMetric('no numbers', { kind: 'last-number' })).toBeNull();
  });
  test('decide keeps clear improvements only', () => {
    const spec = parseSpec(SPEC);
    expect(decide(spec, [100, 100], [90, 91]).keep).toBe(true);
    expect(decide(spec, [100, 100], [99.5, 99.5]).keep).toBe(false);
    expect(decide(spec, [100, 90], [89, 95]).keep).toBe(false);
    const max = { ...spec, metric: { ...spec.metric, direction: 'maximize' as const, repeat: 1 } };
    expect(decide(max, [0.8], [0.85])).toEqual({ keep: true, delta: expect.closeTo(0.05, 5) });
  });
});

test('confine keeps paths inside the worktree, including through symlinks', async () => {
  const dir = await tempDir();
  try {
    const root = join(dir.path, 'wt');
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'a.ts'), 'x');
    await symlink(dir.path, join(root, 'escape'));
    expect(confine(root, 'src/a.ts')).toBe(join(root, 'src', 'a.ts'));
    expect(confine(root, join(root, 'src/new/file.ts'))).toBe(join(root, 'src/new/file.ts'));
    expect(() => confine(root, '../outside.txt')).toThrow(/outside/);
    expect(() => confine(root, '/etc/passwd')).toThrow(/outside/);
    expect(() => confine(root, 'escape/secret')).toThrow(/outside/);
  } finally {
    await dir.cleanup();
  }
});

test('budget pairs parse with single or multiple spaces', () => {
  const spec = parseSpec(
    SPEC.replace(/experiments: 5 {3}hours: 1 {3}/, 'experiments: 7 hours: 2 '),
  );
  expect(spec.budget).toMatchObject({ experiments: 7, hours: 2, experimentTimeoutMs: 90_000 });
});

test('one setup prompt for the CLI, Pi and the browser, with the spec format and the right ending', async () => {
  const { setupPrompt } = await import('@mypi/research');
  const pi = setupPrompt('pi', 'make it faster');
  expect(pi).toContain('# Metric');
  expect(pi).toContain('.mypi/research/NAME/');
  expect(pi).toContain('research_run');
  expect(pi).toContain("The owner's goal: make it faster");
  const chat = setupPrompt('chat');
  expect(chat).toContain('propose_spec');
  expect(chat).not.toContain('research_run');
  expect(chat).not.toContain('{{');
  // It says "sandbox" only where there is one (0.19: macOS and Linux without bubblewrap).
  const linux = setupPrompt('pi', undefined, { sandbox: true, platform: 'linux' });
  expect(linux).toContain('Commands run in a sandbox that hides the home folder. Your copy');
  const mac = setupPrompt('pi', undefined, { sandbox: false, platform: 'darwin' });
  expect(mac).not.toContain('sandbox');
  expect(mac).toContain('/bin/bash is version 3.2 on macOS. Your copy');
  expect(setupPrompt('pi', undefined, { sandbox: false, platform: 'linux' })).toContain(
    'tell the owner\n   the value. Your copy',
  );
});
