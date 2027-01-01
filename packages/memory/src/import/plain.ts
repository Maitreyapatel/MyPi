// What an import reads lies in a folder that other programs may change while MyPi looks. So each file is opened in a way
// that follows no link and never waits on a pipe, and is read only when it is a plain file. What is read then is that
// file, whatever its name points to later.
import { constants, createWriteStream } from 'node:fs';
import { lstat, open, rm, type FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * The files a look found, by their identity on the disk when the walk saw them. A name opened later must still be that
 * file: a folder on its way swapped for a link would otherwise lead out. One look runs at a time; it clears them after.
 */
const seen = new Map<string, { dev: bigint; ino: bigint }>();
export const sawFile = (path: string, info: { dev: bigint; ino: bigint }) =>
  void seen.set(path, { dev: info.dev, ino: info.ino });
export const forgetSeen = () => seen.clear();

/**
 * A plain file, opened to be read. A link, a pipe, a folder or a device is refused, at once; so is a file that is not
 * the one the walk saw under that name.
 */
export async function openPlain(path: string): Promise<FileHandle> {
  const file = await open(path, FLAGS);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) throw new Error(`Not a plain file: ${path}`);
    const was = seen.get(path);
    if (was && (was.dev !== info.dev || was.ino !== info.ino))
      throw new Error(`The file changed since MyPi looked: ${path}`);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

/**
 * A copy of a plain file, private to the person. A file that is no plain file is not copied; nor is one over `max` bytes,
 * and no more than that is copied of one that grows meanwhile.
 */
export async function copyPlain(from: string, to: string, max?: number): Promise<void> {
  const file = await openPlain(from);
  try {
    if (max !== undefined && (await file.stat()).size > max)
      throw new Error(`Larger than ${max} bytes: ${from}`);
    await pipeline(
      file.createReadStream({
        autoClose: false,
        start: 0,
        end: max === undefined ? undefined : max - 1,
      }),
      createWriteStream(to, { flags: 'wx', mode: 0o600 }),
    );
  } catch (error) {
    await rm(to, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}

/** Whether a name still points to the plain file a handle holds. */
export async function stillNames(path: string, file: FileHandle): Promise<boolean> {
  const [now, held] = await Promise.all([
    lstat(path, { bigint: true }).catch(() => null),
    file.stat({ bigint: true }),
  ]);
  return !!now?.isFile() && now.ino === held.ino && now.dev === held.dev;
}
