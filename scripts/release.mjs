// Build, verify and (optionally) install a MyPi release archive for this machine's platform
// (mypi-<version>-<os>-<arch>.tar.gz; see release-platform.mjs).
//   node scripts/release.mjs pack [--allow-dirty]
//   node scripts/release.mjs verify --archive FILE [--node FILE] [--strict-node]
//   node scripts/release.mjs next [--allow-dirty]     pack + verify + install in .local/next-home
// --node runs the archive on that Node (default: this one); --strict-node requires the Node
// version scripts/install.sh pins, as a release must.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, basename } from 'node:path';
import { createGunzip } from 'node:zlib';
import { releasePlatform } from './release-platform.mjs';
import { packArgs, packEnv, tarEntries, tarFlavor, tarProblems } from './release-tar.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const [command = 'pack', ...args] = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => args[args.indexOf(`--${name}`) + 1];
const sh = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', ...options });
const out = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', ...options }).trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Every symbolic link under `dir`, without following any. */
function links(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) found.push(path);
    else if (entry.isDirectory()) found.push(...links(path));
  }
  return found;
}
/** The Node version MyPi installs as its own (scripts/install.sh pins it). */
const nodePin = () => {
  const pinned = /^node_version=(\d+\.\d+\.\d+)$/m.exec(
    readFileSync(join(root, 'scripts', 'install.sh'), 'utf8'),
  )?.[1];
  if (!pinned) throw new Error('scripts/install.sh pins no node_version.');
  return pinned;
};

