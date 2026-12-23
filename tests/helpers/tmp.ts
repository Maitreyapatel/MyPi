import { mkdtemp, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

export async function tempDir(
  prefix = 'mypi-test-',
): Promise<{ path: string; cleanup: () => Promise<void> }> {
  // The real path: on macOS the temp folder (/var/folders/...) is a link into /private/var, and
  // MyPi stores project folders by their real path.
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  // Background processes (a daemon or coordinator shutting down) may still be writing: retry.
  return {
    path,
    cleanup: () => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  };
}
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    // A git that never ends blocks the whole test process: then it is this call that fails, by its name.
    timeout: 60_000,
    env: {
      ...process.env,
      // `pnpm vitest` puts ./node_modules/.bin first: a test's made-up `git` there would start itself for ever.
      PATH: process.env.PATH?.split(':')
        .filter((folder) => folder.startsWith('/'))
        .join(':'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
  }).trim();
}
/** Create a git repo with the given files committed on branch main. */
export async function gitRepo(root: string, files: Record<string, string>): Promise<string> {
  await mkdir(root, { recursive: true });
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'initial');
  return root;
}
export interface SessionLine {
  [key: string]: unknown;
}
/** Write a Pi v3 session JSONL file. */
export async function writeSession(
  dir: string,
  id: string,
  cwd: string,
  entries: SessionLine[],
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `2026-11-13T00-00-00-000Z_${id}.jsonl`);
  const lines = [
    { type: 'session', version: 3, id, timestamp: '2026-11-13T00:00:00.000Z', cwd },
    ...entries,
  ];
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}
let counter = 0;
export const userMsg = (text: string) => ({
  type: 'message',
  id: `u${++counter}`,
  parentId: null,
  timestamp: new Date(Date.UTC(2026, 10, 13, 0, 0, counter)).toISOString(),
  message: { role: 'user', content: text, timestamp: counter },
});
export const assistantMsg = (
  text: string,
  tools: { name: string; arguments: Record<string, unknown> }[] = [],
) => ({
  type: 'message',
  id: `a${++counter}`,
  parentId: null,
  timestamp: new Date(Date.UTC(2026, 10, 13, 0, 0, counter)).toISOString(),
  message: {
    role: 'assistant',
    content: [
      { type: 'text', text },
      ...tools.map((t, i) => ({ type: 'toolCall', id: `t${counter}-${i}`, ...t })),
    ],
    stopReason: 'stop',
  },
});
export const toolResult = (name: string, text: string, isError = false) => ({
  type: 'message',
  id: `r${++counter}`,
  parentId: null,
  timestamp: new Date(Date.UTC(2026, 10, 13, 0, 0, counter)).toISOString(),
  message: {
    role: 'toolResult',
    toolCallId: 'x',
    toolName: name,
    content: [{ type: 'text', text }],
    isError,
  },
});
