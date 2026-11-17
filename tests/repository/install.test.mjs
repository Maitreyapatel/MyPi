import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
const TOOLS = 'sh cut dirname basename mkdir rm tar gzip mv rmdir chmod ls tail grep cat ps'.split(
  ' ',
);
const which = (name) =>
  (process.env.PATH ?? '')
    .split(':')
    .map((folder) => join(folder, name))
    .find((file) => existsSync(file));
/**
 * A PATH for another kind of computer: `uname` answers as that system does, and only the listed
 * checksum tool exists. `shasum` here is a stand-in that leaves a mark when it runs.
 */
function machine(dir, { system, cpu, checksum = 'shasum', without = [] }) {
  const bin = join(dir, 'machine');
  mkdirSync(bin);
  for (const tool of TOOLS)
    if (which(tool) && !without.includes(tool)) symlinkSync(which(tool), join(bin, tool));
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
  const archive = join(dir, `mypi-9.9.9-${platform}.tar.gz`);
  /** (Re)build the archive; `mark` changes its content, as a rebuild of the same version does. */
  const build = (mark = '') => {
    writeFileSync(
      join(stage, 'mypi'),
      `#!/bin/sh\necho "mypi ran: $MYPI_COMMAND_NAME $*"${mark}\n`,
    );
    chmodSync(join(stage, 'mypi'), 0o755);
    execFileSync('tar', ['-czf', archive, '-C', join(dir, 'stage'), 'mypi']);
    const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
    writeFileSync(`${archive}.sha256`, `${hash}  mypi-9.9.9-${platform}.tar.gz\n`);
    return hash;
  };
  const hash = build();
  const home = join(dir, 'home');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const env = {
    PATH: pretend ? machine(dir, pretend) : `${join(home, '.local', 'bin')}:${process.env.PATH}`,
    HOME: home,
    MYPI_NODE: process.execPath,
  };
  const install = (...args) =>
    spawnSync('sh', [script, archive, ...args], { env, encoding: 'utf8' });
  const opt = join(home, '.local', 'opt', 'mypi');
  return {
    dir,
    home,
    opt,
    archive,
    hash,
    build,
    env,
    install,
    bin: (name) => join(home, '.local', 'bin', name),
  };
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

test('--side-by-side is refused: it shared the memory and background service with mypi', () => {
  const f = fixture();
  try {
    const result = f.install('--side-by-side');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /removed in MyPi 0\.16/);
    assert.match(result.stderr, /pnpm release:next/);
    assert.ok(!existsSync(f.bin('mypi-next')) && !existsSync(f.bin('mypi')));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a mypi symlink is replaced by the launcher, not written through', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.dir, 'elsewhere'), '#!/bin/sh\n');
    symlinkSync(join(f.dir, 'elsewhere'), f.bin('mypi'));
    assert.equal(f.install().status, 0);
    assert.throws(() => readlinkSync(f.bin('mypi')));
    assert.equal(readFileSync(join(f.dir, 'elsewhere'), 'utf8'), '#!/bin/sh\n');
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('the same archive again keeps its folder; a rebuild goes to a folder of its own', () => {
  const f = fixture();
  try {
    assert.equal(f.install().status, 0);
    const first = join(f.opt, `mypi-9.9.9-${HOST}`);
    writeFileSync(join(first, 'marker'), 'still here');
    const again = f.install();
    assert.match(again.stdout, /already unpacked; keeping it/);
    assert.equal(readFileSync(join(first, 'marker'), 'utf8'), 'still here');
    // The same version rebuilt: the running folder is left as it is.
    const hash = f.build(' # rebuilt');
    const rebuilt = f.install();
    assert.equal(rebuilt.status, 0, rebuilt.stderr);
    const second = join(f.opt, `mypi-9.9.9-${HOST}-${hash.slice(0, 8)}`);
    assert.ok(existsSync(second));
    assert.equal(readFileSync(join(first, 'marker'), 'utf8'), 'still here');
    assert.match(readFileSync(f.bin('mypi'), 'utf8'), new RegExp(`${second}/bin/mypi`));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a release that a running program uses is kept, and nothing is removed without ps', () => {
  const f = fixture();
  const sessions = [];
  try {
    const names = [1, 2, 3, 4, 5].map((n) => `mypi-1.${n}.0-${HOST}`);
    for (const [i, name] of names.entries()) {
      mkdirSync(join(f.opt, name, 'bin'), { recursive: true });
      const at = new Date(Date.UTC(2026, 0, 1 + i));
      utimesSync(join(f.opt, name), at, at);
    }
    // A Pi session started from 1.2.0 is still open.
    const session = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)', join(f.opt, names[1], 'bin', 'mypi')],
      { stdio: 'ignore' },
    );
    sessions.push(session);
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(f.opt, names[1])), 'the release in use stays');
    assert.ok(!existsSync(join(f.opt, names[0])) && !existsSync(join(f.opt, names[2])));
  } finally {
    for (const s of sessions) s.kill();
    rmSync(f.dir, { recursive: true, force: true });
  }
  const g = fixture({ pretend: { system: 'Linux', cpu: 'x86_64', without: ['ps'] } });
  try {
    for (const [i, name] of ['a', 'b', 'c', 'd'].map((n) => `mypi-0.${n}-${HOST}`).entries()) {
      mkdirSync(join(g.opt, name), { recursive: true });
      utimesSync(
        join(g.opt, name),
        new Date(Date.UTC(2026, 0, 1 + i)),
        new Date(Date.UTC(2026, 0, 1 + i)),
      );
    }
    const result = g.install();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Kept the older MyPi releases: ps could not list/);
    assert.equal(readdirSync(g.opt).length, 5);
  } finally {
    rmSync(g.dir, { recursive: true, force: true });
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
