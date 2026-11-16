import { open } from 'node:fs/promises';
import { partsText as text, redact, truncate, type TranscriptEntry } from '@mypi/shared';

type Part = { type?: string; text?: string; name?: string; arguments?: Record<string, unknown> };
const args = (value: Record<string, unknown> | undefined) => {
  const a = value ?? {};
  const main = a.command ?? a.path ?? a.query ?? a.url ?? a.hypothesis ?? a.question ?? '';
  return truncate(String(main), 400);
};
/** Turn one Pi session JSONL line into readable transcript entries. */
export function transcriptEntries(line: string): TranscriptEntry[] {
  let entry: {
    type?: string;
    message?: Record<string, unknown>;
    summary?: string;
    timestamp?: string;
  };
  try {
    entry = JSON.parse(line) as typeof entry;
  } catch {
    return [];
  }
  const at = Date.parse(entry.timestamp ?? '') || Date.now();
  if (entry.type === 'compaction')
    return [{ at, role: 'tool', tool: 'compaction', text: truncate(entry.summary ?? '', 2000) }];
  if (entry.type !== 'message' || !entry.message) return [];
  const message = entry.message;
  const role = String(message.role);
  if (role === 'user')
    return [{ at, role: 'user', text: redact(truncate(text(message.content), 8000)) }];
  if (role === 'toolResult')
    return [
      {
        at,
        role: message.isError ? 'error' : 'tool',
        tool: String(message.toolName ?? 'tool'),
        text: redact(truncate(text(message.content), 3000)),
      },
    ];
  if (role !== 'assistant') return [];
  const out: TranscriptEntry[] = [];
  const said = text(message.content).trim();
  if (said) out.push({ at, role: 'assistant', text: redact(truncate(said, 8000)) });
  for (const part of (Array.isArray(message.content) ? message.content : []) as Part[])
    if (part.type === 'toolCall')
      out.push({
        at,
        role: 'tool',
        tool: String(part.name),
        text: redact(`→ ${args(part.arguments)}`),
      });
  if (message.stopReason === 'error')
    out.push({ at, role: 'error', text: redact(String(message.errorMessage ?? 'model error')) });
  return out;
}
/** Read a session file from a byte offset; returns new entries and the offset to continue from. */
export async function readTranscript(
  path: string,
  offset = 0,
  maxBytes = 512 * 1024,
): Promise<{ entries: TranscriptEntry[]; offset: number }> {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return { entries: [], offset };
  try {
    const { size } = await file.stat();
    let start = Math.min(offset, size);
    if (size - start > maxBytes) start = size - maxBytes;
    const buffer = Buffer.alloc(size - start);
    await file.read(buffer, 0, buffer.length, start);
    const raw = buffer.toString('utf8');
    const end = raw.lastIndexOf('\n');
    if (end < 0) return { entries: [], offset: start };
    let lines = raw.slice(0, end).split('\n');
    if (start > offset) lines = lines.slice(1);
    return {
      entries: lines.flatMap(transcriptEntries),
      offset: start + Buffer.byteLength(raw.slice(0, end + 1)),
    };
  } finally {
    await file.close();
  }
}
