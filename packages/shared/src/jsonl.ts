import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** One parsed JSONL line and the byte offset just after it. */
export interface JsonlLine {
  value: unknown;
  end: number;
}
export interface JsonlRead {
  lines: JsonlLine[];
  /** Where the next read starts: after the last complete line seen. */
  offset: number;
  /** The file shrank below `from`, so reading started again at 0. */
  reset: boolean;
  size: number;
}
const MAX_LINE = 1024 * 1024;
const CHUNK = 1024 * 1024;
/**
 * Read complete JSONL lines from byte `from`, at most `maxBytes` of file. Lines longer than 1 MB
 * (tool output, mostly) and lines that don't parse are skipped but still advance the offset.
 */
export async function readJsonl(file: string, from = 0, maxBytes = 16 * CHUNK): Promise<JsonlRead> {
  // Never waits: a pipe under the name of a session file reads as empty (plain files read as ever).
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const { size } = await handle.stat();
    const reset = size < from;
    const start = reset ? 0 : from;
    const lines: JsonlLine[] = [];
    const limit = Math.min(size, start + maxBytes);
    let offset = start;
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    let skipping = false;
    const buffer = Buffer.alloc(CHUNK);
    for (let at = start; at < limit; ) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, limit - at), at);
      if (!bytesRead) break;
      let from = 0;
      for (
        let nl = buffer.indexOf(10, 0);
        nl >= 0 && nl < bytesRead;
        nl = buffer.indexOf(10, from)
      ) {
        const end = at + nl + 1;
        if (!skipping) {
          const piece = buffer.subarray(from, nl);
          const text = pendingBytes
            ? Buffer.concat([...pending, piece]).toString('utf8')
            : piece.toString('utf8');
          if (text.trim())
            try {
              lines.push({ value: JSON.parse(text) as unknown, end });
            } catch {
              /* a corrupt line */
            }
        }
        pending = [];
        pendingBytes = 0;
        skipping = false;
        offset = end;
        from = nl + 1;
      }
      if (from < bytesRead && !skipping) {
        pending.push(Buffer.from(buffer.subarray(from, bytesRead)));
        pendingBytes += bytesRead - from;
        if (pendingBytes > MAX_LINE) {
          skipping = true;
          pending = [];
          pendingBytes = 0;
        }
      }
      at += bytesRead;
    }
    return { lines, offset, reset, size };
  } finally {
    await handle.close();
  }
}
type Part = { type?: string; text?: string; mimeType?: string };
/** The text parts of a message's content (a string or an array of parts), joined by `separator`. */
export function partsText(content: unknown, separator = ''): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Part[])
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text!)
    .join(separator);
}
