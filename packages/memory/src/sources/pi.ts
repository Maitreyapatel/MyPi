import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { truncate } from '@mypi/shared';
import { firstLine, record, string, time, type SessionSource, type SourceEntry } from './types.js';

type Part = { type?: string; text?: string; name?: string; arguments?: unknown; mimeType?: string };
/** Text of a Pi message, with images noted. */
export function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? (content as Part[]) : [])
    .map((part) =>
      part.type === 'text'
        ? (part.text ?? '')
        : part.type === 'image'
          ? `[image ${part.mimeType ?? ''}]`
          : '',
    )
    .filter(Boolean)
    .join('\n');
}
function condense(part: Part): string | null {
  const args = record(part.arguments);
  if (part.name === 'bash') return `$ ${truncate(string(args.command).replace(/\s+/g, ' '), 200)}`;
  if (part.name === 'edit' || part.name === 'write') return `(${part.name} ${string(args.path)})`;
  if (part.name === 'read' || part.name?.startsWith('memory_')) return null;
  return `(tool ${part.name})`;
}
/** Pi's own session files: one flat folder per MyPi context. */
export const piSource: SessionSource = {
  agent: 'pi',
  async files(root) {
    try {
      return (await readdir(root))
        .filter((name) => name.endsWith('.jsonl'))
        .sort()
        .map((name) => join(root, name));
    } catch {
      return [];
    }
  },
  parse(value) {
    const line = record(value);
    if (line.type === 'session' && typeof line.id === 'string')
      return {
        session: line.id,
        at: time(line.timestamp),
        ...(typeof line.cwd === 'string' ? { cwd: line.cwd } : {}),
      };
    const id = string(line.id);
    const at = time(line.timestamp);
    if (line.type === 'compaction' && typeof line.summary === 'string')
      return { entries: [{ id: id || `c${at}`, at, kind: 'summary', text: line.summary }] };
    const message = record(line.message);
    if (line.type !== 'message' || !id) return {};
    const entries: SourceEntry[] = [];
    const text = messageText(message.content).trim();
    if (message.role === 'user' && text) entries.push({ id, at, kind: 'user', text });
    if (message.role === 'assistant') {
      if (text) entries.push({ id, at, kind: 'assistant', text });
      for (const part of Array.isArray(message.content) ? (message.content as Part[]) : [])
        if (part.type === 'toolCall') {
          const tool = condense(part);
          if (tool) entries.push({ id: `${id}:${entries.length}`, at, kind: 'tool', text: tool });
        }
    }
    if (message.role === 'toolResult' && message.isError) {
      const first = firstLine(messageText(message.content));
      if (first) entries.push({ id, at, kind: 'error', text: first });
    }
    return { entries };
  },
};
