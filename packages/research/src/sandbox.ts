import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  agentHomes,
  isPrivateFolder,
  mypiPaths,
  piAgentDir,
  sha256,
  shortPrivateRoot,
} from '@mypi/shared';
import { runOnHost, type Host } from './hosts.js';
import { topText } from './inside.js';
import { run, wholePaths, type RunOptions, type RunResult } from './process.js';

export type Isolation = 'bwrap' | 'worktree';
export interface SandboxConfig {
  isolation: Isolation;
  worktree: string;
  /** Absolute paths inside the worktree that must stay read-only. */
  readOnly: string[];
  data: string[];
  /** Folders put first on PATH (relative to the worktree or absolute). */
  path?: string[] | undefined;
  network: boolean;
  /** Writable cache mounted at $HOME/.cache. */
  cache: string;
  /** Extra private paths that must never be visible (vault, MyPi data/config). */
  protect: string[];
  gitCommonDir?: string | undefined;
  /**
   * The person's own folder of the project: what the top-level links lead to that they made themselves (a
   * toolchain, a dataset) stays readable. A link that is committed opens nothing (0.35): any teammate can
   * write it. Nor does one that is only in the copy: a command could have made it a moment ago. Left out for
   * someone else's commit, a pull request's (0.33) or a request's (0.35).
   */
  linksOf?: string | undefined;
  /**
   * Someone else's commit (0.33): only the exact folders on PATH (a `bin` folder's parent) and
   * the named toolchains are mounted, never a whole folder of the home. A home folder too big
   * to look through for secret files stops the command.
   */
  foreign?: boolean | undefined;
  /** Run commands on this machine over ssh instead of here. */
  host?: Host | undefined;
  /** CUDA_VISIBLE_DEVICES for this lane on that host. */
  gpu?: string | undefined;
}
const BWRAP = '/usr/bin/bwrap';
/** bubblewrap is a Linux tool. macOS has no experiment sandbox: runs there use git worktrees only. */
export const sandboxSupported = (platform: NodeJS.Platform = process.platform) =>
  platform !== 'darwin';
let available: boolean | undefined;
/** True when bubblewrap exists and can create a user namespace here. */
export function bwrapAvailable(): boolean {
  if (available !== undefined) return available;
  if (!sandboxSupported()) return (available = false);
  try {
    execFileSync(BWRAP, ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-all', 'true'], {
      stdio: 'ignore',
      timeout: 5000,
    });
    available = true;
  } catch {
    available = false;
  }
  return available;
}
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};
const inside = (path: string, root: string) =>
  path === root || path.startsWith(root === sep ? sep : root + sep);
/** The running system: its programs' sockets, their memory, the devices. */
const LIVE = ['/run', '/var/run', '/proc', '/sys', '/dev'];
/** What every program shares, as a whole. A folder in it is a folder like any other. */
const SHARED = [sep, '/tmp', '/var/tmp'];
/** Where some systems put a removable drive. */
const DRIVE = /^\/run\/media\/[^/]+\/[^/]+/;
/**
 * Whether a run never opens this folder or file, whatever a link or a spec says (0.35): a teammate may have
 * committed either. That is the whole disk, the home or what holds it, the running system, and all that
 * holds or lies in what is protected. `path`: a real path.
 */
export function neverOpened(
  path: string,
  home = process.env.HOME ?? homedir(),
  protect: string[] = protectedPaths(home),
): boolean {
  if (SHARED.includes(path) || (LIVE.some((live) => inside(path, live)) && !DRIVE.test(path)))
    return true;
  if (protect.some((p) => inside(path, p))) return true;
  return [real(home), ...LIVE, ...protect].some((kept) => inside(kept, path));
}
/**
 * What a link at the top of a project, or of a folder in it, leads to outside of the project. Null: it stays
 * in the project, where a committed link may be next on the way; a run never opens the place; or it is gone.
 */
