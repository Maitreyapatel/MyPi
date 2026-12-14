import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildCommand,
  checkCopy,
  classifyFailure,
  Measurements,
  parseSpec,
  restartRun,
  runCoordinator,
  staticChecks,
  type Spec,
} from '@mypi/research';
import { fakeAgent, setup, spec as specText } from '../helpers/research.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.21: runs that start. Each test reproduces a way a real run died before its first experiment.
const commit = (repo: string, message: string) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', message], {
    cwd: repo,
  });
const head = (repo: string) =>
  execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
/** The toy run's spec with extra sections (setup, check). */
function withSpec(ctx: Awaited<ReturnType<typeof setup>>, extra: string): Spec {
  const text = `${specText('experiments: 1   agents: 1')}\n${extra}\n`;
  const parsed = parseSpec(text, join(ctx.repo, '.mypi/research/speed.md'));
  ctx.store.update(ctx.task.id, { spec: parsed });
  return parsed;
}
const halve = () =>
  fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map());
// A setup script like the one a setup agent wrote: it expects a fresh clone without remotes.
const REFUSE_REMOTES = `import { execFileSync } from 'node:child_process';
if (execFileSync('git', ['remote']).toString().trim()) {
  console.error('Safety check failed: remove all git remotes from the independent copy.');
  process.exit(1);
}
`;

