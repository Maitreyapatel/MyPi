import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { truncate } from '@mypi/shared';
import {
  firstLine,
  record,
  string,
  time,
  type ParsedCall,
  type ParsedResult,
  type SessionSource,
  type SourceEntry,
} from './types.js';

type Part = {
  type?: string;
  text?: string;
  name?: string;
  id?: string;
  arguments?: unknown;
  mimeType?: string;
};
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
  // A file Pi writes whole is an edit like any other: what reads `(edit path)` sees it (0.33).
  if (part.name === 'edit' || part.name === 'write') return `(edit ${string(args.path)})`;
  if (part.name === 'read' || part.name?.startsWith('memory_')) return null;
  return `(tool ${part.name})`;
}
/** A shell command or an edit, with the id its result will name (0.33). */
function callOf(part: Part, at: number): ParsedCall | null {
  const args = record(part.arguments);
  const call = typeof part.id === 'string' && part.id ? part.id : null;
  if (part.name === 'bash' && string(args.command))
    return { call, at, tool: 'shell', command: string(args.command) };
  if ((part.name === 'edit' || part.name === 'write') && string(args.path))
    return { call, at, tool: 'edit', paths: [string(args.path)] };
  return null;
}
/**
 * A tool result that says the call never ran or was stopped (0.33), in Pi 1.3's own words and
 * those of MyPi's approvals (`packages/extension/src/approvals.ts`):
 * - `Operation aborted`: the turn was stopped before the tool ran, or while it did;
 * - a shell result ending in `Command aborted`: the person stopped the command;
 * - `Tool execution was blocked`: an extension refused it and gave no reason;
 * - MyPi's reasons, each followed by the call in brackets: `Blocked at the terminal.`,
 *   `Blocked from <a browser>.`, `No answer in time.`, `The dashboard could not be reached.`
 *   and `Stopped.`
 */
const REFUSED = [
  /^Operation aborted$/,
  /(?:^|\n)Command aborted$/,
  /^Tool execution was blocked$/,
  /^(?:Blocked at the terminal\.|Blocked from [^\n]*\.|No answer in time\.|The dashboard could not be reached\.|Stopped\.) \([^\n]*\)$/,
];
const refused = (text: string) => REFUSED.some((mark) => mark.test(text.trim()));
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
    const calls: ParsedCall[] = [];
    const results: ParsedResult[] = [];
    const text = messageText(message.content).trim();
    if (message.role === 'user' && text) entries.push({ id, at, kind: 'user', text });
    if (message.role === 'assistant') {
      if (text) entries.push({ id, at, kind: 'assistant', text });
      for (const part of Array.isArray(message.content) ? (message.content as Part[]) : [])
        if (part.type === 'toolCall') {
          const tool = condense(part);
          if (tool) entries.push({ id: `${id}:${entries.length}`, at, kind: 'tool', text: tool });
          const call = callOf(part, at);
          if (call) calls.push(call);
        }
    }
    if (message.role === 'toolResult') {
      const call = string(message.toolCallId);
      if (call)
        results.push(
          message.isError && refused(text)
            ? { call, at, ok: null, why: 'refused' }
            : { call, at, ok: !message.isError, ...(text ? { printed: text } : {}) },
        );
      const first = message.isError ? firstLine(messageText(message.content)) : '';
      if (first) entries.push({ id, at, kind: 'error', text: first });
    }
    // The person's own `!command`: a shell call that carries its result.
    if (message.role === 'bashExecution' && string(message.command)) {
      const code = message.exitCode;
      calls.push({
        call: id,
        at,
        tool: 'shell',
        command: string(message.command),
        ...(message.cancelled === true
          ? { ok: null, why: 'refused' as const }
          : { ok: typeof code === 'number' ? code === 0 : null }),
      });
    }
    return {
      entries,
      ...(calls.length ? { calls } : {}),
      ...(results.length ? { results } : {}),
    };
  },
};