export function behindLink(
  repo: string,
  name: string,
  home = process.env.HOME ?? homedir(),
  protect: string[] = protectedPaths(home),
): string | null {
  const project = real(repo);
  const link = join(project, name);
  const next = resolve(dirname(link), readlinkSync(link));
  // As it is written, and as it is: another name of the project's folder may lead there too.
  if ([next, real(dirname(next))].some((at) => inside(at, project))) return null;
  const target = real(next);
  const open = existsSync(target) && !inside(target, project);
  return open && !neverOpened(target, home, protect) ? target : null;
}
/**
 * The links at the top of a person's folder: those they made themselves, and those git tracks, which anyone
 * who commits to the project can write. When git cannot say, all are taken for tracked.
 */
export function topLinks(repo: string): { own: string[]; tracked: string[] } {
  const links = readdirSync(repo, { withFileTypes: true })
    .filter((entry) => entry.isSymbolicLink())
    .map((entry) => entry.name);
  if (!links.length) return { own: [], tracked: [] };
  try {
    const known = execFileSync('git', ['--literal-pathspecs', 'ls-files', '-z', '--', ...links], {
      cwd: repo,
      env: wholePaths(process.env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 20_000,
      maxBuffer: 256 * 1024 * 1024,
    });
    const tracked = new Set(known.split('\0'));
    return {
      own: links.filter((name) => !tracked.has(name)),
      tracked: links.filter((name) => tracked.has(name)),
    };
  } catch {
    return { own: [], tracked: links };
  }
}
/**
 * Credentials hidden inside any folder bound into the sandbox: a linked toolchain, and since 0.32
 * the toolchain folders in the home, such as cargo's `credentials.toml`.
 */
const SECRETS = [
  'docker-config',
  '.docker',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.netrc',
  '.npmrc',
  '.git-credentials',
  '.pypirc',
  'credentials.toml',
  'credentials',
  '.yarnrc.yml',
  'bunfig.toml',
  'pip.conf',
  'auth.json',
];
/**
 * Folders never mounted, in a run or a repeat: keys, sign-ins, and since 0.33 the agents' own
 * folders (Claude Code's, Codex's, Pi's) and MyPi's, wherever their settings put them.
 */
export function protectedPaths(
  home = process.env.HOME ?? homedir(),
  extra: string[] = [],
): string[] {
  const env = { ...process.env, HOME: home };
  const agents = Object.values(agentHomes(env)).flatMap((agent) => [agent.home, agent.config]);
  const mypi = mypiPaths(env);
  const names = [
    '.ssh',
    '.gnupg',
    '.config',
    '.local/share',
    '.pi',
    '.claude',
    '.claude.json',
    '.codex',
    '.aws',
    '.azure',
    '.kube',
    '.docker',
    '.netrc',
    '.git-credentials',
    '.npmrc',
    '.pypirc',
    '.password-store',
    '.mozilla',
  ];
  return [
    ...names.map((n) => join(home, n)),
    ...agents,
    piAgentDir(env),
    mypi.config,
    mypi.data,
    ...extra,
  ].map(real);
}
/**
 * Toolchain folders under $HOME, read-only in a run when they exist: conda, rustup and cargo,
 * pyenv, nvm, user bins, and since 0.32 uv's Pythons, mise, Volta, fnm, Bun, Deno, asdf, pnpm,
 * rbenv, SDKMAN and Go's own folder.
 */
const TOOLCHAINS = [
  '.conda',
  '.cargo',
  '.rustup',
  '.pyenv',
  '.nvm',
  '.local/lib',
  '.local/bin',
  'miniconda3',
  'anaconda3',
  '.local/share/uv',
  '.local/share/mise',
  '.volta',
  '.fnm',
  '.local/share/fnm',
  '.bun',
  '.deno',
  '.asdf',
  '.local/share/pnpm',
  '.rbenv',
  '.sdkman',
  'go',
];
/**
 * Toolchain directories under $HOME that commands need: those on PATH, and TOOLCHAINS. In a run,
 * a PATH folder brings the home folder it is in (`~/work` for `~/work/tools/bin`). For a pull
 * request's copy (`foreign`), only that folder itself, or a `bin` folder's parent (0.33).
 */
export function toolchainDirs(
  home = process.env.HOME ?? homedir(),
  path = process.env.PATH ?? '',
  protect: string[] = [],
  foreign = false,
): string[] {
  const homeReal = real(home);
  // A toolchain named above may sit in ~/.local/share, which is hidden as a whole.
  const shared = real(join(homeReal, '.local', 'share'));
  const found = new Set<string>();
  const add = (dir: string, named = false) => {
    if (!existsSync(dir)) return false;
    const resolved = real(dir);
    if (!inside(resolved, homeReal) || resolved === homeReal) return false;
    if (
      protect.some((p) => inside(p, resolved) || (inside(resolved, p) && !(named && p === shared)))
    )
      return false;
    found.add(resolved);
    return true;
  };
  for (const entry of [...path.split(':'), dirname(process.execPath)]) {
    const resolved = real(entry);
    if (!inside(resolved, homeReal)) continue;
    if (foreign) {
      const parent = /^\.?bin$/.test(basename(resolved)) ? dirname(resolved) : null;
      if (!(parent && add(parent))) add(resolved);
      continue;
    }
    const parts = relative(homeReal, resolved).split(sep);
    add(join(homeReal, ...(parts[0] === '.local' ? parts.slice(0, 2) : parts.slice(0, 1))));
  }
  for (const name of TOOLCHAINS) add(join(homeReal, name), true);
  // A folder inside another is mounted with it. Mounted again, it would show what was hidden.
  const dirs = [...found].sort();
  return dirs.filter((dir) => !dirs.some((other) => other !== dir && inside(dir, other)));
}
/** System folders a run reads: the system's own, and the Nix store and Homebrew on Linux. */
const SYSTEM = [
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/etc',
  '/opt',
  '/snap',
  '/nix',
  '/home/linuxbrew',
];
export const systemDirs = (exists: (path: string) => boolean = existsSync) => SYSTEM.filter(exists);
/**
 * A run's PATH, each absolute folder by its real path. A link outside what the sandbox mounts
 * (fnm's in /run, `~/.nix-profile`) is missing there, but the toolchain it leads to is mounted.
 */
export const realPathList = (path = '') =>
  path
    .split(':')
    .map((entry) => (entry.startsWith('/') && existsSync(entry) ? real(entry) : entry))
    .join(':');
/**
 * PATH with MyPi's own Node folder last, unless it is on it already: someone whose only Node is
 * MyPi's runtime still has `node` in a run. Their own tools come first and win.
 */
export function withOwnNode(path = '', own = dirname(process.execPath)): string {
  const entries = path.split(':').filter(Boolean);
  return entries.includes(own) ? path : [...entries, own].join(':');
}
/** Environment for experiment commands: no tokens, keys or agent sockets. */
export function sandboxEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: withOwnNode(process.env.PATH),
    HOME: home,
    // macOS has no C.UTF-8 locale.
    LANG: process.env.LANG ?? (process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'),
    TERM: 'dumb',
    PYTHONUNBUFFERED: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  };
  for (const [key, value] of Object.entries(process.env))
    if (
      /^(CONDA_|CUDA_|LC_|USER$|LOGNAME$|TZ$|VIRTUAL_ENV$)/.test(key) &&
      !/TOKEN|KEY|SECRET|PASSWORD/i.test(key)
    )
      env[key] = value;
  return env;
}
/**
 * Files that hold secrets, hidden at any depth in a home folder a run or a repeat sees (0.33):
 * `.env*`, npm's and pip's settings, `.netrc`, `credentials*`, keys (`id_*`, `*.key`, `*.pem`).
 */
