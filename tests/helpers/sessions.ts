import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Synthetic transcripts in the shapes Claude Code and Codex write (no real content). */
let n = 0;
const at = (minute: number) => new Date(Date.UTC(2026, 10, 15, 10, minute)).toISOString();
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
export const claude = {
  user: (text: string, extra: Record<string, unknown> = {}) => ({
    type: 'user',
    uuid: uuid(),
    timestamp: at(n),
    message: { role: 'user', content: text },
    promptSource: 'typed',
    ...extra,
  }),
  assistant: (blocks: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
    type: 'assistant',
    uuid: uuid(),
    timestamp: at(n),
    message: { role: 'assistant', content: blocks },
    ...extra,
  }),
  text: (text: string) => ({ type: 'text', text }),
  tool: (name: string, input: Record<string, unknown>) => ({
    type: 'tool_use',
    id: uuid(),
    name,
    input,
  }),
  error: (text: string) => ({
    type: 'user',
    uuid: uuid(),
    timestamp: at(n),
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: text }],
    },
  }),
  hook: (text: string) => ({
    type: 'attachment',
    uuid: uuid(),
    timestamp: at(n),
    attachment: { type: 'hook_additional_context', content: [text] },
  }),
};
/** Write `<root>/<folder>/<id>.jsonl`; every conversation line gets the session's cwd. */
export async function writeClaudeSession(
  root: string,
  id: string,
  cwd: string,
  lines: Record<string, unknown>[],
) {
  const dir = join(root, cwd.replace(/[/.]/g, '-'));
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  const body = lines.map((l) => JSON.stringify({ sessionId: id, cwd, isSidechain: false, ...l }));
  await writeFile(file, `${body.join('\n')}\n`);
  return file;
}
let ordinal = 0;
export const codex = {
  meta: (id: string, cwd: string, extra: Record<string, unknown> = {}) => ({
    type: 'session_meta',
    payload: { id, cwd, thread_source: 'user', git: {}, ...extra },
  }),
  item: (item: Record<string, unknown>) => ({
    type: 'event_msg',
    payload: { type: 'item_completed', item: { id: `i${++ordinal}`, ...item } },
  }),
  user: (text: string) => codex.item({ type: 'UserMessage', content: [{ type: 'text', text }] }),
  agent: (text: string) => codex.item({ type: 'AgentMessage', content: [{ type: 'Text', text }] }),
  developer: (text: string) => ({
    type: 'response_item',
    payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] },
  }),
};
/** Write `<root>/2026/11/15/rollout-…-<id>.jsonl`. */
export async function writeCodexRollout(
  root: string,
  id: string,
  lines: Record<string, unknown>[],
) {
  // Codex keeps rollouts in a folder per day, and MyPi skips folders older than it reads: write
  // today's, so the test does not start failing a month after it was written.
  const [y, m, d] = new Date().toISOString().slice(0, 10).split('-') as [string, string, string];
  const dir = join(root, y, m, d);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `rollout-${y}-${m}-${d}T10-00-00-${id}.jsonl`);
  const body = lines.map((l) => JSON.stringify({ timestamp: at(++n), ordinal: ++ordinal, ...l }));
  await writeFile(file, `${body.join('\n')}\n`);
  return file;
}
