// The same code is checked once (scripts/checks.mjs): what a note of a pass stands for, and that the push hook
// takes it only for that very code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  changedSince,
  codeIn,
  isWords,
  passed,
  passedButForWords,
  runSteps,
  writePass,
} from '../../scripts/checks.mjs';

const HOUR = 3_600_000;
/** A made-up repository with a `pnpm` that notes each call, and notes of its own. */
function world(run) {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-checks-'));
  const repo = join(dir, 'repo');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of Object.keys(env))
    if (key.startsWith('GIT_') && !key.startsWith('GIT_CONFIG')) delete env[key];
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  const notes = process.env.MYPI_CHECK_NOTES;
  process.env.MYPI_CHECK_NOTES = env.MYPI_CHECK_NOTES = join(dir, 'notes');
  try {
    mkdirSync(join(repo, 'docs'), { recursive: true });
    mkdirSync(join(dir, 'bin'));
    writeFileSync(
      join(dir, 'bin', 'pnpm'),
      `#!/bin/sh\necho "$@" >> '${dir}/calls'\nexit \${FAKE_EXIT:-0}\n`,
    );
    chmodSync(join(dir, 'bin', 'pnpm'), 0o755);
    const commit = (files) => {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
      git('add', '-A');
      git('commit', '-qm', 'A change');
      return codeIn(repo);
    };
    git('init', '-q');
    git('checkout', '-q', '-b', 'topic');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    const first = commit({
      'package.json': '{"name":"toy"}\n',
      'code.js': '1;\n',
      'docs/guide.md': '# Guide\n',
    });
    const push = (extra = {}) => {
      const { commit: head } = codeIn(repo);
      const zero = '0'.repeat(40);
      return spawnSync(process.execPath, [resolve('scripts/git-hook.mjs'), 'push'], {
        cwd: repo,
        env: { ...env, PATH: `${join(dir, 'bin')}:${env.PATH}`, ...extra },
        input: `refs/heads/topic ${head} refs/heads/topic ${zero}\n`,
        encoding: 'utf8',
      });
    };
    const checks = () => {
      try {
        return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length;
      } catch {
        return 0;
      }
    };
    run({ repo, first, commit, push, checks });
  } finally {
    if (notes === undefined) delete process.env.MYPI_CHECK_NOTES;
    else process.env.MYPI_CHECK_NOTES = notes;
    rmSync(dir, { recursive: true, force: true });
  }
}
const note = (code, more = {}) => ({ ...code, with: {}, at: Date.now(), ...more });

test('a push takes the note of a pass for this very code, and checks everything else', () =>
  world(({ first, commit, push, checks }) => {
    assert.equal(push().status, 0);
    assert.equal(checks(), 1, 'without a note the full check runs');
    writePass('toy', note(first));
    const taken = push();
    assert.equal(taken.status, 0, taken.stderr);
    assert.match(taken.stdout, /This exact code passed the full check at \d\d:\d\d\./);
    assert.equal(checks(), 1, 'the same code is not checked again');
    commit({ 'code.js': '2;\n' });
    push();
    assert.equal(checks(), 2, 'one changed byte is other code');
  }));
test('a check that fails stops the push, and leaves no note', () =>
  world(({ first, push, checks }) => {
    const refused = push({ FAKE_EXIT: '1' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Local checks failed; push blocked\./);
    assert.equal(passed('toy', first.tree), null);
    push({ FAKE_EXIT: '1' });
    assert.equal(checks(), 2);
  }));
test('changes that are not committed are never pushed on a note', () =>
  world(({ repo, first, push }) => {
    writePass('toy', note(first));
    writeFileSync(join(repo, 'code.js'), '3;\n');
    const refused = push();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Commit or stash changes/);
  }));
test('a note counts for a day, for this Node, and beside the same companions', () =>
  world(({ first }) => {
    const now = Date.now();
    writePass('toy', note(first, { at: now, with: { app: 'aaa' } }));
    assert.ok(passed('toy', first.tree, { app: 'aaa' }, now + 23 * HOUR));
    assert.equal(passed('toy', first.tree, { app: 'aaa' }, now + 25 * HOUR), null, 'after a day');
    assert.equal(passed('toy', first.tree, { app: 'aaa' }, now - HOUR), null, 'from the future');
    assert.equal(passed('toy', first.tree, { app: 'bbb' }, now), null, 'beside another app');
    assert.equal(passed('other', first.tree, { app: 'aaa' }, now), null, 'of another repository');
    const file = join(process.env.MYPI_CHECK_NOTES, 'toy', `${first.tree}.json`);
    writeFileSync(file, readFileSync(file, 'utf8').replace(process.version, 'v1.0.0'));
    assert.equal(passed('toy', first.tree, { app: 'aaa' }, now), null, 'made with another Node');
  }));
test('only words changed: the last full pass still stands for the code', () =>
  world(({ repo, first, commit }) => {
    const now = Date.now();
    writePass('toy', note(first, { at: now }));
    assert.equal(
      passedButForWords(repo, 'toy', {}, now),
      null,
      'nothing changed: that is the pass itself',
    );
    const words = commit({ 'docs/guide.md': '# A better guide\n', 'README.md': 'Words\n' });
    assert.equal(passedButForWords(repo, 'toy', {}, now)?.tree, first.tree);
    // A short check stands on the full one, and is as old as that.
    writePass('toy', note(words, { at: now, full: now - 25 * HOUR }));
    assert.equal(passed('toy', words.tree, {}, now), null);
    commit({ 'code.js': '4;\n' });
    assert.equal(passedButForWords(repo, 'toy', {}, now), null, 'code changed too');
  }));
test('words are guides and notes; code, settings and test data are not', () => {
  for (const path of [
    'docs/user/team.md',
    'README.md',
    'docs/art/loop.svg',
    'packages/memory/NOTES.md',
  ])
    assert.ok(isWords(path), path);
  for (const path of [
    'package.json',
    'scripts/check.mjs',
    'tests/fixtures/a.md',
    'vendor/mypi-client/docs/user/team.md',
    'evals/x/spec.md',
    '.github/workflows/ci.yaml',
  ])
    assert.ok(!isWords(path), path);
});
test('new files count as changes', () =>
  world(({ repo, first }) => {
    writeFileSync(join(repo, 'new.js'), '');
    assert.deepEqual(changedSince(repo, first.commit), ['new.js']);
  }));
test('steps run beside each other, each after what it needs; what stands on a failed one does not run', async () => {
  const said = [];
  const js = (code) => [process.execPath, '-e', code];
  const steps = (ok) => [
    { name: 'build', run: js(ok ? '' : 'console.log("the reason"); process.exit(3)') },
    { name: 'tests', run: js(''), after: ['build'] },
    { name: 'types', run: js('') },
  ];
  const good = await runSteps(process.cwd(), steps(true), (line) => said.push(line));
  assert.deepEqual([Object.keys(good.took).sort(), good.failed], [['build', 'tests', 'types'], []]);
  const bad = await runSteps(process.cwd(), steps(false), (line) => said.push(line));
  assert.deepEqual([bad.failed, bad.skipped], [['build'], ['tests']]);
  assert.ok(said.includes('the reason'));
  const none = await runSteps(
    process.cwd(),
    [{ name: 'gone', run: ['/no/such/program'] }],
    () => {},
  );
  assert.deepEqual(none.failed, ['gone']);
});
