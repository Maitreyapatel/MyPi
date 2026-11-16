import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('pre-push retains its checks without leaking repository-local Git variables into fixtures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mypi-hook-environment-'));
  const repository = join(root, 'repository');
  const bin = join(root, 'bin');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
    .trim()
    .split('\n'))
    delete env[key];
  const git = (...args) =>
    execFileSync('git', args, { cwd: repository, env, encoding: 'utf8' }).trim();
  try {
    await mkdir(repository);
    await mkdir(bin);
    git('init');
    git('checkout', '-b', 'topic');
    git('config', 'user.name', 'Synthetic fixture');
    git('config', 'user.email', 'fixture@example.test');
    await writeFile(join(repository, 'README.md'), 'Synthetic repository.\n');
    git('add', 'README.md');
    git('commit', '-m', 'Synthetic fixture');
    const head = git('rev-parse', 'HEAD');
    await writeFile(
      join(bin, 'pnpm'),
      `#!/usr/bin/env node
const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2), ['check']);
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_PARAMETERS'])
  assert.equal(process.env[key], undefined, key + ' must not reach test fixtures');
`,
      { mode: 0o755 },
    );
    const result = spawnSync(process.execPath, [resolve('scripts/git-hook.mjs'), 'push'], {
      cwd: repository,
      env: {
        ...env,
        PATH: `${bin}:${env.PATH}`,
        GIT_DIR: join(repository, '.git'),
        GIT_WORK_TREE: repository,
        GIT_INDEX_FILE: join(repository, '.git/index'),
        GIT_CONFIG_PARAMETERS: "'core.bare=false'",
      },
      input: `refs/heads/topic ${head} refs/heads/topic ${'0'.repeat(40)}\n`,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.equal(git('config', '--local', '--get', 'core.bare'), 'false');
    assert.equal(git('status', '--porcelain'), '');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
