// 0.34.2: one way to write, copy, delete and read in a folder that others may have written in. Whatever is
// put on the way, in a commit or by a command a moment ago, nothing outside the folder is touched.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  copyInside,
  copySupport,
  experimentTools,
  folderInside,
  readInside,
  removeFolder,
  removeInside,
  topText,
  writeInside,
  type SandboxConfig,
} from '@mypi/research';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
/** A copy MyPi made, and a folder of the person's beside it with one file. */
let copy: string;
let theirs: string;
const put = (path: string, text = '') => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const link = (to: string, path: string) => {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(to, path);
};
beforeEach(async () => {
  dir = await tempDir('mypi-inside-');
  copy = join(dir.path, 'copy');
  theirs = join(dir.path, 'theirs');
  mkdirSync(copy);
  put(join(theirs, 'config'), 'as it was');
});
afterEach(async () => {
  // Nothing of the person's changed, and nothing came to it.
  expect(readFileSync(join(theirs, 'config'), 'utf8')).toBe('as it was');
  expect(readdirSync(theirs)).toEqual(['config']);
  await dir.cleanup();
});

/** Where a link can stand on the way to `.mypi/research/speed/config`. */
const PLACES = ['.mypi', '.mypi/research', '.mypi/research/speed', '.mypi/research/speed/config'];
const FILE = PLACES[3]!;
const made = (place: string) => {
  const rest = FILE.slice(place.length + 1);
  // It leads right to where the rest of the path would be, or, for the file, to the person's.
  link(rest ? theirs : join(theirs, 'config'), join(copy, place));
};

describe('a link on the way', () => {
  it('goes from a copy, and the file is written in the copy', async () => {
    for (const place of PLACES) {
      made(place);
      await writeInside(copy, FILE, 'new', { whose: 'copy', mode: 0o600 });
      expect(readFileSync(join(copy, FILE), 'utf8'), place).toBe('new');
      expect(lstatSync(join(copy, place)).isSymbolicLink(), place).toBe(false);
      expect(statSync(join(copy, FILE)).mode & 0o777).toBe(0o600);
      await removeInside(copy, '.mypi');
    }
  });
  it('one that leads nowhere yet does not make the file it names', async () => {
    link(join(theirs, 'new'), join(copy, FILE));
    await writeInside(copy, FILE, 'x', { whose: 'copy' });
    expect(existsSync(join(theirs, 'new'))).toBe(false);
  });
  it('stays in the person’s own folder: nothing is written, and they are told', async () => {
    for (const place of PLACES) {
      made(place);
      await expect(writeInside(copy, FILE, 'new', { whose: 'yours' }), place).rejects.toThrow(
        `\`${place}\` in this project is a link, so MyPi writes nothing there.`,
      );
      expect(lstatSync(join(copy, place)).isSymbolicLink(), place).toBe(true);
      await removeInside(copy, '.mypi');
    }
  });
  it('is no way for a folder, a copy or a removal either', async () => {
    const from = join(dir.path, 'from');
    put(join(from, 'config'), 'helper');
    for (const place of PLACES.slice(0, 3)) {
      made(place);
      await copyInside(from, copy, '.mypi/research/speed');
      expect(readFileSync(join(copy, FILE), 'utf8'), place).toBe('helper');
      await removeInside(copy, '.mypi');
      made(place);
      await removeInside(copy, FILE);
      expect(existsSync(join(copy, place)), place).toBe(false);
      made(place);
      await folderInside(copy, '.mypi/research/speed/more', 'copy');
      expect(statSync(join(copy, '.mypi/research/speed/more')).isDirectory()).toBe(true);
      await removeInside(copy, '.mypi');
    }
    // A link where a copied file goes is not written through.
    link(join(theirs, 'config'), join(copy, FILE));
    await copyInside(from, copy, '.mypi/research/speed');
    expect(lstatSync(join(copy, FILE)).isFile()).toBe(true);
  });
  it('a path names something in the folder', async () => {
    for (const path of ['../theirs/config', '/etc/x', 'a/../../theirs/x', '', '.'])
      await expect(writeInside(copy, path, 'x', { whose: 'copy' }), path).rejects.toThrow(
        'is not a path inside the folder',
      );
  });
});

describe('what is no plain file', () => {
  it('a pipe is not waited for, and a device is not read or written', async () => {
    execFileSync('mkfifo', [join(copy, 'pipe'), join(copy, 'package.json')]);
    link('/dev/zero', join(copy, 'zero'));
    link('/dev/zero', join(copy, 'Makefile'));
    expect(await readInside(copy, 'pipe')).toBeNull();
    expect(await readInside(copy, 'zero')).toBeNull();
    expect(await readInside(copy, 'nothing')).toBeNull();
    expect([topText(copy, 'package.json'), topText(copy, 'Makefile')]).toEqual(['', '']);
    await writeInside(copy, 'pipe', 'now a file', { whose: 'copy' });
    expect((await readInside(copy, 'pipe'))?.toString()).toBe('now a file');
  });
  it('a file is read to where it ended, up to a size', async () => {
    put(join(copy, 'a/b'), 'words');
    link('a/b', join(copy, 'c'));
    link(join(theirs, 'config'), join(copy, 'd'));
    expect((await readInside(copy, 'a/b'))?.toString()).toBe('words');
    expect(await readInside(copy, 'a/b', 4)).toBeNull();
    expect(await readInside(copy, 'c')).toBeNull();
    // At the top a link counts when it leads to a file of the same folder.
    expect([topText(copy, 'c'), topText(copy, 'd')]).toEqual(['words', '']);
  });
  it('a file that is there keeps its mode', async () => {
    put(join(copy, 'run.sh'), 'a long text before');
    chmodSync(join(copy, 'run.sh'), 0o755);
    await writeInside(copy, 'run.sh', 'short', { whose: 'copy' });
    expect(readFileSync(join(copy, 'run.sh'), 'utf8')).toBe('short');
    expect(statSync(join(copy, 'run.sh')).mode & 0o777).toBe(0o755);
  });
  it('a folder nobody may open is removed, and what a link in it names stays', async () => {
    const shut = join(copy, 'shut');
    put(join(shut, 'in/a'), 'x');
    link(theirs, join(shut, 'in/out'));
    chmodSync(join(shut, 'in'), 0);
    await removeFolder(shut);
    expect(existsSync(shut)).toBe(false);
  });
  it('a folder deeper than any path is removed', async () => {
    const deep = join(copy, 'deep');
    mkdirSync(deep);
    execFileSync(
      'sh',
      ['-c', 'for i in $(seq 1 40); do mkdir ' + 'd'.repeat(200) + ' && cd -P d*; done'],
      {
        cwd: deep,
      },
    );
    await removeFolder(deep);
    expect(existsSync(deep)).toBe(false);
  });
});

