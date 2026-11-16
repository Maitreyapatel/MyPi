import { execFileSync } from 'node:child_process';
import { chmod } from 'node:fs/promises';
if (Number(process.versions.node.split('.')[0]) < 24)
  throw new Error('Use the Node version in .node-version before installing repository hooks.');
for (const [key, value] of [
  ['core.hooksPath', '.githooks'],
  ['pull.ff', 'only'],
  ['fetch.prune', 'true'],
  ['push.default', 'simple'],
])
  execFileSync('git', ['config', '--local', key, value]);
for (const hook of ['pre-commit', 'pre-merge-commit', 'pre-push'])
  await chmod(`.githooks/${hook}`, 0o755);
console.log(
  'Installed repository-local hooks and fast-forward-only pulls. Global Git settings were not changed.',
);
