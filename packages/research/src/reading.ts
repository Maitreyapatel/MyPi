// A copy of a repository's committed files that an agent can only read (0.35, STEP3 A3): what "look
// in my code" gives the draft of an answer. Its four tools (`read`, `grep`, `find`, `ls`) answer from
// one list of files, made when the copy is. What is not on the list is not there: links, files that
// look like secrets, `.git`, and everything outside the copy. No tool writes, runs a command the
// agent wrote, or reaches the network.
import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { hasHidden, pathMatcher, redact, sha256, truncate, UserError } from '@mypi/shared';
import { addDetachedWorktree, git, gitWith, removeWorktree } from './git.js';
import { processStartTime, run } from './process.js';
import { secretPath, secretsIn } from './sandbox.js';
import { confine } from './tools.js';

/** A file longer than this is not read. */
const FILE_BYTES = 2 * 1024 * 1024;
/** What one `read` returns at most. */
const READ_LINES = 1500;
const READ_CHARS = 50_000;
const MATCHES = 100;
const NAMES = 300;
const PRIVATE_KEY = /-----BEGIN [^-]*PRIVATE KEY-----/;

export interface ReadingCopy {
  root: string;
  /** Every file that can be read, by its path in the repository. */
  files: readonly string[];
  /** The files whose words were shown, with those words: secrets in them are marked out. */
  shown: ReadonlyMap<string, string>;
  tools: ToolDefinition[];
  /** Remove it from the disk and from the repository's list of worktrees. */
  close(): Promise<void>;
}

/** The copies of this process that are in use, so a clean-up leaves them. */
const inUse = new Set<string>();
const started = (pid: number) => sha256(processStartTime(pid)).slice(0, 8);
/** A new name in `folder` for a copy: it says which process made it, and when that one started. */
export const readingPath = (folder: string) =>
  join(folder, `draft-${process.pid}-${started(process.pid)}-${randomBytes(4).toString('hex')}`);
/** Remove a copy, or what a crash left of one. */
async function removeCopy(path: string) {
  // The copy's `.git` file names the repository it came from.
  const link = await readFile(join(path, '.git'), 'utf8').catch(() => '');
  const from = /^gitdir: (.+)\/worktrees\/[^/]+\s*$/.exec(link)?.[1];
  if (from && existsSync(from)) await removeWorktree(from, path);
  await rm(path, { recursive: true, force: true, maxRetries: 3 });
  if (from && existsSync(from)) await git(from, 'worktree', 'prune').catch(() => {});
}
/**
 * Remove every copy in `folder` that no running process uses: a MyPi that was killed leaves its own.
 * Called before each new one, and when the background service starts.
 */
export async function removeStaleReadings(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    const [, pid, start] = /^draft-(\d+)-([0-9a-f]{8})-[0-9a-f]{8}(?:-agent)?$/.exec(name) ?? [];
    const path = join(folder, name);
    if (!pid || inUse.has(path.replace(/-agent$/, ''))) continue;
    if (Number(pid) !== process.pid && started(Number(pid)) === start) continue;
    await removeCopy(path);
  }
}

/** The committed files a copy may show: plain files, with a plain name that is no secret's. */
async function readable(root: string): Promise<string[]> {
  const scan = secretsIn(root);
  if (!scan.whole) throw new UserError('This repository has too many files to look through.');
  const hidden = [...scan.files, ...scan.dirs].map((path) => path.slice(root.length + 1));
  const listed = await gitWith(root, {}, ['ls-files', '-s', '-z']);
  return listed.split('\0').flatMap((entry) => {
    // Mode, id, stage, then the path. 120000 is a link and 160000 another repository.
    const path = /^100(?:644|755) [0-9a-f]+ 0\t([\s\S]+)$/.exec(entry)?.[1];
    if (!path || hasHidden(path) || secretPath(path)) return [];
    return hidden.some((h) => path === h || path.startsWith(`${h}/`)) ? [] : [path];
  });
}
/** Its words with secrets marked out, as many lines as before. Null: no text, too long, or a key. */
async function words(root: string, path: string): Promise<string | null> {
  const file = confine(root, path);
  if ((await stat(file)).size > FILE_BYTES) return null;
  const raw = await readFile(file);
  if (raw.includes(0)) return null;
  const text = raw.toString('utf8').replace(/\r\n?/g, '\n');
  if (PRIVATE_KEY.test(text)) return null;
  const clean = redact(text);
  const lines = text.split('\n');
  return clean.split('\n').length === lines.length ? clean : lines.map(redact).join('\n');
}

