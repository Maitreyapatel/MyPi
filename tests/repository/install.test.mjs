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
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_PLATFORMS, releasePlatform } from '../../scripts/release-platform.mjs';

const script = fileURLToPath(new URL('../../scripts/install.sh', import.meta.url));
/** This machine's platform as archive names spell it: linux-x64 where MyPi is developed. */
const HOST = releasePlatform();
/** The programs install.sh runs, apart from the checksum tool and what a Mac has (stubbed). */
const TOOLS =
  'sh cut dirname basename mkdir rm tar gzip xz mv rmdir chmod ls tail grep cat ps awk curl'.split(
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
function machine(dir, { system, cpu, checksum = 'shasum', without = [], arm64, macos = '15.1' }) {
  const bin = join(dir, 'machine');
  mkdirSync(bin);
  for (const tool of TOOLS)
    if (which(tool) && !without.includes(tool)) symlinkSync(which(tool), join(bin, tool));
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('uname', `case "$1" in -s) echo ${system} ;; -m) echo ${cpu} ;; *) echo ${system} ;; esac`);
  if (system === 'Darwin') {
    // Apple silicon says 1, also to a shell under Rosetta; an Intel Mac says 0.
    stub('sysctl', `echo ${arm64 ?? (cpu === 'arm64' ? 1 : 0)}`);
    stub('sw_vers', `echo ${macos}`);
    stub('xattr', `echo "xattr $*" >>"${join(dir, 'xattr-ran')}"`);
  }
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
  const g = fixture({
    platform: 'linux-x64',
    pretend: { system: 'Linux', cpu: 'x86_64', without: ['ps'] },
  });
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
  // Intel Macs are not supported (0.19).
  assert.throws(() => releasePlatform('darwin', 'x64'), /this machine is darwin-x64/);
  assert.deepEqual(RELEASE_PLATFORMS, ['linux-x64', 'darwin-arm64']);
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
    // zsh, the shell a Mac starts with (bash sets SHELL from the account when it is unset).
    f.env.SHELL = '/bin/zsh';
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
    assert.match(result.stdout, /open a new terminal/);
    // bash on a Mac reads ~/.bash_profile in a new terminal.
    const bash = spawnSync('sh', [script, f.archive], {
      env: { ...f.env, SHELL: '/bin/bash' },
      encoding: 'utf8',
    });
    assert.match(bash.stdout, />> ~\/\.bash_profile/);
    assert.match(result.stdout, /on macOS, research commands run without a sandbox/);
    // A browser download's quarantine mark is removed from the unpacked release.
    assert.match(
      readFileSync(join(f.dir, 'xattr-ran'), 'utf8'),
      /-dr com\.apple\.quarantine .*\.tmp/,
    );
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a shell under Rosetta on Apple silicon still takes the darwin-arm64 archive', () => {
  const f = fixture({
    platform: 'darwin-arm64',
    pretend: { system: 'Darwin', cpu: 'x86_64', arm64: 1 },
  });
  try {
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(f.home, '.local', 'opt', 'mypi', 'mypi-9.9.9-darwin-arm64')));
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
    // An Intel Mac, and a Mac older than Node 24 runs on.
    {
      platform: 'darwin-arm64',
      pretend: { system: 'Darwin', cpu: 'x86_64' },
      says: /needs a Mac with Apple silicon \(M1 or newer\). Intel Macs are not supported yet/,
    },
    {
      platform: 'darwin-arm64',
      pretend: { system: 'Darwin', cpu: 'arm64', macos: '13.4' },
      says: /needs macOS 13\.5 or newer; this Mac has macOS 13\.4/,
    },
    {
      platform: 'linux-x64',
      pretend: { system: 'Linux', cpu: 'aarch64' },
      says: /MyPi releases are for Linux x86_64 and Macs with Apple silicon/,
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

// MyPi's own Node (0.19): which Node a release runs on, and the official build when none suits.
/** A stand-in Node answering install.sh's question: version, platform, and its real path. */
function fakeNode(path, { version = '24.24.0', kind, real } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho "${version} ${kind} ${real ?? '$0'}"\n`);
  chmodSync(path, 0o755);
  return path;
}
/** A local stand-in for nodejs.org with one fake build of Node 24.24.0 for `platform`. */
async function nodeDist(dir, platform) {
  const name = `node-v24.24.0-${platform}`;
  const stage = join(dir, 'dist-stage');
  fakeNode(join(stage, name, 'bin', 'node'), { kind: platform });
  writeFileSync(join(stage, name, 'bin', 'npm'), '#!/bin/sh\n');
  chmodSync(join(stage, name, 'bin', 'npm'), 0o755);
  // Gzip under either name: tar reads the compression from the content.
  const file = join(dir, `${name}.tar.${platform.startsWith('darwin') ? 'xz' : 'gz'}`);
  execFileSync('tar', ['-czf', file, '-C', stage, name]);
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    if (req.url === `/v24.24.0/${basename(file)}`) res.end(readFileSync(file));
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    env: { MYPI_NODE_DIST: `http://127.0.0.1:${server.address().port}`, MYPI_NODE_SHA256: sha },
    hits: () => hits,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
/** No download may happen: a local address where nothing listens. */
const NO_DOWNLOAD = { MYPI_NODE_DIST: 'http://127.0.0.1:9', MYPI_NODE_SHA256: '0'.repeat(64) };
/** install.sh without MYPI_NODE (so it chooses), run without blocking the stand-in server. */
function choose(f, extra = {}) {
  const { MYPI_NODE: _, ...env } = f.env;
  return new Promise((resolve) => {
    const child = spawn('sh', [script, f.archive], { env: { ...env, ...extra } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
const launcher = (f) => readFileSync(f.bin('mypi'), 'utf8');
const linux = { system: 'Linux', cpu: 'x86_64' };
const mac = { system: 'Darwin', cpu: 'arm64' };

test('with no Node that suits, MyPi installs its own, checked and marked, and runs it by full path', async () => {
  const f = fixture({ platform: 'linux-x64', pretend: linux });
  const dist = await nodeDist(f.dir, 'linux-x64');
  try {
    fakeNode(join(f.dir, 'machine', 'node'), { version: '16.20.2', kind: 'linux-x64' });
    const result = await choose(f, dist.env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No Node here suits MyPi:\n.*Node 16\.20\.2/);
    assert.match(result.stdout, /Installing Node 24\.24\.0 for MyPi from nodejs\.org/);
    const runtime = join(f.opt, 'runtime');
    assert.match(
      readFileSync(join(runtime, '.mypi-runtime'), 'utf8'),
      /^node 24\.24\.0 [0-9a-f]{64}\n$/,
    );
    assert.ok(!existsSync(`${runtime}.new`));
    // By its full path, and last on PATH: your own node stays first in sessions.
    assert.match(launcher(f), new RegExp(`export MYPI_NODE_BIN="${runtime}/bin/node"`));
    assert.match(launcher(f), new RegExp(`export PATH="\\$PATH:${runtime}/bin"`));
    const ran = spawnSync(f.bin('mypi'), ['doctor'], { env: f.env, encoding: 'utf8' });
    assert.equal(ran.stdout.trim(), 'mypi ran:  doctor');
    // Installing again keeps it: no second download.
    const again = await choose(f, dist.env);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(dist.hits(), 1);
  } finally {
    await dist.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("MyPi's own Node is brought up to the pinned one, also when mypi upgrade names it", async () => {
  const f = fixture({ platform: 'darwin-arm64', pretend: mac });
  const dist = await nodeDist(f.dir, 'darwin-arm64');
  try {
    const runtime = join(f.opt, 'runtime');
    const old = fakeNode(join(runtime, 'bin', 'node'), {
      version: '24.22.0',
      kind: 'darwin-arm64',
    });
    writeFileSync(join(runtime, '.mypi-runtime'), `node 24.22.0 ${'a'.repeat(64)}\n`);
    // `mypi upgrade` passes the Node it runs on.
    const result = await choose(f, { ...dist.env, MYPI_NODE: old });
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(runtime, '.mypi-runtime'), 'utf8'), /^node 24\.24\.0 /);
    assert.equal(dist.hits(), 1);
    assert.match(readFileSync(join(f.dir, 'xattr-ran'), 'utf8'), /quarantine .*runtime\.new/);
  } finally {
    await dist.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a Node someone put in the runtime folder by hand is used as it is, never replaced', async () => {
  const f = fixture({ platform: 'linux-x64', pretend: linux });
  try {
    const runtime = join(f.opt, 'runtime');
    fakeNode(join(runtime, 'bin', 'node'), { version: '24.22.0', kind: 'linux-x64' });
    writeFileSync(join(runtime, 'bin', 'secret-tool'), '#!/bin/sh\n');
    const result = await choose(f, NO_DOWNLOAD);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(runtime, 'bin', 'secret-tool')));
    assert.ok(!existsSync(join(runtime, '.mypi-runtime')));
    assert.match(launcher(f), new RegExp(`MYPI_NODE_BIN="${runtime}/bin/node"`));
    // One that no longer suits is not replaced either: the person decides.
    fakeNode(join(runtime, 'bin', 'node'), { version: '22.11.0', kind: 'linux-x64' });
    const refused = await choose(f, NO_DOWNLOAD);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /holds a Node MyPi did not install, and it does not suit/);
    assert.ok(existsSync(join(runtime, 'bin', 'secret-tool')));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a Node built for another machine (Rosetta) or of another major is skipped; MYPI_NODE may be any 24.22+', async () => {
  const f = fixture({ platform: 'darwin-arm64', pretend: mac });
  try {
    fakeNode(join(f.dir, 'machine', 'node'), { version: '24.24.0', kind: 'darwin-x64' });
    const nvm = fakeNode(join(f.home, '.nvm', 'versions', 'node', 'v24.22.1', 'bin', 'node'), {
      version: '24.22.1',
      kind: 'darwin-arm64',
    });
    const found = await choose(f, NO_DOWNLOAD);
    assert.equal(found.status, 0, found.stderr);
    assert.match(launcher(f), new RegExp(`MYPI_NODE_BIN="${dirname(nvm)}/node"`));
    // Named on purpose: a newer major is fine; an older Node is refused.
    const node26 = fakeNode(join(f.dir, 'n26', 'node'), {
      version: '26.1.0',
      kind: 'darwin-arm64',
    });
    const named = await choose(f, { ...NO_DOWNLOAD, MYPI_NODE: node26 });
    assert.equal(named.status, 0, named.stderr);
    assert.match(launcher(f), new RegExp(`MYPI_NODE_BIN="${dirname(node26)}/node"`));
    const node20 = fakeNode(join(f.dir, 'n20', 'node'), {
      version: '20.18.0',
      kind: 'darwin-arm64',
    });
    const old = await choose(f, { ...NO_DOWNLOAD, MYPI_NODE: node20 });
    assert.notEqual(old.status, 0);
    assert.match(old.stderr, /MYPI_NODE=.* is not Node 24\.22 or newer/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("Homebrew's Node runs from its opt folder, which brew upgrade keeps", async () => {
  const f = fixture({ platform: 'darwin-arm64', pretend: mac });
  try {
    const brew = join(f.dir, 'brew');
    const cellar = join(brew, 'Cellar', 'node@24', '24.24.0');
    fakeNode(join(cellar, 'bin', 'node'), {
      kind: 'darwin-arm64',
      real: join(cellar, 'bin', 'node'),
    });
    mkdirSync(join(brew, 'opt'), { recursive: true });
    symlinkSync(cellar, join(brew, 'opt', 'node@24'));
    const env = { ...NO_DOWNLOAD, PATH: `${join(brew, 'opt', 'node@24', 'bin')}:${f.env.PATH}` };
    const result = await choose(f, env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(launcher(f), new RegExp(`MYPI_NODE_BIN="${brew}/opt/node@24/bin/node"`));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a Node download that does not match its checksum changes nothing; only https is used', async () => {
  const f = fixture({ platform: 'linux-x64', pretend: linux });
  const dist = await nodeDist(f.dir, 'linux-x64');
  try {
    const bad = await choose(f, { ...dist.env, MYPI_NODE_SHA256: '0'.repeat(64) });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /does not match its checksum; nothing was changed/);
    assert.ok(!existsSync(join(f.opt, 'runtime')) && !existsSync(join(f.opt, 'runtime.new')));
    assert.deepEqual(readdirSync(join(f.home, '.local', 'bin')), []);
    const plain = await choose(f, { MYPI_NODE_DIST: 'http://example.com/dist' });
    assert.match(plain.stderr, /only https/);
  } finally {
    await dist.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('the launcher says what to do when its Node is gone', () => {
  const f = fixture();
  try {
    const node = fakeNode(join(f.dir, 'gone', 'node'), { kind: HOST });
    const result = spawnSync('sh', [script, f.archive], {
      env: { ...f.env, MYPI_NODE: node },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    rmSync(join(f.dir, 'gone'), { recursive: true });
    const ran = spawnSync(f.bin('mypi'), ['doctor'], { env: f.env, encoding: 'utf8' });
    assert.equal(ran.status, 1);
    assert.match(
      ran.stderr,
      /MyPi's Node is gone \(.*gone\)\. Install MyPi again to put one back\./,
    );
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