const SECRET_FILE = new RegExp(
  `^(?:${[
    '\\.env.*',
    '\\.?npmrc',
    '[._]netrc',
    '\\.pypirc',
    '\\.git-credentials',
    '\\.pgpass',
    '\\.my\\.cnf',
    '\\.yarnrc\\.yml',
    'bunfig\\.toml',
    'pip\\.conf',
    'auth\\.json',
    '\\.?credentials.*',
    'id_.+',
    '.+\\.(?:key|p12|pfx|jks|keystore)',
  ].join('|')})$`,
  'i',
);
/** Folders of keys and sign-ins, hidden whole at any depth. */
const SECRET_DIRS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  'docker-config',
  '.azure',
]);
/** Code is no secret: `credentials.py` in an SDK, `id_map.js`. Never for `.env*`. */
const CODE =
  /\.(?:c|cc|cpp|cs|go|h|hpp|java|jsx?|cjs|mjs|kt|lua|php|pl|pm|pyc?|pyi|rb|rs|scala|swift|tsx?|cts|mts)$/i;
/** A certificate is public: `cacert.pem`, `ca-bundle.pem`, `fullchain.pem`. A key never is. */
const CERTIFICATE = /cert|bundle|chain|root|(?:^|[-_.])ca(?:[-_.]|$)/i;
export function secretName(name: string): boolean {
  if (/\.pem$/i.test(name)) return /key|priv|secret/i.test(name) || !CERTIFICATE.test(name);
  if (!SECRET_FILE.test(name)) return false;
  return /^\.env/i.test(name) || !CODE.test(name);
}
/** Whether a path in a repository looks like a secret: by the file's name, or a folder it is in. */
export function secretPath(path: string): boolean {
  const folders = path.split('/');
  const name = folders.pop()!;
  return secretName(name) || SECRET_DIRS.has(name) || folders.some((dir) => SECRET_DIRS.has(dir));
}
/** Not looked through for secrets: installed packages and history, often very large. */
const SKIPPED = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '__pycache__',
  'site-packages',
  'dist-packages',
]);
/** The most entries looked at in one folder. Past it, a pull request's copy does not run. */
export const SECRET_SCAN_LIMIT = 500_000;
const SCAN_MS = 5 * 60_000;
export interface SecretScan {
  at: number;
  files: string[];
  dirs: string[];
  /** Folders with a socket in them. */
  live: string[];
  /** Every entry was looked at. */
  whole: boolean;
}
const scans = new Map<string, SecretScan>();
/**
 * The secret files and folders at any depth in `root`, and the folders with a socket in them, without
 * following links out of it. A link named like a secret is hidden at its target, when that is in `root`
 * too. Kept 5 minutes.
 */
