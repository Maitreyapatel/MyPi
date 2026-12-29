// What git says of files in a repository on this computer (0.36, STEP4 A5): which of them it ignores, and which ones most
// changes touch. The heads-up asks before the name of a file goes to a server, never while an agent waits.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const git = (top: string, args: string[], input = '') =>
  new Promise<{ code: number; out: string }>((resolve) => {
    const child = execFile(
      'git',
      // git runs no program that a repository names: no hook, and no watcher of files.
      ['-C', top, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 20_000,
      },
      (error, out) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({ code: !error ? 0 : typeof code === 'number' ? code : -1, out });
      },
    );
    // It may be over before it read all that was asked.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
const names = (out: string) => out.split('\0').filter(Boolean);

/** Whether a folder between the top one and the file is a repository of its own: a clone, or another work tree. */
const inAnother = (top: string, path: string) => {
  const folders = path.split('/').slice(0, -1);
  return folders.some((_, i) => existsSync(join(top, ...folders.slice(0, i + 1), '.git')));
};
/** Those of these files that git does not ignore. One of which git cannot tell is not among them. */
export async function notIgnored(top: string, paths: string[]): Promise<string[]> {
  const { code } = await git(top, ['rev-parse', '--is-inside-work-tree']);
  if (code !== 0) return [];
  return taken(
    top,
    paths.filter((path) => !inAnother(top, path)),
  );
}
async function taken(top: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  // `./`: a name that begins with `:` means something else to git.
  const asked = paths.map((path) => `./${path}`);
  const input = asked.map((path) => `${path}\0`).join('');
  const { code, out } = await git(top, ['check-ignore', '-z', '--stdin'], input);
  if (code === 0 || code === 1) {
    const ignored = new Set(names(out));
    return paths.filter((_, i) => !ignored.has(asked[i]!));
  }
  // One of them is in a repository inside this one, or behind a link: it alone is left out.
  if (paths.length === 1) return [];
  const half = Math.ceil(paths.length / 2);
  return [...(await taken(top, paths.slice(0, half))), ...(await taken(top, paths.slice(half)))];
}

/** So many of the last commits are looked at. With fewer than `least`, they say nothing of a file yet. */
const COMMITS = { last: 200, least: 20 };
/** Files in more than a fifth of the last commits: a lock file, a changelog. That two people change one means nothing. */
export async function mostChanged(top: string): Promise<ReadonlySet<string>> {
  const { code, out } = await git(top, [
    'log',
    `--max-count=${COMMITS.last}`,
    '--no-merges',
    '--no-renames',
    '--name-only',
    '-z',
    '--format=%x01',
  ]);
  const commits = code === 0 ? out.split('\x01').slice(1) : [];
  if (commits.length < COMMITS.least) return new Set();
  const seen = new Map<string, number>();
  for (const commit of commits)
    for (const path of new Set(names(commit.replace(/^\0?\n?/, ''))))
      seen.set(path, (seen.get(path) ?? 0) + 1);
  return new Set([...seen].filter(([, n]) => n > commits.length / 5).map(([path]) => path));
}
