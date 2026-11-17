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
import { RELEASE_PLATFORMS, releasePlatform } from '../../scripts/release-platform.mjs';

const script = fileURLToPath(new URL('../../scripts/install.sh', import.meta.url));
/** This machine's platform as archive names spell it: linux-x64 where MyPi is developed. */
const HOST = releasePlatform();
/** The programs install.sh runs, apart from the checksum tool and `uname`. */
const TOOLS = 'sh cut dirname basename mkdir rm tar gzip mv rmdir chmod ls tail grep'.split(' ');
const which = (name) =>
  (process.env.PATH ?? '')
    .split(':')
    .map((folder) => join(folder, name))
    .find((file) => existsSync(file));
/**
 * A PATH for another kind of computer: `uname` answers as that system does, and only the listed
 * checksum tool exists. `shasum` here is a stand-in that leaves a mark when it runs.
 */
function machine(dir, { system, cpu, checksum = 'shasum' }) {
  const bin = join(dir, 'machine');
  mkdirSync(bin);
  for (const tool of TOOLS) if (which(tool)) symlinkSync(which(tool), join(bin, tool));
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('uname', `case "$1" in -s) echo ${system} ;; -m) echo ${cpu} ;; *) echo ${system} ;; esac`);
  const hash = `require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex")`;
  if (checksum === 'shasum')
    stub(
      'shasum',
      `[ "$1" = -a ] && [ "$2" = 256 ] || exit 2\n: >"${join(dir, 'shasum-ran')}"\n` +
        `"${process.execPath}" -e 'console.log(${hash} + "  " + process.argv[1])' "$3"`,
    );
  return bin;
}
/** A tiny release archive whose `mypi` prints its arguments, plus its checksum file. */
function fixture({ platform = HOST, pretend } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-install-'));
  const stage = join(dir, 'stage', 'mypi', 'bin');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, 'mypi'), '#!/bin/sh\necho "mypi ran: $MYPI_COMMAND_NAME $*"\n');
  chmodSync(join(stage, 'mypi'), 0o755);
  const archive = join(dir, `mypi-9.9.9-${platform}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', join(dir, 'stage'), 'mypi']);
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(`${archive}.sha256`, `${hash}  mypi-9.9.9-${platform}.tar.gz\n`);
  const home = join(dir, 'home');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const env = {
    PATH: pretend ? machine(dir, pretend) : `${join(home, '.local', 'bin')}:${process.env.PATH}`,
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
    const old = [`mypi-1.1.0-${HOST}`, `mypi-1.2.0-${HOST}`, `mypi-1.3.0-${HOST}`];
    const extra = [`mypi-1.4.0-${HOST}`, `mypi-1.5.0-${HOST}`, 'runtime', 'preview-abc'];
    for (const [i, name] of [...old, ...extra].entries()) {
      mkdirSync(join(opt, name, 'bin'), { recursive: true });
      const at = new Date(Date.UTC(2026, 0, 1 + i));
      utimesSync(join(opt, name), at, at);
    }
    writeFileSync(f.bin('mypi-next'), `#!/bin/sh\nexec "${join(opt, old[0])}/bin/mypi" "$@"\n`);
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    // 9.9.9 (new), 1.5.0 and 1.4.0 are the newest; 1.1.0 is still a launcher's target.
    for (const keep of [`mypi-9.9.9-${HOST}`, `mypi-1.5.0-${HOST}`, `mypi-1.4.0-${HOST}`])
      assert.ok(existsSync(join(opt, keep)), keep);
    assert.ok(existsSync(join(opt, old[0])));
    for (const gone of [old[1], old[2]]) assert.ok(!existsSync(join(opt, gone)), gone);
    // Folders the installer did not make are never touched.
    assert.ok(existsSync(join(opt, 'runtime')) && existsSync(join(opt, 'preview-abc')));
    assert.ok(result.stdout.includes(`Removed an older MyPi release: mypi-1.2.0-${HOST}.`));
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

test('archive names carry the platform of the machine that built them', () => {
  assert.equal(releasePlatform('linux', 'x64'), 'linux-x64');
  assert.equal(releasePlatform('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(releasePlatform('darwin', 'x64'), 'darwin-x64');
  assert.deepEqual(RELEASE_PLATFORMS, ['linux-x64', 'darwin-arm64', 'darwin-x64']);
  assert.throws(() => releasePlatform('linux', 'arm64'), /this machine is linux-arm64/);
  assert.throws(() => releasePlatform('win32', 'x64'), /this machine is win32-x64/);
  // The installer knows the same names.
  const installer = readFileSync(script, 'utf8');
  for (const name of RELEASE_PLATFORMS) assert.ok(installer.includes(`platform=${name} ;;`), name);
});

test('macOS on Apple silicon (uname faked): installs, checks with shasum, prunes its own releases', () => {
  const f = fixture({ platform: 'darwin-arm64', pretend: { system: 'Darwin', cpu: 'arm64' } });
  try {
    const opt = join(f.home, '.local', 'opt', 'mypi');
    const versions = ['1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0'];
    const names = versions.flatMap((v) => [`mypi-${v}-darwin-arm64`, `mypi-${v}-linux-x64`]);
    for (const [i, name] of names.entries()) {
      mkdirSync(join(opt, name, 'bin'), { recursive: true });
      const at = new Date(Date.UTC(2026, 0, 1 + i));
      utimesSync(join(opt, name), at, at);
    }
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(opt, 'mypi-9.9.9-darwin-arm64', 'bin', 'mypi')));
    // There is no sha256sum on this PATH: the download was checked with `shasum -a 256`.
    assert.ok(existsSync(join(f.dir, 'shasum-ran')));
    const ran = spawnSync(f.bin('mypi'), ['doctor'], { env: f.env, encoding: 'utf8' });
    assert.equal(ran.stdout.trim(), 'mypi ran:  doctor');
    // The three newest macOS releases stay; releases for other platforms are left alone.
    const left = readdirSync(opt).sort();
    assert.deepEqual(
      left.filter((name) => name.endsWith('darwin-arm64')),
      ['mypi-1.4.0-darwin-arm64', 'mypi-1.5.0-darwin-arm64', 'mypi-9.9.9-darwin-arm64'],
    );
    assert.equal(left.filter((name) => name.endsWith('linux-x64')).length, versions.length);
    // ~/.local/bin is not on this PATH; macOS starts zsh.
    assert.match(result.stdout, />> ~\/\.zshrc/);
    assert.match(result.stdout, /macOS is experimental/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('macOS on Intel (uname faked) takes the darwin-x64 archive', () => {
  const f = fixture({ platform: 'darwin-x64', pretend: { system: 'Darwin', cpu: 'x86_64' } });
  try {
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(f.home, '.local', 'opt', 'mypi', 'mypi-9.9.9-darwin-x64')));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('an archive built for another platform, or an unknown computer, is refused', () => {
  const cases = [
    // A Linux archive on a Mac, and the other way round.
    {
      platform: 'linux-x64',
      pretend: { system: 'Darwin', cpu: 'arm64' },
      says: /built for linux-x64; this computer needs a darwin-arm64 archive/,
    },
    {
      platform: 'darwin-arm64',
      pretend: { system: 'Linux', cpu: 'x86_64' },
      says: /built for darwin-arm64; this computer needs a linux-x64 archive/,
    },
    {
      platform: 'darwin-arm64',
      pretend: { system: 'Darwin', cpu: 'x86_64' },
      says: /this computer needs a darwin-x64 archive/,
    },
    {
      platform: 'linux-x64',
      pretend: { system: 'Linux', cpu: 'aarch64' },
      says: /MyPi releases are for Linux x86_64/,
    },
    {
      platform: 'linux-x64',
      pretend: { system: 'FreeBSD', cpu: 'amd64' },
      says: /MyPi releases are for Linux x86_64/,
    },
    // Without any checksum tool nothing is installed unchecked.
    {
      platform: 'linux-x64',
      pretend: { system: 'Linux', cpu: 'x86_64', checksum: 'none' },
      says: /neither sha256sum nor shasum/,
    },
  ];
  for (const { says, ...options } of cases) {
    const f = fixture(options);
    try {
      const result = f.install();
      assert.notEqual(result.status, 0, JSON.stringify(options));
      assert.match(result.stderr, says);
      assert.ok(!existsSync(join(f.home, '.local', 'opt')), 'nothing was unpacked');
      assert.deepEqual(readdirSync(join(f.home, '.local', 'bin')), []);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('with shasum, a damaged download is still refused', () => {
  const f = fixture({ platform: 'darwin-arm64', pretend: { system: 'Darwin', cpu: 'arm64' } });
  try {
    writeFileSync(`${f.archive}.sha256`, `${'0'.repeat(64)}  x\n`);
    const bad = f.install();
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Checksum mismatch/);
    assert.ok(existsSync(join(f.dir, 'shasum-ran')));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
