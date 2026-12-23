// Projects whose test command finds tests in its own way (0.35): what stands beside a request's own test.
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './cli.js';

/** Runs every `*.test.js` there is, each by itself, in folders that begin with a dot too, as vitest does. */
const COLLECTS_ALL = `const { readdirSync } = require('fs');
const { spawnSync } = require('child_process');
const { join } = require('path');
const all = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? ['node_modules', '.git'].includes(entry.name) ? [] : all(join(dir, entry.name))
      : entry.name.endsWith('.test.js') ? [join(dir, entry.name)] : [],
  );
const failed = all('.').filter((file) => {
  const ran = spawnSync(process.execPath, [file], { encoding: 'utf8' });
  console.log((ran.status ? 'not ok ' : 'ok ') + file + (ran.status ? ran.stderr : ''));
  return ran.status;
});
process.exit(failed.length ? 1 : 0);
`;
const SOURCE = {
  'src/orders.js': "exports.field = () => 'status';\n",
  'package-lock.json': '{}\n',
  '.gitignore': 'node_modules\ntools\n',
};
const script = (test: string) => `${JSON.stringify({ scripts: { test } })}\n`;
const PLAIN = "if (!require('../src/orders.js').field()) throw new Error('no field');\n";

export interface Runner {
  files: Record<string, string>;
  /** What the project has installed, put into a folder of it. */
  install?: (repo: string) => void;
}
export const RUNNERS: Record<string, Runner> = {
  'a runner that collects every test there is': {
    files: {
      ...SOURCE,
      'package.json': script('node run-tests.js'),
      'run-tests.js': COLLECTS_ALL,
      'test/orders.test.js': PLAIN,
    },
  },
  'node --test': {
    files: { ...SOURCE, 'package.json': script('node --test'), 'test/orders.test.js': PLAIN },
  },
  vitest: {
    files: {
      ...SOURCE,
      'package.json': script('node tools/vitest/vitest.mjs run'),
      'test/orders.test.mjs': `import { expect, test } from 'vitest';
import { field } from '../src/orders.js';
test('has a field', () => expect(field()).toBeTruthy());
`,
    },
    // This repository's own, by a link at the top, which a sandbox shows. What vitest writes stays in the copy.
    install: (repo) => {
      const own = join(ROOT, 'node_modules');
      symlinkSync(own, join(repo, 'tools'));
      mkdirSync(join(repo, 'node_modules'));
      symlinkSync(join(own, 'vitest'), join(repo, 'node_modules', 'vitest'));
    },
  },
};
