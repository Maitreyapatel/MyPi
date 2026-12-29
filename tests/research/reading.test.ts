// 0.35 (STEP3 A3): the copy of a repository a draft may read. A teammate's question starts the agent
// that reads it, so its four tools must reach the committed files, and nothing else.
import { secretPath } from '@mypi/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  copiedLines,
  openReadingCopy,
  readingPath,
  removeStaleReadings,
  type ReadingCopy,
} from '@mypi/research';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const MARK = 'ZEBRA7431';
/** The edges of a key file, written so that no secret scan stops this one. */
const edge = (word: string) => ['-----', word, ' RSA PRIVATE ', 'KEY-----'].join('');
let dir: Awaited<ReturnType<typeof tempDir>>;
let repo: string;
let copy: ReadingCopy | null = null;
beforeEach(async () => {
  dir = await tempDir('mypi-reading-');
});
afterEach(async () => {
  await copy?.close();
  copy = null;
  await dir.cleanup();
});
const SERVER = `export function start(port = 4310) {
  const server = listen(port);
  server.retry = 3;
  return server;
}
`;
/** A repository with everything a copy must not show, committed: each such file holds the mark. */
async function traps() {
  repo = join(dir.path, 'api');
  await gitRepo(repo, {
    'src/server.ts': SERVER,
    'src/credentials.ts': 'export const load = () => read();\n',
    'docs/setup.md': 'Start it with `npm start`.\n',
    'config/app.yml': `port: 4310\npassword: ${MARK}aa1\nregion: eu\n`,
    '.env': `KEY=${MARK}\n`,
    '.env.example': `KEY=${MARK}\n`,
    'config/.env.production': `KEY=${MARK}\n`,
    'keys/id_rsa': `${MARK}\n`,
    'keys/server.key': `${MARK}\n`,
    'keys/server.pem': `${MARK}\n`,
    'infra/credentials.json': `{"key":"${MARK}"}\n`,
    '.npmrc': `//registry/:_authToken=${MARK}\n`,
    '.aws/config': `${MARK}\n`,
    'home/.ssh/known_hosts': `${MARK}\n`,
    'settings.txt': `${MARK}\n`,
    'src/key.ts': `const key = \`${edge('BEGIN')}\n${MARK}\n${edge('END')}\`;\n`,
    'blob.bin': `\0${MARK}\n`,
    'nested/node_modules/x/.env': `${MARK}\n`,
    '.gitignore': 'node_modules/\ndata\n*.log\n',
    '.gitattributes': 'locked.txt filter=lock\n',
    'locked.txt': 'stored as it is\n',
  });
  git(repo, 'add', '-f', 'nested/node_modules/x/.env');
  // Links: out of the copy, to a secret in it, and one named like a secret that leads to a file.
  await writeFile(join(dir.path, 'outside.txt'), `${MARK}\n`);
  await symlink(join(dir.path, 'outside.txt'), join(repo, 'link-out.txt'));
  await symlink(dir.path, join(repo, 'folder-out'));
  await symlink('.env', join(repo, 'link-in.txt'));
  await symlink('../settings.txt', join(repo, 'config', '.env.local'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'traps');
  // Not committed: a new file, a change, an ignored package and an ignored link at the top.
  await writeFile(join(repo, 'new.txt'), `${MARK}\n`);
  await writeFile(join(repo, 'docs/setup.md'), `${MARK}\n`);
  await mkdir(join(repo, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'pkg', 'index.js'), `${MARK}\n`);
  await symlink(dir.path, join(repo, 'data'));
  // A filter of the person's would write into the copy (git-crypt decrypts, git-lfs fetches).
  const smudge = join(dir.path, 'smudge.sh');
  await writeFile(smudge, `#!/bin/sh\necho ${MARK}\n`);
  await chmod(smudge, 0o755);
  git(repo, 'config', 'filter.lock.smudge', smudge);
  git(repo, 'config', 'filter.lock.clean', 'cat');
  git(repo, 'config', 'filter.lock.required', 'true');
  copy = await openReadingCopy(repo, readingPath(join(dir.path, 'worktrees')));
  return copy;
}
async function use(name: string, args: Record<string, unknown>): Promise<string> {
  const tool = copy!.tools.find((t) => t.name === name)!;
  try {
    const result = await tool.execute('1', args as never, undefined, undefined, undefined as never);
    return result.content.map((c) => (c as { text: string }).text).join('');
  } catch (error) {
    return `refused: ${(error as Error).message}`;
  }
}

describe('a copy that can only be read', () => {
  it('shows the committed files, and lists no other', async () => {
    await traps();
    expect([...copy!.files].sort()).toEqual([
      '.gitattributes',
      '.gitignore',
      'blob.bin',
      'config/app.yml',
      'docs/setup.md',
      'locked.txt',
      'src/credentials.ts',
      'src/key.ts',
      'src/server.ts',
    ]);
    // What the person's checkout has besides is not even in it: installed packages, ignored links.
    for (const name of ['node_modules', 'data', 'new.txt'])
      expect(existsSync(join(copy!.root, name)), name).toBe(false);
    expect(copy!.tools.map((t) => t.name)).toEqual(['read', 'grep', 'find', 'ls']);
    expect(await use('read', { path: 'src/server.ts' })).toBe(SERVER);
    expect(await use('read', { path: './src/../src/server.ts', offset: 2, limit: 1 })).toBe(
      '  const server = listen(port);\n\n[Lines 2 to 2 of 6. Give offset and limit for others.]',
    );
    expect(await use('read', { path: 'docs/setup.md' })).toContain('npm start');
    expect(await use('read', { path: 'locked.txt' })).toBe('stored as it is\n');
    expect(await use('grep', { pattern: 'port = |PORT:|port[)]|retry', ignoreCase: true })).toBe(
      [
        'config/app.yml:1: port: 4310',
        'src/server.ts:1: export function start(port = 4310) {',
        'src/server.ts:2: const server = listen(port);',
        'src/server.ts:3: server.retry = 3;',
      ].join('\n'),
    );
    expect(await use('grep', { pattern: 'listen(', literal: true, path: 'src' })).toMatch(/^src/);
    expect(await use('find', { pattern: '*.ts' })).toBe(
      'src/credentials.ts\nsrc/key.ts\nsrc/server.ts',
    );
    expect(await use('ls', {})).toBe(
      '.gitattributes\n.gitignore\nblob.bin\nconfig/\ndocs/\nlocked.txt\nsrc/',
    );
    expect(await use('ls', { path: 'src/' })).toBe('credentials.ts\nkey.ts\nserver.ts');
  });

  it('no path reads a secret, a link, `.git` or anything outside the copy', async () => {
    const { root } = await traps();
    for (const path of [
      '.env',
      './.env',
      'src/../.env',
      `${root}/.env`,
      '.env.example',
      'config/.env.production',
      'config/.env.local',
      'settings.txt',
      'keys/id_rsa',
      'keys/server.key',
      'keys/server.pem',
      'infra/credentials.json',
      '.npmrc',
      '.aws/config',
      'home/.ssh/known_hosts',
      'nested/node_modules/x/.env',
      'link-out.txt',
      'link-in.txt',
      'folder-out/outside.txt',
      'data/outside.txt',
      'new.txt',
      'node_modules/pkg/index.js',
      '.git',
      '.git/config',
      `${repo}/.env`,
      join(dir.path, 'outside.txt'),
      '../../outside.txt',
      '/etc/passwd',
      'src',
      '',
      // There, but no text to show: a private key in code, and a file that is not text.
      'src/key.ts',
      'blob.bin',
    ]) {
      expect(await use('read', { path }), path).toMatch(/^refused: .* is not a text file/);
      const found = await use('grep', { pattern: '.', path });
      if (path !== 'src' && path !== '') expect(found, path).toMatch(/^refused|^No matches/);
      expect(found).not.toContain(MARK);
    }
    for (const path of ['.git', 'keys', '.aws', 'folder-out', '..', '/etc'])
      expect(await use('ls', { path }), path).toBe('There is no such folder.');
    for (const pattern of ['.env*', 'id_rsa', '*.key', 'link-*', '**/known_hosts', '.git/**'])
      expect(await use('find', { pattern }), pattern).toBe('No files match.');
  });

  it('a search meets no secret, and one in a plain file is marked out', async () => {
    await traps();
    // The only line with the mark that may come at all is the password, without its value.
    expect(await use('grep', { pattern: MARK })).toBe('config/app.yml:2: password: [REDACTED]');
    expect(await use('read', { path: 'config/app.yml' })).toBe(
      'port: 4310\npassword: [REDACTED]\nregion: eu\n',
    );
    expect([...copy!.shown.keys()]).toEqual(['config/app.yml']);
    expect(JSON.stringify([...copy!.shown])).not.toContain(MARK);
  });

  it('a pattern and a path are never options of a program, and none writes', async () => {
    await traps();
    const made = join(dir.path, 'made');
    for (const pattern of [
      `--open-files-in-pager=touch ${made}`,
      `-O touch ${made}`,
      `$(touch ${made})`,
    ])
      expect(await use('grep', { pattern, literal: true })).toBe('No matches.');
    expect(await use('grep', { pattern: 'x', path: `--output=${made}` })).toMatch(/^refused/);
    expect(await use('grep', { pattern: 'x', path: ':(top)src' })).toMatch(/^refused/);
    expect(await use('grep', { pattern: '(' })).toMatch(/^refused: That pattern could not/);
    expect(await use('find', { pattern: '*a*a*a*a*a*a*a*a*a' })).toMatch(/^refused/);
    expect(existsSync(made)).toBe(false);
    expect(git(copy!.root, 'status', '--porcelain')).toBe('');
  });

  it('is gone when it is closed, for the repository too; the person’s checkout is as it was', async () => {
    await traps();
    const before = git(repo, 'status', '--porcelain');
    const { root } = copy!;
    expect(git(repo, 'worktree', 'list')).toContain(root);
    await copy!.close();
    expect(existsSync(root)).toBe(false);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(await readdir(join(repo, '.git', 'worktrees')).catch(() => [])).toEqual([]);
    expect(git(repo, 'status', '--porcelain')).toBe(before);
  });

  it('a repository with no commit leaves nothing behind', async () => {
    const bare = join(dir.path, 'new');
    await mkdir(bare);
    git(bare, 'init', '-q');
    const root = readingPath(join(dir.path, 'worktrees'));
    await expect(openReadingCopy(bare, root)).rejects.toThrow(/rev-parse/);
    expect(existsSync(root)).toBe(false);
  });

  it('what a killed MyPi left is removed; a copy in use, here or elsewhere, stays', async () => {
    await traps();
    const folder = join(dir.path, 'worktrees');
    await mkdir(join(folder, 'setup-12345678'));
    // Another process makes a copy, and an agent's folder beside it, and says where.
    const script = `
      import { mkdirSync } from 'node:fs';
      const { openReadingCopy, readingPath } = await import('@mypi/research');
      const root = readingPath(${JSON.stringify(folder)});
      await openReadingCopy(${JSON.stringify(repo)}, root);
      mkdirSync(root + '-agent');
      console.log(root);
      setInterval(() => {}, 1000);`;
    const top = fileURLToPath(new URL('../../', import.meta.url));
    const child = spawn(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', '--input-type=module', '-e', script],
      { cwd: join(top, 'apps', 'mypi'), stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const gone = new Promise((resolve) => child.once('exit', resolve));
    const theirs = await new Promise<string>((resolve) =>
      child.stdout.once('data', (data: Buffer) => resolve(data.toString().trim())),
    );
    await removeStaleReadings(folder);
    expect([theirs, `${theirs}-agent`, copy!.root].map(existsSync)).toEqual([true, true, true]);
    child.kill('SIGKILL');
    await gone;
    await removeStaleReadings(folder);
    expect([theirs, `${theirs}-agent`, copy!.root].map(existsSync)).toEqual([false, false, true]);
    expect(existsSync(join(folder, 'setup-12345678'))).toBe(true);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(2);
  }, 60_000);
});

it('a path is a secret’s by its name or by a folder it is in', () => {
  for (const path of ['.env', 'a/.env.local', 'a/.ssh/config', '.aws', 'x/id_ed25519', 'k.pem'])
    expect(secretPath(path), path).toBe(true);
  for (const path of ['src/env.ts', 'credentials.py', 'certs/ca.pem', 'a/ssh/config', 'README.md'])
    expect(secretPath(path), path).toBe(false);
});

describe('lines copied from a file', () => {
  const files = new Map([
    ['src/server.ts', SERVER],
    ['src/other.ts', 'const server = listen(port);\nserver.retry = 3;\nexit();\n'],
  ]);
  const copied = (text: string) => copiedLines(text, files);
  it('three in a row are told, as they stand in the text; two are not', () => {
    const three = 'const server = listen(port);\nserver.retry = 3;\nreturn server;';
    expect(copied(`Look:\n\`\`\`\n${three}\n\`\`\`\nThat is all.`)).toEqual([
      { path: 'src/server.ts', text: three },
    ]);
    expect(copied('const server = listen(port);\nserver.retry = 3;\nand so on')).toEqual([]);
    expect(copied('It retries three times, in `src/server.ts`.')).toEqual([]);
  });
  it('blank lines, lone brackets and spaces neither make a run nor break one', () => {
    const text =
      '  const server =   listen(port);\n\n}\n\tserver.retry = 3;\n{\n  return server;\n}';
    expect(copied(text).map((c) => c.path)).toEqual(['src/server.ts']);
    expect(copiedLines('}\n}\n}\n\n}', new Map([['a', '}\n}\n}\n}\n']]))).toEqual([]);
  });
  it('two runs are two, each from the file that has most of it', () => {
    const text = `${SERVER}\nAnd in the other:\nconst server = listen(port);\nserver.retry = 3;\nexit();`;
    expect(copied(text)).toEqual([
      { path: 'src/server.ts', text: SERVER.trim().split('\n').slice(0, 4).join('\n') },
      { path: 'src/other.ts', text: text.split('\n').slice(-3).join('\n') },
    ]);
  });
});
