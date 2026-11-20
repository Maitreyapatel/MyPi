import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { agentSessionId, stripRecall, truncate } from '@mypi/shared';
import { firstLine, record, string, time, type SessionSource, type SourceEntry } from './types.js';

/** Text Claude Code puts into a user turn itself: slash commands, their output, reminders, alerts. */
export const INJECTED =
  /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|task-notification|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)>/;
export const clean = (text: string) =>
  stripRecall(text)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '')
    .trim();
const READS = new Set(['Read', 'Grep', 'Glob', 'LS', 'ToolSearch', 'TodoWrite', 'TodoRead']);
function condense(name: string, input: Record<string, unknown>): string | null {
  if (name === 'Bash') return `$ ${truncate(string(input.command).replace(/\s+/g, ' '), 200)}`;
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name))
    return `(edit ${string(input.file_path) || string(input.notebook_path)})`;
  if (READS.has(name) || name.startsWith('mcp__mypi__')) return null;
  return `(tool ${name})`;
}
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
    const base = cwd ? { cwd } : {};
    if ((line.type !== 'user' && line.type !== 'assistant') || line.isSidechain) return base;
    const id = string(line.uuid);
    const at = time(line.timestamp);
    const message = record(line.message);
    if (!id) return base;
    const entries: SourceEntry[] = [];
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
      for (const raw of Array.isArray(parts) ? parts : []) {
        const part = record(raw);
        if (part.type === 'text') {
          const kept = clean(string(part.text));
          if (!kept || INJECTED.test(kept) || kept.startsWith('[Request interrupted')) continue;
          entries.push({ id: `${id}:${entries.length}`, at, kind: 'user', text: kept });
        } else if (part.type === 'tool_result' && part.is_error) {
          const body = part.content;
          const text =
            typeof body === 'string'
              ? body
              : (Array.isArray(body) ? body : []).map((b) => string(record(b).text)).join('\n');
          const first = firstLine(text);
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
        }
      }
    }
    // One user turn may hold several text parts; keep the id of a lone part as the line's uuid.
    if (entries.length === 1) entries[0]!.id = id;
    return { ...base, entries };
  },
};