export function secretsIn(
  root: string,
  skip: string[] = [],
  limit = SECRET_SCAN_LIMIT,
): SecretScan {
  const known = scans.get(root);
  if (known && Date.now() - known.at < SCAN_MS && known.whole) return known;
  const scan: SecretScan = { at: Date.now(), files: [], dirs: [], live: [], whole: true };
  const hideAt = (path: string) => {
    const target = real(path);
    if (!inside(target, root) || !existsSync(target)) return;
    (statSync(target).isDirectory() ? scan.dirs : scan.files).push(target);
  };
  const stack = [root];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > limit) {
        scan.whole = false;
        stack.length = 0;
        break;
      }
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SECRET_DIRS.has(entry.name)) scan.dirs.push(path);
        else if (!SKIPPED.has(entry.name) && !skip.includes(path)) stack.push(path);
      } else if (entry.isSymbolicLink()) {
        if (SECRET_DIRS.has(entry.name) || secretName(entry.name)) hideAt(path);
      } else if (entry.isSocket()) scan.live.push(dir);
      else if (entry.isFile() && secretName(entry.name)) scan.files.push(path);
    }
  }
  if (scans.size >= 256) scans.clear();
  scans.set(root, scan);
  return scan;
}
/** Settings of git that sign in: a password in an address, a header, a helper with its own words. */
const SIGNED_IN = /:\/\/[^\s/@]+@|extraheader|password|token/i;
/**
 * The repository's git settings without those that sign in, as a file of its own, or null when it has none
 * of these. git needs the rest to read the repository.
 */
