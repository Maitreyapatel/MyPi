import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  inspectFile,
  checkStaged,
  checkHistory,
  checkMainUpdate,
} from '../../scripts/git-guard.mjs';

function repository(run) {
  const cwd = mkdtempSync(join(tmpdir(), 'mypi-git-guard-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.hooksPath', '/dev/null');
    writeFileSync(join(cwd, 'README.md'), 'Fixture\n');
    git('add', '.');
    git('commit', '-m', 'Initial');
    run(cwd, git);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
test('blocks operator data and private keys without printing credential values', () => {
  assert.ok(inspectFile('.local/test/accounts.json', '{}').length);
  assert.ok(inspectFile('.env', 'EXAMPLE=value').length);
  assert.equal(inspectFile('.env.example', 'EXAMPLE=value').length, 0);
  const key = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  const problems = inspectFile('notes.txt', key);
  assert.ok(problems.length);
  assert.ok(!problems.join('\n').includes(key));
  assert.ok(inspectFile('notes.txt', 'ghp_' + 'a'.repeat(36)).length);
  assert.equal(
    inspectFile('fixture.txt', 'postgresql://postgres:isolated-ci-fixture@localhost/mypi_test')
      .length,
    0,
  );
  assert.ok(
    inspectFile('leak.txt', 'postgresql://user:' + 'unreviewed-secret' + '@localhost/mypi').length,
  );
});
test('checks staged content even when the working file has been cleaned', () =>
  repository((cwd, git) => {
    writeFileSync(join(cwd, 'note.txt'), 'ghp_' + 'a'.repeat(36));
    git('add', 'note.txt');
    writeFileSync(join(cwd, 'note.txt'), 'safe working copy\n');
    assert.ok(checkStaged(cwd).some((message) => message.includes('GitHub token')));
  }));
test('scans files above the default subprocess buffer without weakening size or secret checks', () =>
  repository((cwd, git) => {
    const base = git('rev-parse', 'HEAD');
    const path = join(cwd, 'large.json');
    const content = JSON.stringify({ text: 'a'.repeat(1280 * 1024) }) + '\n';
    writeFileSync(path, content);
    git('add', 'large.json');
    assert.deepEqual(checkStaged(cwd), []);
    writeFileSync(path, content + 'ghp_' + 'a'.repeat(36) + '\n');
    git('add', 'large.json');
    assert.ok(checkStaged(cwd).some((message) => message.includes('GitHub token')));
    git('commit', '-m', 'Large synthetic credential fixture');
    assert.ok(checkHistory([`${base}..HEAD`], cwd).some((m) => m.includes('GitHub token')));
    writeFileSync(path, 'a'.repeat(3 * 1024 * 1024) + '\n');
    git('add', 'large.json');
    assert.ok(checkStaged(cwd).some((message) => message.includes('under 2 MiB')));
    const marker = 'fixture-content-must-not-appear-in-errors';
    writeFileSync(path, marker + 'a'.repeat(5 * 1024 * 1024) + '\n');
    git('add', 'large.json');
    assert.throws(checkStaged.bind(null, cwd), (error) => {
      assert.match(error.message, /Git inspection failed/);
      assert.ok(!error.message.includes(marker));
      assert.equal(error.cause, undefined);
      return true;
    });
  }));
test('detects secrets in earlier outgoing commits even after deletion', () =>
  repository((cwd, git) => {
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(cwd, 'note.txt'), 'ghp_' + 'a'.repeat(36));
    git('add', '.');
    git('commit', '-m', 'Bad fixture');
    git('rm', 'note.txt');
    git('commit', '-m', 'Remove fixture');
    assert.ok(checkHistory([`${base}..HEAD`], cwd).length);
  }));
test('main permits initial publication and reviewed merges, blocks direct commits and deletion', () =>
  repository((cwd, git) => {
    const base = git('rev-parse', 'HEAD');
    const zero = '0'.repeat(40);
    assert.deepEqual(checkMainUpdate(base, zero, cwd), []);
    assert.ok(checkMainUpdate(zero, base, cwd).length);
    git('switch', '-c', 'feature');
    writeFileSync(join(cwd, 'change.txt'), 'change\n');
    git('add', '.');
    git('commit', '-m', 'Change');
    const feature = git('rev-parse', 'HEAD');
    assert.ok(checkMainUpdate(feature, base, cwd).length);
    git('switch', 'main');
    git('merge', '--no-ff', 'feature', '-m', 'Reviewed change');
    assert.deepEqual(checkMainUpdate('HEAD', base, cwd), []);
    assert.ok(checkMainUpdate(base, git('rev-parse', 'HEAD'), cwd).length);
  }));

test('push hook runs the gate for a clean matching tree and blocks dirty or different checkouts', () =>
  repository((cwd, git) => {
    const hook = fileURLToPath(new URL('../../scripts/git-hook.mjs', import.meta.url));
    const bin = mkdtempSync(join(tmpdir(), 'mypi-pnpm-stub-'));
    try {
      const command = join(bin, 'pnpm');
      writeFileSync(command, '#!/bin/sh\n[ "$1" = check ]\n');
      chmodSync(command, 0o755);
      const head = git('rev-parse', 'HEAD');
      const run = (oid) =>
        spawnSync(process.execPath, [hook, 'push'], {
          cwd,
          encoding: 'utf8',
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
          input: `refs/heads/feature ${oid} refs/heads/feature ${'0'.repeat(40)}\n`,
        });
      assert.equal(run(head).status, 0);
      writeFileSync(join(cwd, 'dirty.txt'), 'uncommitted\n');
      assert.match(run(head).stderr, /Commit or stash/);
      git('add', '.');
      git('commit', '-m', 'Different checkout');
      assert.match(run(head).stderr, /checked-out tree/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }));
