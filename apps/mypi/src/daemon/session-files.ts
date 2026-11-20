// Reading a session's file for the Sessions page (0.18; Claude Code and Codex in 0.23). Agents
// append whole entries as JSON lines; a session is a tree (each entry names its parent) and the
// page shows the branch ending at the last entry. Only an index (where each entry is in the file)
// is kept; entries are read when shown. The file is the one place a saved entry comes from: live
// text only covers what is in progress. Each agent's format is in session-formats.ts.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { partsText, plainText, toolLabel, type SessionItem } from '@mypi/shared';
import {
  bytes,
  claudeEntry,
  claudeItems,
  claudeOutput,
  codexEntry,
  codexItems,
  codexOutput,
  cut,
  CUT,
  outputFrom,
  piOutput,
  sniff,
  tailOf,
  type FormatName,
} from './session-formats.js';

export { CUT } from './session-formats.js';

interface Entry {
  id: string;
  parent: string | null;
  type: string;
  role?: string;
  offset: number;
  length: number;
}
interface Index {
  size: number;
  inode: number;
  /** Where indexing stopped: the start of a line not yet complete. */
  end: number;
  entries: Entry[];
  byId: Map<string, Entry>;
  /** Whose format the file is in, once a line said so. */
  format: FormatName | null;
}
/** A file larger than this shows its last part only. */
const LARGE = 256 * 1024 * 1024;
const LAST = 32 * 1024 * 1024;
const CACHED = 8;
const CONTEXT = /<mypi-context>[\s\S]*?<\/mypi-context>\s*/g;
export class SessionFiles {
  private cache = new Map<string, Index>();
  /** The index of a file, brought up to date with what was appended (or rebuilt). */
  index(file: string): Index | null {
    let fd: number;
    try {
      fd = openSync(file, 'r');
    } catch {
      return null;
    }
    try {
      const stat = fstatSync(fd);
      let index = this.cache.get(file);
      // Rewritten in place, or a new file under the same name: start again.
      if (index && (stat.ino !== index.inode || stat.size < index.size)) index = undefined;
      if (!index) {
        const start = stat.size > LARGE ? stat.size - LAST : 0;
        index = {
          size: 0,
          inode: stat.ino,
          end: start,
          entries: [],
          byId: new Map(),
          format: null,
        };
        if (start > 0) {
          // Begin at the next whole line.
          const probe = Buffer.alloc(64 * 1024);
          const read = readSync(fd, probe, 0, probe.length, start);
          const newline = probe.subarray(0, read).indexOf(10);
          index.end = newline >= 0 ? start + newline + 1 : stat.size;
        }
      }
      if (stat.size > index.end) this.grow(fd, index, stat.size);
      index.size = stat.size;
      this.cache.delete(file);
      this.cache.set(file, index);
      while (this.cache.size > CACHED) this.cache.delete(this.cache.keys().next().value!);
      return index;
    } finally {
      closeSync(fd);
    }
  }
  private grow(fd: number, index: Index, size: number) {
    const chunk = Buffer.alloc(1024 * 1024);
    let carry = Buffer.alloc(0);
    let at = index.end;
    let lineStart = index.end;
    while (at < size) {
      const read = readSync(fd, chunk, 0, Math.min(chunk.length, size - at), at);
      if (read <= 0) break;
      at += read;
      let data = Buffer.concat([carry, chunk.subarray(0, read)]);
      let from = 0;
      for (let nl; (nl = data.indexOf(10, from)) >= 0; from = nl + 1) {
        const line = data.subarray(from, nl);
        this.add(index, line, lineStart);
        lineStart += nl - from + 1;
      }
      carry = Buffer.from(data.subarray(from));
      data = Buffer.alloc(0);
    }
    // The last line is not whole yet: index it next time.
    index.end = lineStart;
  }
  private add(index: Index, line: Buffer, offset: number) {
    if (line.length < 2) return;
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line.toString('utf8')) as typeof value;
      if (typeof value !== 'object' || value === null) return;
    } catch {
      return;
    }
    index.format ??= sniff(value);
    const found =
      index.format === 'claude'
        ? claudeEntry(value)
        : index.format === 'codex'
          ? codexEntry(value, offset, index.entries.at(-1)?.id ?? null)
          : index.format === 'pi'
            ? piEntry(value)
            : null;
    if (!found) return;
    const entry: Entry = { ...found, offset, length: line.length };
    index.entries.push(entry);
    index.byId.set(entry.id, entry);
  }
  /** The entries of the branch ending at the last entry, oldest first. */
  path(file: string): { index: Index; path: Entry[] } | null {
    const index = this.index(file);
    if (!index) return null;
    const leaf = index.entries.at(-1);
    const path: Entry[] = [];
    const seen = new Set<string>();
    for (
      let e: Entry | undefined = leaf;
      e && !seen.has(e.id);
      e = e.parent ? index.byId.get(e.parent) : undefined
    ) {
      seen.add(e.id);
      path.push(e);
    }
    return { index, path: path.reverse() };
  }
  private read(file: string, entries: Entry[]): Record<string, unknown>[] {
    if (!entries.length) return [];
    const fd = openSync(file, 'r');
    try {
      return entries.map((e) => {
        const buffer = Buffer.alloc(e.length);
        readSync(fd, buffer, 0, e.length, e.offset);
        try {
          return JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
        } catch {
          return { id: e.id, type: 'unreadable' };
        }
      });
    } finally {
      closeSync(fd);
    }
  }
  /**
   * A page of history: up to `limit` entries of the branch before `before` (default: the end),
   * as items. `more`: older entries remain.
   */
  history(file: string, before?: string, limit = 200) {
    const found = this.path(file);
    if (!found) return { items: [] as SessionItem[], leaf: null as string | null, more: false };
    const { path } = found;
    const end = before ? path.findIndex((e) => e.id === before) : path.length;
    const stop = end < 0 ? path.length : end;
    const start = Math.max(0, stop - limit);
    const window = path.slice(start, stop);
    return {
      items: this.items(file, window),
      leaf: path.at(-1)?.id ?? null,
      more: start > 0,
    };
  }
  /**
   * The items after `since` on the current branch, and the new leaf. `reset`: `since` is no
   * longer on the branch (Pi moved to another one, or the file was rewritten).
   */
  after(file: string, since: string | null) {
    const found = this.path(file);
    if (!found) return { items: [] as SessionItem[], leaf: null as string | null, reset: false };
    const { path } = found;
    const leaf = path.at(-1)?.id ?? null;
    if (!since) return { items: this.items(file, path.slice(-200)), leaf, reset: false };
    const at = path.findIndex((e) => e.id === since);
    if (at < 0) return { items: [] as SessionItem[], leaf, reset: true };
    return { items: this.items(file, path.slice(at + 1)), leaf, reset: false };
  }
  /** A tool result's whole output, a part at a time (parts end at a line where they can). */
  output(file: string, entry: string, offset = 0, max = 1024 * 1024) {
    const index = this.index(file);
    const found = index?.byId.get(entry);
    if (!found) return null;
    const [value] = this.read(file, [found]);
    const text =
      index!.format === 'claude'
        ? claudeOutput(value ?? {})
        : index!.format === 'codex'
          ? codexOutput(value ?? {})
          : piOutput((value?.message ?? {}) as Record<string, unknown>);
    const all = Buffer.from(text);
    const start = Math.max(0, Math.min(offset, all.length));
    let stop = Math.min(all.length, start + max);
    if (stop < all.length) {
      const newline = all.lastIndexOf(10, stop);
      if (newline > start) stop = newline + 1;
    }
    // Never split a letter: step back to a character boundary.
    while (stop < all.length && stop > start && (all[stop]! & 0xc0) === 0x80) stop--;
    return {
      text: all.subarray(start, stop).toString('utf8'),
      bytes: all.length,
      next: stop < all.length ? stop : null,
    };
  }
  /** The first thing the person said in a session, from its file (a title when nothing else has one). */
  firstUserText(file: string): string | null {
    const found = this.path(file);
    if (!found) return null;
    for (let i = 0; i < found.path.length; i += 20) {
      const user = this.items(file, found.path.slice(i, i + 20)).find(
        (item) => item.kind === 'user',
      );
      if (user?.kind === 'user') return user.text;
      if (i >= 100) break;
    }
    return null;
  }
  /** Which agent's format a file is in (null: not read, or nothing in it says yet). */
  formatOf(file: string): FormatName | null {
    return this.index(file)?.format ?? null;
  }
  /** Entries as page items: tool calls joined with their results. */
  private items(file: string, entries: Entry[]): SessionItem[] {
    const values = this.read(file, entries);
    const format = this.cache.get(file)?.format;
    if (format === 'claude')
      return claudeItems(
        values,
        entries.map((e) => e.id),
      );
    if (format === 'codex')
      return codexItems(
        values,
        entries.map((e) => e.id),
      );
    const out: SessionItem[] = [];
    const tools = new Map<string, Extract<SessionItem, { kind: 'tool' }>>();
    values.forEach((value, i) => {
      const e = entries[i]!;
      const at = Date.parse(String(value.timestamp ?? '')) || 0;
      const message = (value.message ?? {}) as Record<string, unknown>;
      if (value.type === 'compaction')
        return void out.push({
          kind: 'marker',
          id: e.id,
          at,
          text: 'Earlier messages were summarised to save room.',
        });
      if (value.type === 'branch_summary')
        return void out.push({
          kind: 'marker',
          id: e.id,
          at,
          text: 'Moved to another branch of this session.',
        });
      // The model a session starts with is set up, not news: only later changes show.
      if (value.type === 'model_change' && !out.some((item) => item.kind !== 'marker')) return;
      if (value.type === 'model_change')
        return void out.push({
          kind: 'marker',
          id: e.id,
          at,
          text: `Model: ${plainText(String(value.provider ?? ''))}/${plainText(String(value.modelId ?? ''))}`,
        });
      if (value.type !== 'message') return;
      const role = String(message.role ?? '');
      if (role === 'user') {
        const text = cut(
          plainText(partsText(message.content, '\n').replace(CONTEXT, '')),
          CUT.user,
        );
        if (!text.text.trim()) return;
        out.push({
          kind: 'user',
          id: e.id,
          at,
          text: text.text,
          ...(text.cut ? { cut: true } : {}),
        });
      } else if (role === 'assistant') {
        const parts = Array.isArray(message.content)
          ? (message.content as Record<string, unknown>[])
          : [];
        const said = cut(plainText(partsText(message.content, '\n')), CUT.assistant);
        const thinking = parts
          .filter((p) => p.type === 'thinking' && typeof p.thinking === 'string')
          .map((p) => String(p.thinking))
          .join('\n');
        // A stop someone asked for (Pi saves it as an error: "This operation was aborted").
        const error =
          message.stopReason === 'aborted' ||
          (message.stopReason === 'error' && /\baborted\b/i.test(String(message.errorMessage)))
            ? 'Stopped.'
            : message.stopReason === 'error'
              ? plainText(String(message.errorMessage ?? 'The model had an error.'))
              : '';
        if (said.text.trim() || thinking || error)
          out.push({
            kind: 'assistant',
            id: e.id,
            at,
            text: said.text,
            ...(thinking ? { thinking: cut(plainText(thinking), CUT.assistant).text } : {}),
            ...(said.cut ? { cut: true } : {}),
            ...(error ? { error } : {}),
          });
        for (const part of parts)
          if (part.type === 'toolCall') {
            const id = String(part.id ?? `${e.id}:${out.length}`);
            const name = plainText(String(part.name ?? 'tool'));
            const args = cut(plainText(JSON.stringify(part.arguments ?? {}, null, 2)), CUT.args);
            const tool: Extract<SessionItem, { kind: 'tool' }> = {
              kind: 'tool',
              id,
              entry: e.id,
              at,
              name,
              label: toolLabel(name, part.arguments),
              args: args.text,
              ...(args.cut ? { argsCut: true } : {}),
            };
            tools.set(id, tool);
            out.push(tool);
          }
      } else if (role === 'toolResult') {
        const id = String(message.toolCallId ?? e.id);
        const name = plainText(String(message.toolName ?? 'tool'));
        const output = outputOf(message, e.id);
        const known = tools.get(id);
        if (known) {
          known.output = output;
          if (message.isError === true) known.error = true;
        } else
          // Its call came earlier (another page or batch): the page adds this to it.
          out.push({
            kind: 'tool',
            id,
            entry: e.id,
            at,
            name,
            label: name,
            args: '',
            output,
            result: true,
            ...(message.isError === true ? { error: true } : {}),
          });
      } else if (role === 'bashExecution') {
        const command = plainText(String(message.command ?? ''));
        const text = plainText(String(message.output ?? ''));
        out.push({
          kind: 'tool',
          id: e.id,
          entry: e.id,
          at,
          name: 'bash',
          label: toolLabel('bash', { command }),
          args: command,
          output: {
            head: cut(text, CUT.head).text,
            tail: bytes(text) > CUT.head ? tailOf(text, CUT.tail) : '',
            bytes: bytes(text),
            cut: bytes(text) > CUT.head + CUT.tail,
            entry: e.id,
          },
        });
      } else if (role === 'branchSummary' || role === 'compactionSummary')
        out.push({
          kind: 'marker',
          id: e.id,
          at,
          text:
            role === 'branchSummary'
              ? 'Moved to another branch of this session.'
              : 'Earlier messages were summarised to save room.',
        });
    });
    return out;
  }
}
/** A Pi entry: every line with an id but the session header. */
function piEntry(value: Record<string, unknown>) {
  if (typeof value.id !== 'string' || typeof value.type !== 'string' || value.type === 'session')
    return null;
  const role = (value.message as { role?: unknown } | undefined)?.role;
  return {
    id: value.id,
    parent: typeof value.parentId === 'string' ? value.parentId : null,
    type: value.type,
    ...(typeof role === 'string' && role ? { role } : {}),
  };
}
function outputOf(message: Record<string, unknown>, entry: string) {
  return outputFrom(piOutput(message), entry);
}
