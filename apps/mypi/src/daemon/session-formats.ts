// How each agent's transcript becomes the Sessions page's items (0.23). Pi's own format stays in
// session-files.ts; Claude Code and Codex are here. Each format says which lines are entries
// (with their parent, so the page shows the branch that ends at the last one) and turns entries
// into items. Lines it does not know are skipped, never fatal: these formats change often.
import { CLAUDE_INJECTED, cleanClaudeText } from '@mypi/memory';
import {
  partsText,
  plainText,
  stripRecall,
  toolLabel,
  type SessionItem,
  type SessionOutput,
} from '@mypi/shared';

export type FormatName = 'pi' | 'claude' | 'codex';
type Json = Record<string, unknown>;
type Tool = Extract<SessionItem, { kind: 'tool' }>;
export interface EntryOf {
  id: string;
  parent: string | null;
  type: string;
  role?: string;
}
/** What the page gets of each kind of text. */
export const CUT = {
  user: 16 * 1024,
  assistant: 64 * 1024,
  args: 8 * 1024,
  head: 2 * 1024,
  tail: 6 * 1024,
};
export const bytes = (text: string) => Buffer.byteLength(text);
/** Text cut to `max` bytes, on a character boundary. */
export function cut(text: string, max: number): { text: string; cut: boolean } {
  const all = Buffer.from(text);
  if (all.length <= max) return { text, cut: false };
  let end = max;
  while (end > 0 && (all[end]! & 0xc0) === 0x80) end--;
  return { text: all.subarray(0, end).toString('utf8'), cut: true };
}
/** The last `max` bytes of a text, on a character boundary. */
export function tailOf(text: string, max: number) {
  const all = Buffer.from(text);
  if (all.length <= max) return text;
  let start = all.length - max;
  while (start < all.length && (all[start]! & 0xc0) === 0x80) start++;
  return all.subarray(start).toString('utf8');
}
/** A tool's output as the page shows it: the start and the end, and how much there is. */
export function outputFrom(text: string, entry: string): SessionOutput {
  const size = bytes(text);
  if (size <= CUT.head + CUT.tail) return { head: text, tail: '', bytes: size, cut: false, entry };
  return {
    head: cut(text, CUT.head).text,
    tail: tailOf(text, CUT.tail),
    bytes: size,
    cut: true,
    entry,
  };
}
const record = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};
const string = (v: unknown) => (typeof v === 'string' ? v : '');
const timeOf = (v: unknown) => Date.parse(string(v)) || 0;
const marker = (id: string, at: number, text: string): SessionItem => ({
  kind: 'marker',
  id,
  at,
  text,
});
const SUMMARISED = 'Earlier messages were summarised to save room.';
/** `mcp__mypi__memory_search` → `mypi: memory_search`. */
const toolName = (name: string) => {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]}: ${mcp[2]}` : name;
};
function toolItem(id: string, entry: string, at: number, name: string, input: unknown): Tool {
  const shown = plainText(toolName(name));
  const args = cut(plainText(JSON.stringify(input ?? {}, null, 2)), CUT.args);
  return {
    kind: 'tool',
    id,
    entry,
    at,
    name: shown,
    label: toolLabel(shown, input),
    args: args.text,
    ...(args.cut ? { argsCut: true } : {}),
  };
}
/** Which format a file is in, from one of its lines (null: this line does not say). */
export function sniff(value: Json): FormatName | null {
  if (value.type === 'session' && 'version' in value) return 'pi';
  if (value.type === 'session_meta') return 'codex';
  if ('sessionId' in value || 'parentUuid' in value) return 'claude';
  if (typeof value.id === 'string' && 'parentId' in value) return 'pi';
  return null;
}

// Claude Code: ~/.claude/projects/<folder>/<session>.jsonl. Messages, attachments and system
// lines form a tree (`parentUuid`); a compaction starts again from `logicalParentUuid`. One
// reply is written as one line per part (text, thinking, each tool call) under one message id.
// Requests and other bookkeeping lines carry no uuid and are skipped.
const CLAUDE_CHAIN = new Set(['user', 'assistant', 'attachment', 'system']);
export function claudeEntry(value: Json): EntryOf | null {
  if (!CLAUDE_CHAIN.has(string(value.type)) || value.isSidechain === true) return null;
  const id = string(value.uuid);
  if (!id) return null;
  const parent = string(value.parentUuid) || string(value.logicalParentUuid) || null;
  return { id, parent, type: string(value.type), role: string(value.type) };
}
const claudeResultText = (part: Json) => {
  const body = part.content;
  if (typeof body === 'string') return body;
  return (Array.isArray(body) ? body : [])
    .map((b) => (record(b).type === 'text' ? string(record(b).text) : ''))
    .filter(Boolean)
    .join('\n');
};
export function claudeItems(values: Json[], ids: string[]): SessionItem[] {
  const out: SessionItem[] = [];
  const tools = new Map<string, Tool>();
  values.forEach((value, i) => {
    const id = ids[i]!;
    const at = timeOf(value.timestamp);
    const message = record(value.message);
    if (value.type === 'system') {
      if (value.subtype === 'compact_boundary') out.push(marker(id, at, SUMMARISED));
      return;
    }
    if (value.type === 'user') {
      if (value.isMeta || value.isVisibleInTranscriptOnly || value.isCompactSummary) return;
      const content = message.content;
      const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
      const said: string[] = [];
      for (const raw of Array.isArray(parts) ? parts : []) {
        const part = record(raw);
        if (part.type === 'text') {
          const text = cleanClaudeText(string(part.text));
          if (!text || CLAUDE_INJECTED.test(text)) continue;
          if (text.startsWith('[Request interrupted'))
            out.push(marker(`${id}:stop`, at, 'Stopped.'));
          else said.push(text);
        } else if (part.type === 'tool_result') {
          const call = string(part.tool_use_id) || id;
          const output = outputFrom(plainText(claudeResultText(part)), id);
          const known = tools.get(call);
          if (known) {
            known.output = output;
            if (part.is_error === true) known.error = true;
          } else
            out.push({
              kind: 'tool',
              id: call,
              entry: id,
              at,
              name: 'tool',
              label: 'tool',
              args: '',
              output,
              result: true,
              ...(part.is_error === true ? { error: true } : {}),
            });
        }
      }
      const text = cut(plainText(said.join('\n')), CUT.user);
      if (text.text.trim())
        out.push({ kind: 'user', id, at, text: text.text, ...(text.cut ? { cut: true } : {}) });
      return;
    }
    if (value.type !== 'assistant') return;
    const parts = Array.isArray(message.content) ? (message.content as unknown[]).map(record) : [];
    const said = cut(
      plainText(
        cleanClaudeText(
          parts
            .filter((p) => p.type === 'text')
            .map((p) => string(p.text))
            .join('\n'),
        ),
      ),
      CUT.assistant,
    );
    const thinking = parts
      .filter((p) => p.type === 'thinking')
      .map((p) => string(p.thinking))
      .join('\n')
      .trim();
    const error = value.isApiErrorMessage === true ? said.text || 'The model had an error.' : '';
    if (error) out.push({ kind: 'assistant', id, at, text: '', error: plainText(error) });
    else if (said.text.trim() || thinking)
      out.push({
        kind: 'assistant',
        id,
        at,
        text: said.text,
        ...(thinking ? { thinking: cut(plainText(thinking), CUT.assistant).text } : {}),
        ...(said.cut ? { cut: true } : {}),
      });
    for (const part of parts)
      if (part.type === 'tool_use') {
        const tool = toolItem(string(part.id) || `${id}:t`, id, at, string(part.name), part.input);
        tools.set(tool.id, tool);
        out.push(tool);
      }
  });
  return out;
}
export function claudeOutput(value: Json): string {
  const content = record(value.message).content;
  return plainText(
    (Array.isArray(content) ? content : [])
      .map(record)
      .filter((p) => p.type === 'tool_result')
      .map(claudeResultText)
      .join('\n'),
  );
}

// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, one line per event, in order.
// The `item_completed` events are the clean view (messages, commands, edits, tool calls); a
// stopped turn and a compaction become markers. An entry's id is where its line starts.
const CODEX_ITEMS = new Set([
  'UserMessage',
  'AgentMessage',
  'Reasoning',
  'CommandExecution',
  'FileChange',
  'McpToolCall',
  'WebSearch',
]);
export function codexEntry(value: Json, offset: number, previous: string | null): EntryOf | null {
  const payload = record(value.payload);
  const kind =
    value.type === 'compacted'
      ? 'compacted'
      : value.type === 'event_msg' && payload.type === 'turn_aborted'
        ? 'aborted'
        : value.type === 'event_msg' &&
            payload.type === 'item_completed' &&
            CODEX_ITEMS.has(string(record(payload.item).type))
          ? string(record(payload.item).type)
          : null;
  return kind ? { id: `o${offset}`, parent: previous, type: kind } : null;
}
const codexTexts = (content: unknown) =>
  (Array.isArray(content) ? content : [])
    .map((c) => string(record(c).text))
    .filter(Boolean)
    .join('\n');
/** `["/bin/bash", "-lc", "touch a"]` → `touch a`. */
const codexCommand = (command: unknown) => {
  const argv = Array.isArray(command) ? command.map(String) : [];
  if (argv.length >= 3 && ['-lc', '-c'].includes(argv[1]!)) return argv.slice(2).join(' ');
  return argv.length ? argv.join(' ') : string(command);
};
const mcpText = (result: unknown) => codexTexts(record(result).content);
export function codexItems(values: Json[], ids: string[]): SessionItem[] {
  const out: SessionItem[] = [];
  values.forEach((value, i) => {
    const id = ids[i]!;
    const at = timeOf(value.timestamp);
    const payload = record(value.payload);
    if (value.type === 'compacted') return void out.push(marker(id, at, SUMMARISED));
    if (payload.type === 'turn_aborted') return void out.push(marker(id, at, 'Stopped.'));
    const item = record(payload.item);
    switch (item.type) {
      case 'UserMessage': {
        const text = cut(
          plainText(
            stripRecall(codexTexts(item.content))
              .replace(/<\/?send_user_message_question_reply>/g, '')
              .trim(),
          ),
          CUT.user,
        );
        if (text.text)
          out.push({ kind: 'user', id, at, text: text.text, ...(text.cut ? { cut: true } : {}) });
        return;
      }
      case 'AgentMessage': {
        const text = cut(plainText(stripRecall(codexTexts(item.content)).trim()), CUT.assistant);
        if (text.text)
          out.push({
            kind: 'assistant',
            id,
            at,
            text: text.text,
            ...(text.cut ? { cut: true } : {}),
          });
        return;
      }
      case 'Reasoning': {
        const thinking = [codexTexts(item.summary_text ?? item.summary), codexTexts(item.content)]
          .join('\n')
          .trim();
        if (thinking)
          out.push({
            kind: 'assistant',
            id,
            at,
            text: '',
            thinking: cut(plainText(thinking), CUT.assistant).text,
          });
        return;
      }
      case 'CommandExecution': {
        const command = codexCommand(item.command);
        const tool = toolItem(id, id, at, 'bash', { command });
        tool.args = cut(plainText(command), CUT.args).text;
        tool.output = outputFrom(plainText(string(item.aggregated_output)), id);
        const code = Number(item.exit_code ?? 0);
        if (code !== 0 || item.status === 'failed' || item.status === 'declined') tool.error = true;
        out.push(tool);
        return;
      }
      case 'FileChange': {
        const changes = record(item.changes);
        const paths = Object.keys(changes);
        const tool = toolItem(id, id, at, 'edit', { path: paths.join(', ') });
        tool.args = cut(plainText(paths.join('\n')), CUT.args).text;
        tool.output = outputFrom(plainText(codexChanges(changes)), id);
        if (item.status === 'failed' || item.status === 'declined') tool.error = true;
        out.push(tool);
        return;
      }
      case 'McpToolCall': {
        const tool = toolItem(
          id,
          id,
          at,
          `mcp__${string(item.server)}__${string(item.tool)}`,
          item.arguments,
        );
        const failed = item.status === 'failed' || !!item.error;
        tool.output = outputFrom(
          plainText(
            failed
              ? string(record(item.error).message) || mcpText(item.result)
              : mcpText(item.result),
          ),
          id,
        );
        if (failed) tool.error = true;
        out.push(tool);
        return;
      }
      case 'WebSearch':
        out.push(toolItem(id, id, at, 'web_search', { query: string(item.query) }));
        return;
    }
  });
  return out;
}
/** A FileChange's edits as text: each path, then its diff when Codex saved one. */
function codexChanges(changes: Json): string {
  return Object.entries(changes)
    .map(([path, change]) => {
      const c = record(change);
      const diff = string(c.unified_diff) || string(c.diff) || string(c.content);
      return `${path}${c.type ? ` (${string(c.type)})` : ''}${diff ? `\n${diff}` : ''}`;
    })
    .join('\n\n');
}
export function codexOutput(value: Json): string {
  const item = record(record(value.payload).item);
  if (item.type === 'CommandExecution') return plainText(string(item.aggregated_output));
  if (item.type === 'McpToolCall') return plainText(mcpText(item.result));
  if (item.type === 'FileChange') return plainText(codexChanges(record(item.changes)));
  return '';
}
/** Pi's tool result text (images and other parts are left out). */
export function piOutput(message: Json): string {
  if (message.role === 'bashExecution') return plainText(String(message.output ?? ''));
  return plainText(partsText(message.content, '\n'));
}
