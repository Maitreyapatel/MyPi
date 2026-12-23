// Projects whose test command finds tests in its own way (0.35): what stands beside a request's own test.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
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
  '.gitignore': 'node_modules\n',
};
const script = (test: string) => `${JSON.stringify({ scripts: { test } })}\n`;
const PLAIN = "if (!require('../src/orders.js').field()) throw new Error('no field');\n";

/** Put this repository's own vitest into a project, with all that it needs, as an install does. */
export function installVitest(modules: string) {
  const store = realpathSync(join(ROOT, 'node_modules', '.pnpm'));
  const packages = new Set<string>();
  const add = (path: string) => {
    const id = relative(store, path).split('/')[0]!;
    if (id === '..' || packages.has(id)) return;
    packages.add(id);
    const beside = join(store, id, 'node_modules');
    for (const name of readdirSync(beside))
      for (const one of name.startsWith('@') ? readdirSync(join(beside, name)) : ['.']) {
        const at = join(beside, name, one);
        if (lstatSync(at).isSymbolicLink()) add(realpathSync(at));
      }
  };
  const vitest = realpathSync(join(ROOT, 'node_modules', 'vitest'));
  add(vitest);
  const target = join(modules, '.pnpm');
  mkdirSync(target, { recursive: true });
  execFileSync('cp', ['-a', ...[...packages].map((id) => join(store, id)), target]);
  symlinkSync(join('.pnpm', relative(store, vitest)), join(modules, 'vitest'));
}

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
      'package.json': script('node node_modules/vitest/vitest.mjs run'),
      'test/orders.test.mjs': `import { expect, test } from 'vitest';
import { field } from '../src/orders.js';
test('has a field', () => expect(field()).toBeTruthy());
`,
    },
    install: (repo) => installVitest(join(repo, 'node_modules')),
  },
};