function plainSettings(common: string): string | null {
  const text = topText(common, 'config');
  if (!SIGNED_IN.test(text)) return null;
  const plain = text
    .split('\n')
    .filter((line) => !SIGNED_IN.test(line))
    .join('\n');
  const dir = join(shortPrivateRoot(), 'git');
  if (!isPrivateFolder(dir)) throw new Error(`${dir} is not private to you.`);
  const file = join(dir, sha256(plain).slice(0, 32));
  writeFileSync(file, plain, { mode: 0o600 });
  return file;
}
/** Where running programs listen now, as Linux lists them, each socket by its real path. */
function sockets(): string[] {
  try {
    const paths = readFileSync('/proc/net/unix', 'utf8').matchAll(/^(?:\S+\s+){7}(\/.+)$/gm);
    return [
      ...new Set([...paths].map((found) => join(real(dirname(found[1]!)), basename(found[1]!)))),
    ];
  } catch {
    return [];
  }
}
/** What is in a folder: nothing when it is not this person's to read. */
function entriesOf(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}
/** The folders in one, itself among them, where there is a socket: down to `depth` more. */
function withSockets(dir: string, depth = 2): string[] {
  const entries = entriesOf(dir);
  return [
    ...(entries.some((entry) => entry.isSocket()) ? [dir] : []),
    ...(depth
      ? entries
          .slice(0, 2000)
          .flatMap((entry) =>
            entry.isDirectory() ? withSockets(join(dir, entry.name), depth - 1) : [],
          )
      : []),
  ];
}
/** Nix builds and fetches for whoever reaches its service here, also before anyone asked it anything. */
const NIX_SERVICE = '/nix/var/nix/daemon-socket';
/** The most that is opened one by one beside sockets: bubblewrap takes 9,000 words in all. */
const BESIDE = 1500;
/** bubblewrap arguments: system read-only, $HOME hidden, toolchains read-only, only the worktree writable. */
export function bwrapArgs(
  config: SandboxConfig,
  home = process.env.HOME ?? homedir(),
  /** The system's own folders. Tests name others. */
  system = systemDirs(),
): string[] {
  const protect = protectedPaths(home, config.protect);
  const args = [
    '--unshare-all',
    ...(config.network ? ['--share-net'] : []),
    '--die-with-parent',
    '--new-session',
  ];
  const listening = sockets();
  let room = BESIDE;
  /**
   * Open a folder read-only, without the sockets in it: whoever reaches one can talk to its program, also
   * where nothing can be written. A folder that has one is made anew from what is beside it, or stands empty
   * when that is very much. `found`: such folders that are known already.
   */
  const open = (dir: string, found: string[] = []) => {
    args.push('--ro-bind', dir, dir);
    const at = real(dir);
    const live = [
      ...found.map((folder) => real(folder)),
      ...listening.filter((path) => inside(path, at)).map((path) => dirname(path)),
      ...(inside(NIX_SERVICE, at) ? [NIX_SERVICE] : []),
    ].filter((folder) => existsSync(folder));
    // By their names, the outer folder before one in it.
    for (const folder of [...new Set(live)].sort()) {
      const place = join(dir, relative(at, folder));
      args.push('--tmpfs', place);
      const beside = entriesOf(folder);
      if (beside.length > room) continue;
      room -= beside.length;
      for (const entry of beside) {
        const path = join(folder, entry.name);
        if (entry.isSymbolicLink())
          args.push('--symlink', readlinkSync(path), join(place, entry.name));
        else if (entry.isDirectory() || entry.isFile())
          args.push('--ro-bind', path, join(place, entry.name));
      }
    }
  };
  for (const path of system) open(path);
  // /etc/resolv.conf often points into /run (systemd-resolved): without it no name resolves. The file
  // alone: what is beside it are sockets of the running system, and its folder may be /run itself (0.35).
  const resolv = real('/etc/resolv.conf');
  if (config.network && !inside(resolv, '/etc')) args.push('--ro-bind-try', resolv, resolv);
  args.push('--ro-bind-try', '/sys', '/sys', '--proc', '/proc', '--dev', '/dev');
  for (const name of existsSync('/dev')
    ? readdirSync('/dev').filter((n) => n.startsWith('nvidia'))
    : [])
    args.push('--dev-bind-try', `/dev/${name}`, `/dev/${name}`);
  // Bound after a folder, a credential file inside it is replaced by an empty one. Each time the
  // folder is bound: a later bind of it shows again what an earlier one hid.
  let hidden = new Set<string>();
  const hide = (dir: string) => {
    hidden = new Set();
    for (const secret of SECRETS.map((name) => join(dir, name)).filter((p) => existsSync(p))) {
      hidden.add(secret);
      args.push(
        ...(statSync(secret).isDirectory()
          ? ['--tmpfs', secret]
          : ['--ro-bind', '/dev/null', secret]),
      );
    }
  };
  const homeReal = real(home);
  const worktree = real(config.worktree);
  // In a folder of the home, at any depth (0.33). The copy itself and its cache are its own.
  const skipped = [worktree, real(config.cache)];
  const hideDeep = (dir: string) => {
    const scan = secretsIn(dir, skipped);
    if (!scan.whole && config.foreign)
      throw new Error(
        `MyPi could not look through ${dir} for secret files: it holds more than ${SECRET_SCAN_LIMIT} entries.`,
      );
    // Kept from an earlier look: one gone since has no place to hide over.
    for (const file of scan.files.filter((f) => !hidden.has(f) && existsSync(f))) {
      hidden.add(file);
      args.push('--ro-bind', '/dev/null', file);
    }
    for (const folder of scan.dirs.filter((f) => !hidden.has(f) && existsSync(f))) {
      hidden.add(folder);
      args.push('--tmpfs', folder);
    }
  };
  args.push('--tmpfs', '/tmp', '--tmpfs', home);
  for (const dir of toolchainDirs(home, process.env.PATH, protect, config.foreign === true)) {
    open(dir, secretsIn(dir, skipped).live);
    hide(dir);
    hideDeep(dir);
  }
  mkdirSync(config.cache, { recursive: true, mode: 0o700 });
  args.push('--bind', config.cache, join(home, '.cache'));
  args.push('--bind', worktree, worktree);
  if (config.gitCommonDir && existsSync(config.gitCommonDir)) {
    const common = real(config.gitCommonDir);
    args.push('--ro-bind', common, common);
    // The address of a remote may hold a password.
    const plain = config.foreign ? plainSettings(common) : null;
    if (plain) args.push('--ro-bind', plain, join(common, 'config'));
  }
  // A link among them could lead out of the copy: what it names is not opened by it (0.35).
  for (const file of config.readOnly) {
    const at = real(file);
    if (existsSync(at) && inside(at, worktree)) args.push('--ro-bind', at, at);
  }
  // It names the repository, and git on this computer goes by it. A command that could write it would
  // choose which programs git starts, outside of here (0.35).
  const link = join(worktree, '.git');
  if (existsSync(link) && real(link) === link) args.push('--ro-bind', link, link);
  const ro = (dir: string) => {
    // Not there, or not this person's to read.
    if (!existsSync(dir) || neverOpened(dir, home, protect)) return;
    const stat = statSync(dir);
    if (!stat.isDirectory() && !stat.isFile()) return;
    if (!stat.isDirectory()) return void args.push('--ro-bind', dir, dir);
    open(dir, withSockets(dir));
    hide(dir);
    if (inside(dir, homeReal)) hideDeep(dir);
  };
  for (const dir of config.data) ro(real(dir));
  // Links the person made at the top of their folder (to a toolchain, a dataset) stay readable.
  if (config.linksOf)
    for (const name of topLinks(config.linksOf).own) {
      const target = behindLink(config.linksOf, name, home, protect);
      if (target) ro(target);
    }
  for (const entry of (config.path ?? []).filter((p) => p.startsWith('/')).map(real))
    ro(/^\.?bin$/.test(basename(entry)) ? dirname(entry) : entry);
  args.push('--chdir', worktree);
  return args;
}
/** Run a shell command for an experiment, sandboxed when configured. */
export function runIsolated(
  config: SandboxConfig,
  command: string,
  options: Omit<RunOptions, 'cwd' | 'env'> = {},
): Promise<RunResult> {
  // Check before bwrapArgs creates the cache or remote execution syncs files.
  if (options.signal?.aborted) return Promise.reject(options.signal.reason);
  if (config.host)
    return runOnHost(config.host, config.worktree, command, {
      ...options,
      ...(config.gpu !== undefined ? { gpu: config.gpu } : {}),
    });
  const home = process.env.HOME ?? homedir();
  const env = sandboxEnv(home);
  // An absolute folder is mounted at its real path (bwrapArgs), so PATH names that, not a link to it.
  if (config.path?.length)
    env.PATH = [
      ...config.path.map((p) => (p.startsWith('/') ? real(p) : resolve(real(config.worktree), p))),
      env.PATH,
    ].join(':');
  if (config.isolation === 'bwrap')
    return run(BWRAP, [...bwrapArgs(config, home), '--', '/bin/bash', '-c', command], {
      ...options,
      env: { ...env, PATH: realPathList(env.PATH) },
    });
  return run('/bin/bash', ['-c', command], { ...options, env, cwd: config.worktree });
}