it('helper files that are a link out of the project are not taken from there', async () => {
  const repo = join(dir.path, 'repo');
  link(theirs, join(repo, '.mypi/research/speed'));
  await expect(copySupport(repo, copy, 'speed')).rejects.toThrow('is a link that leads out of it');
  // One inside the project is where a person may keep them.
  put(join(repo, 'bench/metric.js'), '1');
  link('../../bench', join(repo, '.mypi/research/size'));
  expect(await copySupport(repo, copy, 'size')).toBe(true);
  expect(lstatSync(join(copy, '.mypi/research/size/metric.js')).isFile()).toBe(true);
});

describe('the files an agent changes', () => {
  const tools = (readOnly: string[] = [], extraRead: string[] = []) => {
    const sandbox: SandboxConfig = {
      isolation: 'worktree',
      worktree: copy,
      readOnly: [],
      data: [],
      network: false,
      cache: join(dir.path, 'cache'),
      protect: [],
    };
    const all = experimentTools({ sandbox, readOnly, extraRead, onSubmit: () => {} });
    return (name: string, args: object) =>
      all
        .find((t) => t.name === name)!
        .execute('call', args, undefined, undefined, undefined as never)
        .then(
          (result) => (result.content[0] as { text: string }).text,
          (error: Error) => error.message,
        );
  };
  it('are in the copy: not behind a link, also one that leads nowhere yet', async () => {
    const call = tools();
    link(theirs, join(copy, 'out'));
    link(join(theirs, 'new'), join(copy, 'later'));
    expect(await call('write', { path: 'out/config', content: 'x' })).toContain('outside');
    expect(await call('write', { path: 'later', content: 'x' })).toContain('leads nowhere');
    expect(await call('read', { path: 'out/config' })).toContain('outside');
    // A link of the project to a file of its own is followed, as before.
    put(join(copy, 'src/a.js'), 'one');
    link('src', join(copy, 'lib'));
    expect(await call('read', { path: 'lib/a.js' })).toContain('one');
    await call('write', { path: 'lib/b/c.js', content: 'two' });
    expect(readFileSync(join(copy, 'src/b/c.js'), 'utf8')).toBe('two');
    await call('edit', { path: 'lib/a.js', edits: [{ oldText: 'one', newText: 'three' }] });
    expect(readFileSync(join(copy, 'src/a.js'), 'utf8')).toBe('three');
  });
  it('are never git’s or MyPi’s, whatever the case of the name', async () => {
    const call = tools(['.mypi/**']);
    for (const path of ['.git', '.GIT/config', '.mypi/x', '.MyPi/research/x'])
      expect(await call('write', { path, content: 'x' }), path).toContain('read-only');
    expect(readdirSync(copy)).toEqual([]);
  });
  it('or in the data the spec names, where links stay in it', async () => {
    const data = join(dir.path, 'data');
    put(join(data, 'v2/rows.csv'), 'ROWS');
    link('v2', join(data, 'latest'));
    link(join(theirs, 'config'), join(data, 'out'));
    link(data, join(dir.path, 'set'));
    for (const folder of [data, join(dir.path, 'set')]) {
      const call = tools([], [folder, join(dir.path, 'gone')]);
      expect(await call('read', { path: join(folder, 'latest/rows.csv') })).toContain('ROWS');
      expect(await call('read', { path: join(folder, 'out') })).toContain('outside');
    }
  });
  it('a pipe does not stop MyPi', async () => {
    execFileSync('mkfifo', [join(copy, 'pipe')]);
    expect(await tools()('read', { path: 'pipe' })).toContain('no file that can be read');
  });
  it.skipIf(!existsSync('/proc/self/fd'))(
    'stay in the copy while a command puts a link in place of a folder, again and again',
    async () => {
      const call = tools();
      const swap = call('bash', {
        command: `mkdir -p d; for i in $(seq 1 600); do mv d e; ln -s ${theirs} d; rm d; mv -T e d 2>/dev/null; mkdir -p d; done; echo over`,
      });
      let over = false;
      void swap.then(() => (over = true));
      let wrote = 0;
      while (!over)
        if (!/link|outside|no such/i.test(await call('write', { path: 'd/new', content: 'x' })))
          wrote++;
      expect(await swap).toContain('over');
      expect(wrote).toBeGreaterThan(0);
      // `afterEach` looks at the person's folder.
    },
    60_000,
  );
});