/** The release's sync API range and a line per change, from the protocol and the changelog. */
function releaseInfo(version) {
  const protocol = readFileSync(join(root, 'packages', 'protocol', 'src', 'version.ts'), 'utf8');
  const api = Number(/export const TEAM_API = (\d+)/.exec(protocol)?.[1]);
  const oldestApi = Number(/export const TEAM_API_OLDEST = (\d+)/.exec(protocol)?.[1]);
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const section = changelog.split(/^## /m).find((part) => part.startsWith(`${version}\n`)) ?? '';
  // Each top-level bullet with its wrapped lines (not its sub-bullets).
  const bullets = [];
  for (const line of section.split('\n')) {
    if (line.startsWith('- ')) bullets.push(line.slice(2));
    else if (bullets.length && /^ {2}\S/.test(line) && !/^ {2}- /.test(line))
      bullets[bullets.length - 1] += ` ${line.trim()}`;
    else if (!line.startsWith(' ')) bullets.push(null);
  }
  const notes = bullets
    .filter(Boolean)
    // The first sentence of each change, without Markdown, cut at 120 characters.
    .map((line) => line.replace(/[`*]/g, '').trim())
    .map((line) => /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line)
    .map((line) => (line.length > 120 ? `${line.slice(0, 117)}...` : line));
  if (!api || !oldestApi) throw new Error('Could not read TEAM_API from packages/protocol.');
  return { version, api, oldestApi, notes };
}
function pack() {
  const dirty = out('git', ['status', '--porcelain']);
  if (dirty && !flag('allow-dirty'))
    throw new Error('Commit your changes first (or pass --allow-dirty for a local test build).');
  const version = JSON.parse(readFileSync(join(root, 'apps/mypi/package.json'), 'utf8')).version;
  const commit = out('git', ['rev-parse', 'HEAD']);
  // A clean build of a tagged release gets the plain name the install docs use.
  const tagged =
    !dirty && out('git', ['tag', '--points-at', 'HEAD']).split('\n').includes(`v${version}`);
  const platform = releasePlatform();
  const name = tagged
    ? `mypi-${version}-${platform}`
    : `mypi-${version}-${commit.slice(0, 12)}${dirty ? '-dirty' : ''}-${platform}`;
  sh('pnpm', ['build']);
  const stage = mkdtempSync(join(tmpdir(), 'mypi-pack-'));
  try {
    const top = join(stage, 'mypi');
    sh('pnpm', ['--filter', '@mypi/app', 'deploy', '--prod', '--legacy', join(top, 'app')]);
    // pnpm's notes on how it installed name this machine's package store, and it links the app
    // itself back to this checkout (a link that points outside the archive): both go.
    rmSync(join(top, 'app', 'node_modules', '.modules.yaml'), { force: true });
    for (const link of links(top))
      if (!resolve(dirname(link), readlinkSync(link)).startsWith(`${top}/`)) rmSync(link);
    mkdirSync(join(top, 'bin'), { recursive: true });
    // The launcher install.sh writes names the Node (MYPI_NODE_BIN); `node` on PATH otherwise.
    writeFileSync(
      join(top, 'bin', 'mypi'),
      '#!/bin/sh\nexec "${MYPI_NODE_BIN:-node}" "$(dirname "$0")/../app/dist/main.js" "$@"\n',
    );
    chmodSync(join(top, 'bin', 'mypi'), 0o755);
    const pi = JSON.parse(
      readFileSync(
        join(top, 'app/node_modules/@earendil-works/pi-coding-agent/package.json'),
        'utf8',
      ),
    ).version;
    writeFileSync(
      join(top, 'release.json'),
      `${JSON.stringify({ version, commit, dirty: Boolean(dirty), pi, node: nodePin(), builtWith: process.versions.node, built: new Date().toISOString() }, null, 2)}\n`,
    );
    mkdirSync(join(root, '.local', 'releases'), { recursive: true });
    const archive = join(root, '.local', 'releases', `${name}.tar.gz`);
    sh('tar', packArgs(tarFlavor(), archive, stage, 'mypi'), { env: packEnv() });
    writeFileSync(`${archive}.sha256`, `${sha256(archive)}  ${basename(archive)}\n`);
    copyFileSync(
      join(root, 'scripts', 'install.sh'),
      join(root, '.local', 'releases', 'install.sh'),
    );
    console.log(`Packed ${archive}`);
    // What publish-download signs into latest.json: the version, the sync API range, the notes.
    writeFileSync(
      join(root, '.local', 'releases', 'release.json'),
      `${JSON.stringify(releaseInfo(version), null, 2)}\n`,
    );
    return archive;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
/** Whether any of `needles` appears in the unpacked content of a .tar.gz (read as a stream). */
async function mentions(archive, needles) {
  const longest = Math.max(...needles.map((n) => Buffer.byteLength(n)));
  let tail = Buffer.alloc(0);
  const found = new Set();
  for await (const chunk of createReadStream(archive).pipe(createGunzip())) {
    const window = Buffer.concat([tail, chunk]);
    for (const needle of needles) if (window.includes(needle)) found.add(needle);
    tail = window.subarray(Math.max(0, window.length - longest + 1));
  }
  return [...found];
}
/** Load what MyPi needs that is built for one machine: onnxruntime and sharp (search by meaning) and Pi's terminal helper. */
const NATIVE_PROBE = `
const { createRequire } = require('node:module');
const { existsSync, realpathSync } = require('node:fs');
const { dirname, join } = require('node:path');
const app = process.argv[2];
// From each package's real folder: pnpm keeps a package's dependencies next to it.
const memory = createRequire(realpathSync(join(app, 'node_modules/@mypi/memory/package.json')));
const transformers = createRequire(realpathSync(memory.resolve('@huggingface/transformers')));
transformers('onnxruntime-node');
const sharp = transformers('sharp');
// pnpm puts pi-tui next to Pi's own folder.
const pi = realpathSync(join(app, 'node_modules/@earendil-works/pi-coding-agent'));
const tui = join(dirname(pi), 'pi-tui/native', process.platform, 'prebuilds', process.platform + '-' + process.arch, process.platform + '-platform.node');
if (existsSync(tui)) require(tui);
else if (process.platform === 'darwin') throw new Error('No terminal helper for ' + process.arch + ' in pi-tui.');
sharp({ create: { width: 1, height: 1, channels: 3, background: '#000' } })
  .png()
  .toBuffer()
  .then((png) => console.log('native ok ' + png.length));
`;
async function verify(archive) {
  const expected = readFileSync(`${archive}.sha256`, 'utf8').split(/\s+/)[0];
  if (sha256(archive) !== expected) throw new Error('Checksum mismatch.');
  // A public file: no owner names or ids, extended attributes or ._ files, and nothing that names
  // the machine that built it.
  const problems = tarProblems(await tarEntries(archive));
  if (problems.length)
    throw new Error(`The archive is not clean:\n  ${problems.slice(0, 10).join('\n  ')}`);
  const leaks = await mentions(
    archive,
    [homedir(), root].filter((path) => path.length > 6),
  );
  if (leaks.length) throw new Error(`The archive mentions this machine: ${leaks.join(', ')}.`);
  const node = resolve(flag('node') ? value('node') : process.execPath);
  const nodeVersion = out(node, ['-p', 'process.versions.node']);
  if (flag('strict-node') && nodeVersion !== nodePin())
    throw new Error(
      `Verify with Node ${nodePin()} (scripts/install.sh pins it), not ${nodeVersion}.`,
    );
  const dir = mkdtempSync(join(tmpdir(), 'mypi verify '));
  try {
    sh('tar', ['-xzf', archive, '-C', dir]);
    const top = join(dir, 'mypi');
    const required = [
      'bin/mypi',
      'app/dist/main.js',
      'app/dist/index.js',
      'app/node_modules/@mypi/mcp/dist/hook.js',
      'app/node_modules/@mypi/research/dist/prompts/setup.md',
      'app/node_modules/@mypi/extension/dist/index.js',
      'app/node_modules/@mypi/memory/dist/embed-worker.js',
      'app/node_modules/@mypi/memory/dist/prompts/extract.md',
      'app/node_modules/@mypi/research/dist/prompts/experiment.md',
      'app/node_modules/@earendil-works/pi-coding-agent/package.json',
      'app/node_modules/@mypi/team/dist/index.js',
      'app/node_modules/@mypi/remote/dist/index.js',
    ];
    for (const file of required)
      if (!existsSync(join(top, file))) throw new Error(`Archive is missing ${file}.`);
    // @mypi/protocol is a dependency of @mypi/shared, not of the app, so pnpm links it next to
    // shared's real folder instead of into app/node_modules.
    const shared = realpathSync(join(top, 'app/node_modules/@mypi/shared'));
    if (!existsSync(join(dirname(shared), 'protocol/dist/index.js')))
      throw new Error('Archive is missing @mypi/protocol (a dependency of @mypi/shared).');
    if (
      existsSync(join(root, 'apps/web/package.json')) &&
      !existsSync(join(top, 'app/node_modules/@mypi/web/dist/index.html'))
    )
      throw new Error('Archive is missing the web UI.');
    const probe = join(dir, 'probe.cjs');
    writeFileSync(probe, NATIVE_PROBE);
    const loaded = spawnSync(node, [probe, join(top, 'app')], {
      encoding: 'utf8',
      timeout: 120_000,
    });
    if (loaded.status !== 0 || !loaded.stdout.includes('native ok'))
      throw new Error(`The native modules do not load: ${loaded.stderr || loaded.stdout}`);
    const home = join(dir, 'home');
    mkdirSync(home);
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      MYPI_CONFIG_DIR: join(home, 'config'),
      MYPI_DATA_DIR: join(home, 'data'),
      XDG_RUNTIME_DIR: join(dir, 'run'),
      MYPI_NODE_BIN: node,
      MYPI_CLOUD_URL: '',
      MYPI_TEAM_KEYRING: 'off',
      MYPI_DESKTOP_ALERTS: 'off',
    };
    mkdirSync(env.XDG_RUNTIME_DIR);
    const run = (...cmd) => {
      const result = spawnSync(join(top, 'bin', 'mypi'), cmd, {
        env,
        cwd: home,
        encoding: 'utf8',
        timeout: 60_000,
      });
      if (result.status !== 0)
        throw new Error(`mypi ${cmd.join(' ')} failed: ${result.stderr || result.stdout}`);
      return result.stdout;
    };
    if (!run('--version').startsWith('mypi ')) throw new Error('--version output is wrong.');
    run('remember', 'Release smoke test note about pnpm');
    if (!run('help', 'all').includes('install SOURCE')) throw new Error('help all is incomplete.');
    if (!run('list').includes('No packages')) throw new Error('mypi list failed.');
    if (!run('recall', 'pnpm').includes('Release smoke test'))
      throw new Error('recall did not find the saved note.');
    if (!run('team', 'status').includes('Not in a team')) throw new Error('team status failed.');
    run('daemon', 'stop');
    console.log(
      `Verified ${basename(archive)} on Node ${nodeVersion}: clean, files present, native modules load, setup/remember/recall work from a path with spaces.`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/**
 * Install a build to try in a home of its own: its own memory, background service and Pi
 * settings. Nothing it does reaches the installed `mypi` or its memory.
 */
function installNext(archive) {
  const home = join(root, '.local', 'next-home');
  mkdirSync(home, { recursive: true });
  // This Node: the trial needs no download of MyPi's own.
  const env = { ...process.env, HOME: home, MYPI_NODE: process.execPath };
  for (const key of Object.keys(env))
    if (/^(XDG_|MYPI_(CONFIG|DATA)_DIR|MYPI_CONTEXT|PI_CODING_AGENT_DIR)/.test(key))
      delete env[key];
  sh('sh', [join(root, 'scripts', 'install.sh'), archive], { env });
  const wrapper = join(root, '.local', 'mypi-next');
  writeFileSync(
    wrapper,
    `#!/bin/sh\n# A trial build in a home of its own (pnpm release:next).\nexec env -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME -u MYPI_CONFIG_DIR -u MYPI_DATA_DIR -u MYPI_CONTEXT -u PI_CODING_AGENT_DIR HOME="${home}" "${join(home, '.local', 'bin', 'mypi')}" "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  console.log(`Try it: ${wrapper} doctor   (its own memory and settings, in ${home})`);
}
try {
  if (command === 'pack') pack();
  else if (command === 'verify') await verify(resolve(value('archive')));
  else if (command === 'next') {
    const archive = pack();
    await verify(archive);
    installNext(archive);
  } else throw new Error(`Unknown command ${command}.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