/**
 * Leave the copy at `root` alone when old ones are removed (`removeStaleReadings`), until what this gives
 * back is called.
 */
export function keepCopy(root: string): () => void {
  inUse.add(root);
  return () => void inUse.delete(root);
}
/**
 * Copy the committed files of a repository to `root`, to be read only: of the commit that is checked out,
 * or of the one that is named.
 */
export async function openReadingCopy(
  repo: string,
  root: string,
  commit?: string,
): Promise<ReadingCopy> {
  inUse.add(root);
  const close = async () => {
    await removeCopy(root);
    inUse.delete(root);
  };
  try {
    await mkdir(dirname(root), { recursive: true, mode: 0o700 });
    // `foreign`: no filter of the person's runs, so nothing is fetched or decrypted into the copy.
    await addDetachedWorktree(repo, root, commit ?? (await git(repo, 'rev-parse', 'HEAD')), {
      foreign: true,
      seed: false,
    });
    const real = realpathSync(root);
    const files = await readable(real);
    const shown = new Map<string, string>();
    return { root: real, files, shown, tools: readingTools(real, files, shown), close };
  } catch (error) {
    await close();
    throw error;
  }
}

const reply = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  details: undefined,
});
function readingTools(
  root: string,
  files: readonly string[],
  shown: Map<string, string>,
): ToolDefinition[] {
  const listed = new Set(files);
  /** The path as the list has it: relative to the copy, without `./`, `..` or a slash at the end. */
  const plain = (path: string | undefined) => {
    const rest = path?.startsWith(`${root}/`) ? path.slice(root.length + 1) : (path ?? '.');
    return posix.normalize(rest).replace(/^\.\/|\/$/g, '') || '.';
  };
  const under = (path: string) => (file: string) =>
    path === '.' || file === path || file.startsWith(`${path}/`);
  const known = new Map<string, Promise<string | null>>();
  const open = async (path: string): Promise<string | null> => {
    if (!listed.has(path)) return null;
    const text = known.get(path) ?? words(root, path).catch(() => null);
    known.set(path, text);
    return text;
  };
  const read = defineTool({
    name: 'read',
    label: 'Read a file',
    description: `Read a text file of the project, at most ${READ_LINES} lines at a time.`,
    parameters: Type.Object({
      path: Type.String({ description: 'The file, from the top folder of the project.' }),
      offset: Type.Optional(Type.Number({ description: 'The first line to read (from 1).' })),
      limit: Type.Optional(Type.Number({ description: 'How many lines to read.' })),
    }),
    async execute(_id, p) {
      const path = plain(p.path);
      const text = await open(path);
      if (text === null) throw new Error(`${path} is not a text file you can read here.`);
      shown.set(path, text);
      const lines = text.split('\n');
      const from = Math.max(1, Math.floor(p.offset ?? 1));
      const count = Math.min(READ_LINES, Math.max(1, Math.floor(p.limit ?? READ_LINES)));
      const part = lines.slice(from - 1, from - 1 + count);
      const body = truncate(part.join('\n'), READ_CHARS);
      const last = from - 1 + part.length;
      return reply(
        last < lines.length || body.length < part.join('\n').length
          ? `${body}\n\n[Lines ${from} to ${last} of ${lines.length}. Give offset and limit for others.]`
          : body,
      );
    },
  });
  const grep = defineTool({
    name: 'grep',
    label: 'Search the files',
    description: `Find lines of the project's files by an extended regular expression. At most ${MATCHES} lines.`,
    parameters: Type.Object({
      pattern: Type.String({ minLength: 1, maxLength: 300 }),
      path: Type.Optional(Type.String({ description: 'A file or folder to search in.' })),
      ignoreCase: Type.Optional(Type.Boolean()),
      literal: Type.Optional(Type.Boolean({ description: 'Take the pattern as plain text.' })),
    }),
    async execute(_id, p, signal) {
      const path = plain(p.path);
      if (!files.some(under(path))) throw new Error(`${path} is nothing you can search here.`);
      // git searches the files it tracks. The pattern and the path are its values, never its options.
      const found = await run(
        'git',
        [
          '--literal-pathspecs',
          ...['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'],
          ...['grep', '-z', '-n', '-I', '--no-color', '--no-textconv'],
          ...(p.ignoreCase ? ['-i'] : []),
          p.literal ? '-F' : '-E',
          ...['-e', p.pattern, '--', path],
        ],
        {
          cwd: root,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
          timeout: 20_000,
          maxBytes: 4 * 1024 * 1024,
          ...(signal ? { signal } : {}),
        },
      );
      if (found.timedOut || found.code > 1)
        throw new Error('That pattern could not be searched. Try a simpler one.');
      const lines: string[] = [];
      let more = false;
      for (const match of found.stdout.split('\n')) {
        const [file, at] = match.split('\0');
        const text = file ? await open(file) : null;
        const line = text?.split('\n')[Number(at) - 1];
        if (!file || text === null || line === undefined) continue;
        if ((more = lines.length === MATCHES)) break;
        shown.set(file, text);
        lines.push(`${file}:${at}: ${truncate(line.trim(), 300)}`);
      }
      if (!lines.length) return reply('No matches.');
      return reply(
        [...lines, ...(more ? ['[There are more. Narrow the search.]'] : [])].join('\n'),
      );
    },
  });
  const names = (found: string[], none: string) =>
    reply(
      found.length
        ? [
            ...found.slice(0, NAMES),
            ...(found.length > NAMES ? [`[${found.length - NAMES} more.]`] : []),
          ].join('\n')
        : none,
    );
  const find = defineTool({
    name: 'find',
    label: 'Find files',
    description: 'Find files by a pattern such as `*.ts`, `src/**/*.sql` or `migrations/`.',
    parameters: Type.Object({
      pattern: Type.String({ minLength: 1, maxLength: 200 }),
      path: Type.Optional(Type.String({ description: 'A folder to look in.' })),
    }),
    async execute(_id, p) {
      const matcher = pathMatcher(p.pattern);
      if (!matcher) throw new Error('A pattern has at most 8 wildcards.');
      return names(
        files.filter(under(plain(p.path))).filter((file) => matcher.matches(file)),
        'No files match.',
      );
    },
  });
  const ls = defineTool({
    name: 'ls',
    label: 'List a folder',
    description: 'List what is in a folder of the project. A name with a slash is a folder.',
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: 'The folder. Left out: the top one.' })),
    }),
    async execute(_id, p) {
      const path = plain(p.path);
      const start = path === '.' ? 0 : path.length + 1;
      const entries = files
        .filter((file) => under(path)(file) && file !== path)
        .map((file) => /^[^/]+\/?/.exec(file.slice(start))![0]);
      return names([...new Set(entries)].sort(), 'There is no such folder.');
    },
  });
  return [read, grep, find, ls] as unknown as ToolDefinition[];
}

