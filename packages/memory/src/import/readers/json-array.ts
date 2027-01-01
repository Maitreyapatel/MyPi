// Chat exports are one JSON array, often hundreds of MB: more than one `JSON.parse` of a string can take. This reads
// the file in pieces and parses one element at a time.
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';

const QUOTE = 34;
const BACKSLASH = 92;
const COMMA = 44;
const OPEN_ARRAY = 91;
const CLOSE_ARRAY = 93;
const OPEN_OBJECT = 123;
const CLOSE_OBJECT = 125;
const space = (c: number) => c === 32 || c === 10 || c === 13 || c === 9;

/**
 * Each element of the JSON array in a file, in order. An element that does not parse is left out, and `skipped`
 * counts it. So it does a file that is no array, and an element cut off by the end of the file.
 */
export async function* readJsonArray(
  path: string,
  skipped: { count: number } = { count: 0 },
  options: { highWaterMark?: number } = {},
): AsyncIterable<unknown> {
  const stream = createReadStream(path, {
    encoding: 'utf8',
    highWaterMark: options.highWaterMark ?? 1 << 20,
  });
  let where: 'before' | 'inside' | 'after' = 'before';
  // Within the element being read: its pieces so far, how deep it is, and whether a string is open.
  let pieces: string[] = [];
  let reading = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  const done = (text: string) => {
    reading = false;
    try {
      return { value: JSON.parse(text) as unknown };
    } catch {
      skipped.count++;
      return null;
    }
  };
  for await (const chunk of stream as AsyncIterable<string>) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (c === BACKSLASH) escaped = true;
        else if (c === QUOTE) {
          inString = false;
          if (depth === 0) {
            // A string element ends with its quote.
            const element = done(pieces.join('') + chunk.slice(start, i + 1));
            pieces = [];
            if (element) yield element.value;
          }
        }
        continue;
      }
      if (where === 'before') {
        if (space(c) || c === 0xfeff) continue;
        if (c === OPEN_ARRAY) {
          where = 'inside';
          continue;
        }
        skipped.count++;
        return;
      }
      if (!reading) {
        if (space(c) || c === COMMA) continue;
        if (c === CLOSE_ARRAY) {
          where = 'after';
          break;
        }
        reading = true;
        start = i;
        depth = 0;
      }
      let end = -1;
      if (c === QUOTE) inString = true;
      else if (c === OPEN_OBJECT || c === OPEN_ARRAY) depth++;
      else if (c === CLOSE_OBJECT || c === CLOSE_ARRAY) {
        if (depth > 0) {
          depth--;
          if (depth === 0) end = i + 1;
        } else if (c === CLOSE_ARRAY) {
          // The array ends right after a number, `true` or `null`.
          end = i;
          where = 'after';
        }
      } else if (depth === 0 && (c === COMMA || space(c))) end = i;
      if (end >= 0) {
        const element = done(pieces.join('') + chunk.slice(start, end));
        pieces = [];
        if (element) yield element.value;
        if (where === 'after') break;
      }
    }
    if (where === 'after') break;
    if (reading) pieces.push(chunk.slice(start));
  }
  // Cut off by the end of the file: the element, or the array that never began.
  if (reading || where === 'before') skipped.count++;
}

/** The first bytes of a file, at most `size`. */
export async function head(path: string, size: number): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await file.read(buffer, 0, size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/**
 * Whether a file could be a chat export of one kind. Its name starts with `conversations` and ends in `.json`, it
 * opens an array, and its first 64 KB hold the key `key` before any key `other`. Text never matches a key: inside a
 * JSON string a quote is written `\"`.
 */
export async function exportHolds(path: string, key: string, other: string): Promise<boolean> {
  const name = path.split(/[\\/]/).pop() ?? '';
  if (!name.startsWith('conversations') || !name.endsWith('.json')) return false;
  const text = (await head(path, 64 * 1024).catch(() => Buffer.alloc(0))).toString('utf8');
  if (text.replace(/^[\s\ufeff]+/, '')[0] !== '[') return false;
  const found = text.search(new RegExp(`"${key}"\\s*:`));
  const rival = text.search(new RegExp(`"${other}"\\s*:`));
  return found >= 0 && (rival < 0 || found < rival);
}
