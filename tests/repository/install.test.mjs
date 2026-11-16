import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  existsSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/install.sh', import.meta.url));
/** A tiny release archive whose `mypi` prints its arguments, plus its checksum file. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-install-'));
  const stage = join(dir, 'stage', 'mypi', 'bin');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, 'mypi'), '#!/bin/sh\necho "mypi ran: $MYPI_COMMAND_NAME $*"\n');
  chmodSync(join(stage, 'mypi'), 0o755);
  const archive = join(dir, 'mypi-9.9.9-linux-x64.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', join(dir, 'stage'), 'mypi']);
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(`${archive}.sha256`, `${hash}  mypi-9.9.9-linux-x64.tar.gz\n`);
  const home = join(dir, 'home');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const env = {
    PATH: `${join(home, '.local', 'bin')}:${process.env.PATH}`,
    HOME: home,
    MYPI_NODE: process.execPath,
  };
  const install = (...args) =>
    spawnSync('sh', [script, archive, ...args], { env, encoding: 'utf8' });
  return { dir, home, archive, env, install, bin: (name) => join(home, '.local', 'bin', name) };
}

test('a fresh install creates mypi; installing again replaces the launcher', () => {
  const f = fixture();
  try {
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(f.bin('mypi'), 'utf8'), /MyPi launcher \(install\.sh\)/);
    const ran = spawnSync(f.bin('mypi'), ['doctor'], { env: f.env, encoding: 'utf8' });
    assert.equal(ran.stdout.trim(), 'mypi ran:  doctor');
    // Installing again replaces our own launcher and leaves nothing else behind.
    const again = f.install();
    assert.equal(again.status, 0);
    assert.deepEqual(readdirSync(join(f.home, '.local', 'bin')), ['mypi']);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('--side-by-side creates mypi-next; a mypi symlink to it is replaced, not written through', () => {
  const f = fixture();
  try {
    assert.equal(f.install('--side-by-side').status, 0);
    assert.match(readFileSync(f.bin('mypi-next'), 'utf8'), /MYPI_COMMAND_NAME=mypi-next/);
    symlinkSync(f.bin('mypi-next'), f.bin('mypi'));
    assert.equal(f.install().status, 0);
    assert.throws(() => readlinkSync(f.bin('mypi')));
    assert.match(readFileSync(f.bin('mypi-next'), 'utf8'), /MYPI_COMMAND_NAME=mypi-next/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('only the three newest releases stay, plus any release a launcher still runs', () => {
  const f = fixture();
  try {
    const opt = join(f.home, '.local', 'opt', 'mypi');
    const old = ['mypi-1.1.0-linux-x64', 'mypi-1.2.0-linux-x64', 'mypi-1.3.0-linux-x64'];
    const extra = ['mypi-1.4.0-linux-x64', 'mypi-1.5.0-linux-x64', 'runtime', 'preview-abc'];
    for (const [i, name] of [...old, ...extra].entries()) {
      mkdirSync(join(opt, name, 'bin'), { recursive: true });
      const at = new Date(Date.UTC(2026, 0, 1 + i));
      utimesSync(join(opt, name), at, at);
    }
    writeFileSync(f.bin('mypi-next'), `#!/bin/sh\nexec "${join(opt, old[0])}/bin/mypi" "$@"\n`);
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    // 9.9.9 (new), 1.5.0 and 1.4.0 are the newest; 1.1.0 is still a launcher's target.
    for (const keep of ['mypi-9.9.9-linux-x64', 'mypi-1.5.0-linux-x64', 'mypi-1.4.0-linux-x64'])
      assert.ok(existsSync(join(opt, keep)), keep);
    assert.ok(existsSync(join(opt, old[0])));
    for (const gone of [old[1], old[2]]) assert.ok(!existsSync(join(opt, gone)), gone);
    // Folders the installer did not make are never touched.
    assert.ok(existsSync(join(opt, 'runtime')) && existsSync(join(opt, 'preview-abc')));
    assert.match(result.stdout, /Removed an older MyPi release: mypi-1\.2\.0-linux-x64/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a damaged download or missing checksum is refused', () => {
  const f = fixture();
  try {
    writeFileSync(`${f.archive}.sha256`, `${'0'.repeat(64)}  x\n`);
    const bad = f.install();
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Checksum mismatch/);
    rmSync(`${f.archive}.sha256`);
    assert.match(f.install().stderr, /Missing .*sha256/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