/** Lines of a text that were copied from a file, as they stand in the text. */
export interface CopiedLines {
  path: string;
  text: string;
}
/** A run of lines counts as copied from this many on. */
export const COPIED_LINES = 3;
/**
 * The runs of 3 or more lines in `text` that equal lines of a file in a row. Blank lines and lines
 * of one character count on neither side, and spaces only as one. Each run is told once, for the
 * file that has most of it.
 */
export function copiedLines(text: string, files: ReadonlyMap<string, string>): CopiedLines[] {
  const telling = (source: string) =>
    source
      .split('\n')
      .map((line, at) => ({ at, line: line.replace(/\s+/g, ' ').trim() }))
      .filter(({ line }) => line.length > 1);
  const mine = telling(text);
  const sources = [...files].map(([path, source]) => {
    const lines = telling(source).map(({ line }) => line);
    const places = new Map<string, number[]>();
    lines.forEach((line, i) => places.set(line, [...(places.get(line) ?? []), i]));
    return { path, lines, places };
  });
  const copied: CopiedLines[] = [];
  for (let i = 0; i < mine.length; ) {
    let best = { path: '', length: 0 };
    for (const { path, lines, places } of sources)
      for (const start of places.get(mine[i]!.line) ?? []) {
        let length = 1;
        while (
          i + length < mine.length &&
          start + length < lines.length &&
          mine[i + length]!.line === lines[start + length]
        )
          length++;
        if (length > best.length) best = { path, length };
      }
    if (best.length >= COPIED_LINES)
      copied.push({
        path: best.path,
        text: text
          .split('\n')
          .slice(mine[i]!.at, mine[i + best.length - 1]!.at + 1)
          .join('\n'),
      });
    i += best.length >= COPIED_LINES ? best.length : 1;
  }
  return copied;
}
