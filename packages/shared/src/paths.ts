import { lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface Paths {
  config: string;
  data: string;
}
/** MyPi's config and data roots. Overridable for tests and side-by-side installs. */
export function mypiPaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.HOME ?? homedir();
  return {
    config: resolve(
      env.MYPI_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'mypi'),
    ),
    data: resolve(
      env.MYPI_DATA_DIR ?? join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'mypi'),
    ),
  };
}
/** The name MyPi was started as (`mypi`, or `mypi-next` for a side-by-side install). */
export const commandName = (env: NodeJS.ProcessEnv = process.env) =>
  env.MYPI_COMMAND_NAME ?? 'mypi';
/**
 * Pi's own folder (logins, models, settings, packages), shared with plain `pi`: the same rule as
 * Pi's getAgentDir(): PI_CODING_AGENT_DIR, else ~/.pi/agent.
 */
export function piAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME ?? homedir();
  const raw = env.PI_CODING_AGENT_DIR;
  if (!raw) return join(home, '.pi', 'agent');
  return resolve(raw === '~' ? home : raw.startsWith('~/') ? join(home, raw.slice(2)) : raw);
}
export interface ContextDirs {
  root: string;
  agent: string;
  sessions: string;
  state: string;
  research: string;
  worktrees: string;
  socket: string;
}
/**
 * A short folder for Unix sockets, private to this user: `/tmp/mypi-UID`. Socket paths are
 * limited to 108 bytes on Linux and 104 on macOS, and paths under the data folder are often longer.
 */
export const shortPrivateRoot = () =>
  `/tmp/mypi-${typeof process.getuid === 'function' ? process.getuid() : 0}`;
/**
 * Make `dir` (mode 700) if needed and say whether it is private to this user: a real folder, not a
 * link, owned by us, and under /tmp closed to others. Every level from /tmp/mypi-UID down counts.
 */
export function isPrivateFolder(dir: string, root = shortPrivateRoot()): boolean {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const levels: string[] = [];
  for (let level = dir; ; level = dirname(level)) {
    levels.push(level);
    if (!level.startsWith(`${root}/`)) break;
  }
  return levels.every((level) => {
    const info = lstatSync(level);
    const uid = typeof process.getuid === 'function' ? process.getuid() : info.uid;
    const open = level.startsWith('/tmp/') && (info.mode & 0o077) !== 0;
    return !info.isSymbolicLink() && info.isDirectory() && info.uid === uid && !open;
  });
}
/** Per-context directories. `agent` is the shared Pi folder. */
export function contextDirs(paths: Paths, id: string, env: NodeJS.ProcessEnv = process.env) {
  const root = join(paths.data, 'contexts', id);
  const state = join(root, 'v5');
  // Use the first socket path short enough. The path depends only on the data folder, never on
  // variables like XDG_RUNTIME_DIR: Codex starts MCP servers with almost no environment, and they
  // must find the same daemon as the terminal.
  const candidates = [
    join(state, 'daemon.sock'),
    // The last resort lives in a private folder; the daemon checks its owner and mode before use.
    `${shortPrivateRoot()}/${id.slice(0, 8)}.sock`,
  ];
  const socket = candidates.find((path) => Buffer.byteLength(path) <= 100) ?? candidates.at(-1)!;
  return {
    root,
    agent: piAgentDir(env),
    sessions: join(root, 'sessions'),
    state,
    research: join(state, 'research'),
    worktrees: join(state, 'worktrees'),
    socket,
  } satisfies ContextDirs;
}
