// Files under a folder that someone else may have written in (0.34.2). A copy of a project holds what its
// people committed, and what commands made there a moment ago: any part of a path in it may be a link that
// leads out. So MyPi writes, copies, deletes and reads there only through this file. Each folder on the way
// is opened by itself and held, and a link is never followed, so nothing can be put in between.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { cp, lstat, mkdir, open, rm, unlink, type FileHandle } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { UserError } from '@mypi/shared';
import { run } from './process.js';

/**
 * What to do with a link, or a file where a folder should be. `copy`: MyPi made this folder, so what is in
 * the way goes. `yours`: it is the person's own, so nothing is written and they are told. `stop`: an agent
 * asked, so it is told.
 */
export type Whose = 'copy' | 'yours' | 'stop';

const { O_RDONLY, O_WRONLY, O_CREAT, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = constants;
/** Linux names an open folder, so a path can begin at it whatever happens to its name meanwhile. */
const HELD = existsSync('/proc/self/fd');
const inHeld = (folder: FileHandle, path: string) => (HELD ? `/proc/self/fd/${folder.fd}` : path);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';

function refused(path: string, whose: Whose): UserError {
  return whose === 'yours'
    ? new UserError(
        `\`${path}\` in this project is a link, so MyPi writes nothing there.`,
        'Put a plain folder or file in its place, then try again.',
        'BAD_REQUEST',
      )
    : new UserError(`${path} is a link or no plain file, so nothing is written there.`);
}
/** The parts of a path below a folder. It names something in it, with no `..`. */
function partsOf(path: string): string[] {
  const parts = path.split(sep).filter((part) => part && part !== '.');
  if (!parts.length || parts.includes('..') || path.startsWith(sep))
    throw new UserError(`${path} is not a path inside the folder.`);
  return parts;
}
/**
 * Do `work` in the folder that holds `path`, which is held open meanwhile. It gets a path that begins there.
 * Null when a folder on the way is missing and `make` does not ask for it.
 */
async function at<T>(
  root: string,
  path: string,
  o: { whose: Whose; make: boolean },
  work: (file: string, plain: string) => Promise<T>,
): Promise<T | null> {
  const folders = partsOf(path);
  const name = folders.pop()!;
  let plain = root;
  if (o.make && o.whose === 'copy') await mkdir(root, { recursive: true, mode: 0o700 });
  let held = await open(root, O_RDONLY | O_DIRECTORY);
  try {
    for (const [i, folder] of folders.entries()) {
      const next = join(inHeld(held, plain), folder);
      const enter = () => open(next, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
      let inner = await enter().catch((error: unknown) => {
        if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(codeOf(error))) return null;
        throw error;
      });
      if (!inner) {
        const there = await lstat(next).catch(() => null);
        if (there && o.whose !== 'copy') throw refused(folders.slice(0, i + 1).join('/'), o.whose);
        if (there) await unlink(next);
        if (!o.make) return null;
        await mkdir(next).catch((error: unknown) => {
          if (codeOf(error) !== 'EEXIST') throw error;
        });
        inner = await enter();
      }
      await held.close();
      held = inner;
      plain = join(plain, folder);
    }
    return await work(join(inHeld(held, plain), name), join(plain, name));
  } finally {
    await held.close();
  }
}

/** Write a file under a folder, with the folders it needs. A file that is there keeps its mode. */
export async function writeInside(
  root: string,
  path: string,
  content: string | Uint8Array,
  o: { whose: Whose; mode?: number },
): Promise<void> {
  await at(root, path, { whose: o.whose, make: true }, async (file) => {
    const enter = async () => {
      const handle = await open(
        file,
        O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK,
        o.mode ?? 0o666,
      );
      if ((await handle.stat()).isFile()) return handle;
      await handle.close();
      return null;
    };
    let handle = await enter().catch((error: unknown) => {
      // A link, a pipe nobody reads, or a folder.
      if (['ELOOP', 'ENXIO', 'EISDIR'].includes(codeOf(error))) return null;
      throw error;
    });
    if (!handle) {
      if (o.whose !== 'copy') throw refused(path, o.whose);
      await rm(file, { recursive: true, force: true });
      handle = await enter();
      if (!handle) throw refused(path, o.whose);
    }
    try {
      await handle.truncate(0);
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
  });
}
/** Make a folder under a folder. */
export async function folderInside(root: string, path: string, whose: Whose): Promise<void> {
  await at(root, join(path, '-'), { whose, make: true }, () => Promise.resolve());
}
/**
 * Remove a folder MyPi made, with whatever commands left in it: a path longer than the system allows, which
 * `rm` takes one folder after the other, or a folder that nobody may open. Neither program follows a link.
 */
export async function removeFolder(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(async () => {
    await run('chmod', ['-R', 'u+rwX', '--', path], { timeout: 5 * 60_000 });
    await run('rm', ['-rf', '--', path], { timeout: 5 * 60_000 });
  });
}
/** Take a file or a folder out, however it is there. What a link names stays. */
export async function removeInside(root: string, path: string): Promise<void> {
  await at(root, path, { whose: 'copy', make: false }, (file) =>
    rm(file, { recursive: true, force: true }),
  );
}
/**
 * Copy a file or a folder in, in place of what is there. `by`: another way to copy than Node's own. Both get
 * the plain path: no command runs in the copy meanwhile.
 */
export async function copyInside(
  from: string,
  root: string,
  path: string,
  by?: (to: string) => Promise<void>,
): Promise<void> {
  await at(root, path, { whose: 'copy', make: true }, async (file, plain) => {
    // Copied over, a link that is there would be followed, also one deeper in it.
    await rm(file, { recursive: true, force: true });
    await (by ? by(plain) : cp(from, plain, { recursive: true }));
  });
}

/** More than this is no text MyPi reads whole. */
const MOST = 64 * 1024 * 1024;
/**
 * A plain file under a folder, at most `most` bytes long. Null: it is not there, a link, a pipe, a device or
 * too long. A pipe is never waited for, and a file that grows meanwhile is read to where it ended.
 */
export async function readInside(root: string, path: string, most = MOST): Promise<Buffer | null> {
  return at(root, path, { whose: 'stop', make: false }, async (file) => {
    const handle = await open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch(() => null);
    if (!handle) return null;
    try {
      const stat = await handle.stat();
      const { size } = stat;
      if (!stat.isFile() || size > most) return null;
      const text = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const { bytesRead } = await handle.read(text, read, size - read, read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      return text.subarray(0, read);
    } finally {
      await handle.close();
    }
  }).catch((error: unknown) => {
    if (error instanceof UserError) return null;
    throw error;
  });
}
/**
 * A small text at the top of a project or a copy of it, such as `package.json`, or '' when it is no plain
 * file there. A link is followed only to a file of the same folder.
 */
export function topText(root: string, name: string, most = 4 * 1024 * 1024): string {
  let fd: number | null = null;
  try {
    const real = realpathSync(join(root, name));
    if (!real.startsWith(realpathSync(root) + sep)) return '';
    fd = openSync(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > most) return '';
    const text = Buffer.alloc(stat.size);
    return text.subarray(0, readSync(fd, text, 0, stat.size, 0)).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