test('a setup that refuses the copy fails before any agent, says why, and restarts after the fix', async () => {
  const ctx = await setup('experiments: 1   agents: 1');
  try {
    execFileSync('git', ['remote', 'add', 'origin', 'git@example.invalid:acme/toy.git'], {
      cwd: ctx.repo,
    });
    mkdirSync(join(ctx.repo, '.mypi/research/speed'), { recursive: true });
    writeFileSync(join(ctx.repo, '.mypi/research/speed/isolation.mjs'), REFUSE_REMOTES);
    withSpec(ctx, '# Setup\ncommand: node .mypi/research/speed/isolation.mjs');
    const agentRuns: number[] = [];
    const failed = await runCoordinator(ctx.task.id, {
      ...ctx.deps,
      agent: async (o) => (agentRuns.push(1), halve()(o)),
    });
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain("Setup failed in the run's copy");
    expect(failed.error).toContain('share its remotes');
    expect(failed.error).toContain('See setup-l1.log');
    expect(agentRuns).toHaveLength(0);
    const report = readFileSync(join(ctx.deps.artifacts, ctx.task.id, 'report.md'), 'utf8');
    expect(report).toContain('remove all git remotes');
    expect(report).toContain('starts again from your current commit and spec');
    // The copy stayed behind (it was never recorded as a lane).
    expect(existsSync(join(ctx.deps.worktrees, ctx.task.id, 'l1'))).toBe(true);

    // The fix: drop the script from the spec and commit something; resume starts over.
    writeFileSync(join(ctx.repo, 'b.json'), '{"y": 99}\n');
    commit(ctx.repo, 'fix');
    const fixed = withSpec(ctx, '');
    await restartRun(
      ctx.store,
      ctx.db,
      ctx.store.get(ctx.task.id)!,
      fixed,
      'h2',
      ctx.deps.worktrees,
    );
    ctx.store.update(ctx.task.id, { state: 'running', error: null, ended: null });
    const final = await runCoordinator(ctx.task.id, { ...ctx.deps, agent: halve() });
    expect(final.state).toBe('done');
    expect(final.baseCommit).toBe(head(ctx.repo));
    expect(final.spec!.setup).toBeNull();
    expect(final.kept).toBe(1);
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);

test('a metric that prints a number, then nothing, fails as "printed no number" and keeps the output', async () => {
  const ctx = await setup('experiments: 1   agents: 1');
  try {
    // Like a metric service that answers once, then is busy and prints only a message.
    writeFileSync(
      join(ctx.repo, 'metric.js'),
      `const fs = require('fs'); const f = ${JSON.stringify(join(ctx.dir.path, 'n'))};
let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
if (n >= 1) { console.log('socket busy'); process.exit(0); }
console.log(JSON.stringify({ score: 200 }));`,
    );
    commit(ctx.repo, 'm');
    const failed = await runCoordinator(ctx.task.id, ctx.deps);
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain('repeat of the unchanged code (run 2)');
    expect(failed.error).toContain('printed no number');
    expect(failed.error).toContain('exit with code 75');
    expect(new Measurements(ctx.db).list(ctx.task.id).map((r) => r.value)).toEqual([
      200,
      null,
      null,
    ]);
    const dir = join(ctx.deps.artifacts, ctx.task.id);
    expect(readFileSync(join(dir, 'baseline-repeat.log'), 'utf8')).toContain('socket busy');
    await expect.poll(() => readdirSync(join(dir, 'runs')).length).toBe(2);
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);

test('files the commands need that are not committed or are ignored are named before a metric runs', async () => {
  const ctx = await setup('experiments: 1   agents: 1');
  try {
    writeFileSync(join(ctx.repo, '.gitignore'), 'gen/\n');
    execFileSync('git', ['add', '.gitignore'], { cwd: ctx.repo });
    commit(ctx.repo, 'ignore');
    writeFileSync(join(ctx.repo, 'verify.js'), 'console.log(JSON.stringify({ score: 1 }))\n');
    mkdirSync(join(ctx.repo, 'gen'));
    writeFileSync(join(ctx.repo, 'gen/score.js'), 'console.log(1)\n');
    const text = specText('experiments: 1   agents: 1').replace(
      'command: node metric.js',
      'command: node verify.js && node gen/score.js && node metric.js',
    );
    const spec = parseSpec(text, join(ctx.repo, '.mypi/research/speed.md'));
    const items = await staticChecks(ctx.repo, spec);
    expect(items.map((i) => i.text)).toEqual([
      expect.stringContaining('`verify.js` is not committed'),
      expect.stringContaining('`gen/score.js` is ignored by git'),
    ]);
    expect(items.every((i) => i.source === 'preflight' && i.severity === 'medium')).toBe(true);
    // With a setup step too, a file that is merely not committed is still named (ignored ones may be built).
    const withSetup = { ...spec, setup: 'npm ci' };
    expect((await staticChecks(ctx.repo, withSetup)).map((i) => i.severity)).toEqual([
      'medium',
      'low',
    ]);
    // The run itself fails on its first metric run, and says which file and what to do.
    ctx.store.update(ctx.task.id, { spec });
    const failed = await runCoordinator(ctx.task.id, ctx.deps);
    expect(failed.error).toContain("`verify.js` is missing in the run's copy");
    expect(failed.error).toContain('.mypi/research/speed/');
    expect(failed.review.map((r) => r.source)).toContain('preflight');
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);

test('the real "Cannot find module" output reads as a file missing from the copy', () => {
  const spec = parseSpec(specText('experiments: 1'), '/r/.mypi/research/speed.md');
  const output = `node:internal/modules/cjs/loader:1568
  throw err;
  ^

Error: Cannot find module '/home/someone/.local/share/mypi/contexts/abc/v5/worktrees/0cf66cd4-0000/l1/verify-score.js'
    at Module._resolveFilename (node:internal/modules/cjs/loader:1564:15) {
  code: 'MODULE_NOT_FOUND',
  requireStack: []
}`;
  const p = classifyFailure('metric', { output, error: 'metric command exited 1' }, spec);
  expect(p.cause).toBe('missing-file');
  expect(p.message).toBe("`verify-score.js` is missing in the run's copy of the repository.");
  expect(p.fix).toContain('Commit it');
  expect(
    classifyFailure(
      'metric',
      { output: 'bash: line 1: pytest: command not found', code: 127 },
      spec,
    ),
  ).toMatchObject({ cause: 'missing-tool', message: expect.stringContaining('`pytest`') });
  expect(
    classifyFailure(
      'metric',
      { output: 'getaddrinfo ENOTFOUND api.example.com', error: 'metric command exited 1' },
      { ...spec, scope: { ...spec.scope, network: false } },
    ).cause,
  ).toBe('network-off');
  expect(classifyFailure('metric', { output: '', timedOut: true }, spec).cause).toBe('timeout');
  // A script fine in your shell but a syntax error in the sandbox: an older interpreter there.
  const old = classifyFailure(
    'metric',
    { output: "import { x } from 'y';\n       ^\nSyntaxError: Unexpected token {", code: 1 },
    spec,
  );
  expect(old).toMatchObject({ cause: 'old-tool', message: expect.stringContaining('`node`') });
});

// The tbench run of 2026-11-20: its check needed a workspace package's build output, which git
// ignores. "Commit it" was the wrong advice; building it in setup is the fix.
test("a missing build output asks for a setup step that builds it, with the repository's own command", async () => {
  const dir = await tempDir();
  try {
    const repo = await gitRepo(join(dir.path, 'repo'), {
      'package.json': JSON.stringify({ scripts: { build: 'tsc -b' } }),
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
      '.gitignore': 'dist/\n',
    });
    const spec = parseSpec(specText('experiments: 1'), join(repo, '.mypi/research/speed.md'));
    const output = `Error: Failed to load extension "/home/someone/.local/share/mypi/contexts/abc/v5/worktrees/971a6dbb-0000/l1/packages/extension/src/index.ts": Failed to load extension: Cannot find module '/home/someone/.local/share/mypi/contexts/abc/v5/worktrees/971a6dbb-0000/l1/packages/extension/node_modules/@mypi/shared/dist/index.js'`;
    const p = classifyFailure('check', { output, code: 1 }, spec, repo);
    expect(p.cause).toBe('missing-file');
    expect(p.message).toBe(
      "`packages/extension/node_modules/@mypi/shared/dist/index.js` is missing in the run's copy of the repository.",
    );
    expect(p.fix).toContain('build output');
    expect(p.fix).toContain('`command: pnpm build` under # Setup');
    expect(p.fix).not.toContain('Commit it');
    // With a setup step that did not build it: add the build to it.
    expect(
      classifyFailure('check', { output, code: 1 }, { ...spec, setup: 'true' }, repo).fix,
    ).toContain('`&& pnpm build`');
    // The setup chat's check copy is not a lane: the path still reads from the repository's root.
    const inCopy = `Error: Cannot find module '${repo}/packages/a/dist/index.js'`;
    expect(classifyFailure('check', { output: inCopy, code: 1 }, spec, repo).message).toBe(
      "`packages/a/dist/index.js` is missing in the run's copy of the repository.",
    );
    // Without the repository, or without a build script: still a setup step, in general words.
    expect(classifyFailure('check', { output, code: 1 }, spec).fix).toContain(
      'a setup command under # Setup that builds it',
    );
    // A missing source file is not a build output: committing it is still the advice.
    const source = `Error: Cannot find module '/x/worktrees/abc/l1/src/verify.js'`;
    expect(classifyFailure('check', { output: source, code: 1 }, spec, repo).fix).toContain(
      'Commit it',
    );
    // Other build tools, read from the repository's own files.
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'x' } }));
    expect(buildCommand(repo)).toBeNull();
    writeFileSync(join(repo, 'Makefile'), 'all:\n\ttrue\nbuild:\n\ttrue\n');
    expect(buildCommand(repo)).toBe('make build');
    writeFileSync(join(repo, 'Cargo.toml'), '[package]\nname = "x"\n');
    expect(buildCommand(repo, 'target/debug/x')).toBe('cargo build');
    expect(buildCommand(repo, 'target/release/x')).toBe('cargo build --release');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    rmSync(join(repo, 'pnpm-lock.yaml'));
    expect(buildCommand(repo)).toBe('npm run build');
    writeFileSync(join(repo, 'yarn.lock'), '');
    expect(buildCommand(repo)).toBe('yarn build');

    // Before anything runs: an ignored build output a command names gets the same advice.
    execFileSync('git', ['add', '-A'], { cwd: repo });
    commit(repo, 'init');
    mkdirSync(join(repo, 'dist'));
    writeFileSync(join(repo, 'dist/cli.js'), 'console.log(1)\n');
    const named = parseSpec(
      specText('experiments: 1').replace('command: node metric.js', 'command: node dist/cli.js'),
      join(repo, '.mypi/research/speed.md'),
    );
    const items = (await staticChecks(repo, named)).filter((i) => i.text.includes('dist/'));
    expect(items.map((i) => i.text)).toEqual([
      "`dist/cli.js` is ignored by git, so the run's copies won't have it. It looks like a build output. Add `command: yarn build` under # Setup to build it in each copy.",
    ]);
  } finally {
    await dir.cleanup();
  }
});

test('a check that fails on the unchanged code stops the run before the baseline', async () => {
  const ctx = await setup('experiments: 1   agents: 1');
  try {
    withSpec(ctx, '# Check\ncommand: node -e "console.error(\'2 tests failed\'); process.exit(1)"');
    const failed = await runCoordinator(ctx.task.id, ctx.deps);
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain('The check fails on the unchanged code');
    expect(new Measurements(ctx.db).list(ctx.task.id)).toHaveLength(0);
    expect(readFileSync(join(ctx.deps.artifacts, ctx.task.id, 'report.md'), 'utf8')).toContain(
      '2 tests failed',
    );
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);

test('checking a copy runs setup, the metric and the check the way a run does', async () => {
  const ctx = await setup('experiments: 1   agents: 1');
  try {
    const sandbox = (copy: string) => ({
      isolation: 'worktree' as const,
      worktree: copy,
      readOnly: [],
      data: [],
      path: [],
      network: false,
      cache: join(ctx.dir.path, 'cache'),
      protect: [],
    });
    const good = withSpec(ctx, '# Check\ncommand: node -e "process.exit(0)"');
    const ok = await checkCopy({
      repo: ctx.repo,
      spec: good,
      path: join(ctx.dir.path, 'check'),
      sandbox,
      logDir: ctx.dir.path,
    });
    expect(ok).toMatchObject({ ok: true, value: 200 });
    expect(ok.line).toBe('Checked in a copy: metric 200 (0 s), check passed.');
    expect(existsSync(join(ctx.dir.path, 'check'))).toBe(false);
    execFileSync('git', ['remote', 'add', 'origin', 'git@example.invalid:acme/toy.git'], {
      cwd: ctx.repo,
    });
    mkdirSync(join(ctx.repo, '.mypi/research/speed'), { recursive: true });
    writeFileSync(join(ctx.repo, '.mypi/research/speed/isolation.mjs'), REFUSE_REMOTES);
    const bad = withSpec(ctx, '# Setup\ncommand: node .mypi/research/speed/isolation.mjs');
    const refused = await checkCopy({
      repo: ctx.repo,
      spec: bad,
      path: join(ctx.dir.path, 'check'),
      sandbox,
      logDir: ctx.dir.path,
    });
    expect(refused.ok).toBe(false);
    expect(refused.problems[0]).toMatchObject({ step: 'setup', cause: 'setup-refused' });
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);

test('an editable pattern that matches nothing stops the run; Markdown escapes read as plain', async () => {
  // A formatter (Prettier) writes `src/**` as `src/\*\*` in a .md spec: it means the same.
  const escaped = specText('experiments: 1').replace(
    'editable: a.json, b.json',
    'editable: \\*.json',
  );
  expect(parseSpec(escaped, '/r/.mypi/research/speed.md').scope.editable).toEqual(['*.json']);
  const ctx = await setup('experiments: 1   agents: 1');
  try {
    const typo = specText('experiments: 1   agents: 1').replace(
      'editable: a.json, b.json',
      'editable: src/a.json',
    );
    ctx.store.update(ctx.task.id, {
      spec: parseSpec(typo, join(ctx.repo, '.mypi/research/speed.md')),
    });
    const agentRuns: number[] = [];
    const failed = await runCoordinator(ctx.task.id, {
      ...ctx.deps,
      agent: async (o) => (agentRuns.push(1), halve()(o)),
    });
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain('No committed file matches `editable: src/a.json`');
    expect(agentRuns).toHaveLength(0);
    expect(new Measurements(ctx.db).list(ctx.task.id)).toHaveLength(0);
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);
