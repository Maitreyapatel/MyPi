// Build, verify and (optionally) install a MyPi release archive for this machine's platform
// (mypi-<version>-<os>-<arch>.tar.gz; see release-platform.mjs).
//   node scripts/release.mjs pack [--allow-dirty]
//   node scripts/release.mjs verify --archive FILE
//   node scripts/release.mjs next [--allow-dirty]     pack + verify + install in .local/next-home
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, basename } from 'node:path';
import { releasePlatform } from './release-platform.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const [command = 'pack', ...args] = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => args[args.indexOf(`--${name}`) + 1];
const sh = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', ...options });
const out = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', ...options }).trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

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
    mkdirSync(join(top, 'bin'), { recursive: true });
    writeFileSync(
      join(top, 'bin', 'mypi'),
      '#!/bin/sh\nexec node "$(dirname "$0")/../app/dist/main.js" "$@"\n',
    );
    chmodSync(join(top, 'bin', 'mypi'), 0o755);
    writeFileSync(
      join(top, 'release.json'),
      `${JSON.stringify({ version, commit, dirty: Boolean(dirty), pi: '1.3.0', node: '24.22.0', built: new Date().toISOString() }, null, 2)}\n`,
    );
    mkdirSync(join(root, '.local', 'releases'), { recursive: true });
    const archive = join(root, '.local', 'releases', `${name}.tar.gz`);
    sh('tar', ['-czf', archive, '-C', stage, 'mypi']);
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
function verify(archive) {
  const expected = readFileSync(`${archive}.sha256`, 'utf8').split(/\s+/)[0];
  if (sha256(archive) !== expected) throw new Error('Checksum mismatch.');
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
    const home = join(dir, 'home');
    mkdirSync(home);
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      MYPI_CONFIG_DIR: join(home, 'config'),
      MYPI_DATA_DIR: join(home, 'data'),
      XDG_RUNTIME_DIR: join(dir, 'run'),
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
      `Verified ${basename(archive)}: files present, setup/remember/recall work from a path with spaces.`,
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
  const env = { ...process.env, HOME: home };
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
  else if (command === 'verify') verify(resolve(value('archive')));
  else if (command === 'next') {
    const archive = pack();
    verify(archive);
    installNext(archive);
  } else throw new Error(`Unknown command ${command}.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
