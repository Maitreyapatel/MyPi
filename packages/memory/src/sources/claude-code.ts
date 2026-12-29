import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { agentSessionId, stripRecall, truncate } from '@mypi/shared';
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

/** Text Claude Code puts into a user turn itself: slash commands, their output, reminders, alerts. */
export const INJECTED =
  /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|task-notification|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)>/;
export const clean = (text: string) =>
  stripRecall(text)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '')
    .trim();
const READS = new Set(['Read', 'Grep', 'Glob', 'LS', 'ToolSearch', 'TodoWrite', 'TodoRead']);
const EDITS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const edited = (input: Record<string, unknown>) =>
  string(input.file_path) || string(input.notebook_path);
function condense(name: string, input: Record<string, unknown>): string | null {
  if (name === 'Bash') return `$ ${truncate(string(input.command).replace(/\s+/g, ' '), 200)}`;
  if (EDITS.includes(name)) return `(edit ${edited(input)})`;
  if (READS.has(name) || name.startsWith('mcp__mypi__')) return null;
  return `(tool ${name})`;
}
/** A shell command or an edit, with the id its result will name (0.33). */
function callOf(part: Record<string, unknown>, at: number): ParsedCall | null {
  const name = string(part.name);
  const input = record(part.input);
  const call = string(part.id) || null;
  if (name === 'Bash' && string(input.command))
    return { call, at, tool: 'shell', command: string(input.command) };
  if (EDITS.includes(name) && edited(input))
    return { call, at, tool: 'edit', paths: [edited(input)] };
  return null;
}
/**
 * The line says its tool call did not run to an end (0.33), as Claude Code 2.1 writes it: a
 * permission that was refused (`toolDenialKind`, or a `permissionDecision` of `reject`), or a
 * command the person stopped (`toolUseResult.interrupted`). The text of such a result is the
 * refuser's own words, so it is not read.
 */
function stopped(line: Record<string, unknown>): boolean {
  const outcome = record(line.toolUseResult ?? line.tool_use_result);
  return (
    Boolean(string(line.toolDenialKind)) ||
    record(line.permissionDecision).decision === 'reject' ||
    outcome.interrupted === true
  );
}
/** Still running when the result was written: nobody can know how it ended. */
const inBackground = (line: Record<string, unknown>) =>
  Boolean(string(record(line.toolUseResult ?? line.tool_use_result).backgroundTaskId));
const bodyText = (body: unknown) =>
  typeof body === 'string'
    ? body
    : (Array.isArray(body) ? body : []).map((b) => string(record(b).text)).join('\n');
/** Claude Code: ~/.claude/projects/<folder>/<session>.jsonl, sub-agent runs in their own folders. */
export const claudeCodeSource: SessionSource = {
  agent: 'claude-code',
  async files(root, since) {
    const out: string[] = [];
    for (const dir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!dir.isDirectory()) continue;
      for (const name of await readdir(join(root, dir.name)).catch(() => [])) {
        if (!name.endsWith('.jsonl')) continue;
        const file = join(root, dir.name, name);
        const info = await stat(file).catch(() => null);
        if (info?.isFile() && info.mtimeMs >= since) out.push(file);
      }
    }
    return out.sort();
  },
  sessionOf: (file) => agentSessionId('claude-code', basename(file, '.jsonl')),
  parse(value) {
    const line = record(value);
    const cwd = string(line.cwd);
    // A detached HEAD is written as `HEAD`: no branch.
    const branch = string(line.gitBranch) === 'HEAD' ? '' : string(line.gitBranch);
    const base = { ...(cwd ? { cwd } : {}), ...(branch ? { branch } : {}) };
    if ((line.type !== 'user' && line.type !== 'assistant') || line.isSidechain) return base;
    const id = string(line.uuid);
    const at = time(line.timestamp);
    const message = record(line.message);
    if (!id) return base;
    const entries: SourceEntry[] = [];
    const calls: ParsedCall[] = [];
    const results: ParsedResult[] = [];
    if (line.type === 'user') {
      if (line.isMeta || line.isVisibleInTranscriptOnly) return base;
      const content = message.content;
      if (line.isCompactSummary) {
        const text = typeof content === 'string' ? content : '';
        return text ? { ...base, entries: [{ id, at, kind: 'summary', text }] } : base;
      }
      const origin = record(line.origin);
      if (line.promptSource === 'system' || (origin.kind && origin.kind !== 'human')) return base;
      const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
      const list = (Array.isArray(parts) ? parts : []).map(record);
      // What the line says of its one result; with several results it could mean any of them.
      const one = list.filter((part) => part.type === 'tool_result').length === 1;
      const interrupted = list.some(
        (part) => part.type === 'text' && string(part.text).startsWith('[Request interrupted'),
      );
      for (const part of list) {
        if (part.type === 'text') {
          const kept = clean(string(part.text));
          if (!kept || INJECTED.test(kept) || kept.startsWith('[Request interrupted')) continue;
          entries.push({ id: `${id}:${entries.length}`, at, kind: 'user', text: kept });
        } else if (part.type === 'tool_result') {
          const text = bodyText(part.content);
          const call = string(part.tool_use_id);
          if (call) {
            // `<tool_use_error>` is Claude Code's own answer for a call it did not run.
            const refused =
              interrupted || (one && stopped(line)) || text.startsWith('<tool_use_error>');
            results.push(
              refused
                ? { call, at, ok: null, why: 'refused' }
                : {
                    call,
                    at,
                    ok: one && inBackground(line) ? null : !part.is_error,
                    ...(text ? { printed: text } : {}),
                  },
            );
          }
          const first = part.is_error ? firstLine(text) : '';
          if (first)
            entries.push({ id: `${id}:${entries.length}`, at, kind: 'error', text: first });
        }
      }
    } else {
      for (const raw of Array.isArray(message.content) ? message.content : []) {
        const part = record(raw);
        if (part.type === 'text') {
          const text = clean(string(part.text));
          if (text) entries.push({ id: `${id}:${entries.length}`, at, kind: 'assistant', text });
        } else if (part.type === 'tool_use') {
          const tool = condense(string(part.name), record(part.input));
          if (tool) entries.push({ id: `${id}:${entries.length}`, at, kind: 'tool', text: tool });
          const call = callOf(part, at);
          if (call) calls.push(call);
        }
      }
    }
    // One user turn may hold several text parts; keep the id of a lone part as the line's uuid.
    if (entries.length === 1) entries[0]!.id = id;
    return {
      ...base,
      entries,
      ...(calls.length ? { calls } : {}),
      ...(results.length ? { results } : {}),
    };
  },
};
