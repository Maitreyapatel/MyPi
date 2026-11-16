import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MYPI, mypi, PiRpc, piDir, testEnv } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';
import { piUpdateArgs } from '../../apps/mypi/src/pi.js';

test('mypi update updates packages, never the bundled Pi', () => {
  expect(piUpdateArgs([])).toEqual([['update', '--extensions']]);
  expect(piUpdateArgs(['--all'])).toEqual([
    ['update', '--extensions'],
    ['update', '--models'],
  ]);
  expect(piUpdateArgs(['npm:x'])).toEqual([['update', 'npm:x']]);
  expect(() => piUpdateArgs(['--self'])).toThrow('bundled');
  expect(() => piUpdateArgs(['pi'])).toThrow('bundled');
});

test('a Pi package installed with mypi install loads next to MyPi in a session', async () => {
  const dir = await tempDir('mypi-packages-');
  const env = testEnv(dir.path);
  const run = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(MYPI, args, { env, cwd: dir.path, timeout: 60_000 }, (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
  const pkg = join(dir.path, 'hello-pkg');
  try {
    await mkdir(join(pkg, 'extensions'), { recursive: true });
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ name: 'hello-pkg', version: '1.0.0' }),
    );
    await writeFile(
      join(pkg, 'extensions', 'hello.ts'),
      `export default function (pi) {
  pi.registerCommand('hello-pkg', { description: 'Say hello', handler: async () => {} });
}
`,
    );
    await mkdir(env.HOME, { recursive: true });
    await mypi(env, dir.path, 'setup');
    expect((await run('list')).out).toContain('No packages');
    const installed = await run('install', pkg);
    expect(installed.code).toBe(0);
    expect(installed.out).toContain('Start a new');
    const settings = JSON.parse(await readFile(join(piDir(env), 'settings.json'), 'utf8')) as {
      packages: string[];
    };
    // Pi records local paths relative to its settings file.
    expect(settings.packages).toHaveLength(1);
    expect(settings.packages[0]).toMatch(/hello-pkg$/);
    expect((await run('packages')).out).toContain('hello-pkg');
    // Both MyPi's extension and the package's command are available in a session.
    const pi = new PiRpc(env, dir.path);
    try {
      const response = (await pi.command({ type: 'get_commands' })) as unknown as {
        data: { commands: { name: string; source: string }[] };
      };
      const names = response.data.commands.map((c) => c.name);
      expect(names).toContain('hello-pkg');
      expect(names).toContain('memory');
    } finally {
      await pi.close();
    }
    expect((await run('update', '--self')).code).toBe(1);
    expect((await run('remove', pkg)).code).toBe(0);
    expect((await run('list')).out).toContain('No packages');
  } finally {
    await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
    await dir.cleanup();
  }
}, 120_000);
