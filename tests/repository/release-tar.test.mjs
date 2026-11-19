import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  packArgs,
  packEnv,
  tarEntries,
  tarFlavor,
  tarProblems,
} from '../../scripts/release-tar.mjs';

// Release archives are public (0.19): no owner names or ids, extended attributes or ._ files.
test('both kinds of tar get flags that leave the owner and extras out', () => {
  assert.equal(tarFlavor('tar (GNU tar) 1.30\n'), 'gnu');
  assert.equal(tarFlavor('bsdtar 3.5.3 - libarchive 3.7.4 zlib/1.2.12\n'), 'bsd');
  assert.throws(() => tarFlavor('busybox tar\n'), /Unknown tar/);
  assert.deepEqual(packArgs('gnu', 'a.tgz', '/s', 'mypi'), [
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '--sort=name',
    '-czf',
    'a.tgz',
    '-C',
    '/s',
    'mypi',
  ]);
  const bsd = packArgs('bsd', 'a.tgz', '/s', 'mypi');
  for (const flag of ['--uid', '--gid', '--numeric-owner', '--no-xattrs', '--no-mac-metadata'])
    assert.ok(bsd.includes(flag), flag);
  assert.equal(packEnv({ A: '1' }).COPYFILE_DISABLE, '1');
});

test('a real archive is read entry by entry: owners, long names and ._ files are caught', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-tar-'));
  try {
    const stage = join(dir, 'stage');
    // A name longer than a tar header holds, and a link with a long target.
    const deep = join(stage, 'mypi', 'app', 'x'.repeat(60), 'y'.repeat(60));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'file.js'), 'ok\n');
    symlinkSync(
      join('..', 'x'.repeat(60), 'y'.repeat(60), 'file.js'),
      join(stage, 'mypi', 'app', 'link.js'),
    );
    const plain = join(dir, 'plain.tar.gz');
    execFileSync('tar', ['-czf', plain, '-C', stage, 'mypi']);
    const entries = await tarEntries(plain);
    assert.ok(
      entries.some((e) => e.name.endsWith(`${'y'.repeat(60)}/file.js`)),
      'long name read',
    );
    // Packed the usual way, it names whoever packed it (unless that is root, as in some CI).
    if (process.getuid?.() !== 0) assert.ok(tarProblems(entries).some((p) => /owned by/.test(p)));
    const clean = join(dir, 'clean.tar.gz');
    execFileSync('tar', packArgs(tarFlavor(), clean, stage, 'mypi'), { env: packEnv() });
    assert.deepEqual(tarProblems(await tarEntries(clean)), []);
    // A macOS ._ file, and anything outside mypi/, is refused.
    writeFileSync(join(stage, 'mypi', '._file.js'), 'apple double');
    writeFileSync(join(stage, 'stray.txt'), 'x');
    const messy = join(dir, 'messy.tar.gz');
    execFileSync('tar', [...packArgs(tarFlavor(), messy, stage, 'mypi'), 'stray.txt'], {
      env: packEnv(),
    });
    const problems = tarProblems(await tarEntries(messy));
    assert.ok(problems.some((p) => /\._file\.js: a macOS \._ file/.test(p)));
    assert.ok(problems.some((p) => /stray\.txt: outside mypi\//.test(p)));
    // A path of the machine that packed it, in a file or a link target, is named with the entry.
    rmSync(join(stage, 'mypi', '._file.js'));
    writeFileSync(join(stage, 'mypi', 'notes.yaml'), `storeDir: ${dir}/store\n`);
    symlinkSync(join(dir, 'outside'), join(stage, 'mypi', 'back'));
    const named = join(dir, 'named.tar.gz');
    execFileSync('tar', packArgs(tarFlavor(), named, stage, 'mypi'), { env: packEnv() });
    const found = tarProblems(await tarEntries(named, [dir]));
    assert.ok(found.includes(`mypi/notes.yaml: mentions ${dir}`), found.join('\n'));
    assert.ok(found.includes(`mypi/back: mentions ${dir}`), found.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
