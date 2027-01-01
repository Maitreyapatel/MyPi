// ChatGPT's data export: `conversations.json` (or `conversations-000.json` and on) beside `chat.html`. It has no
// published spec; this follows the shape several public descriptions agree on. Each conversation's messages form a
// tree, as an edit starts a new branch: the branch the person last saw is the one read.
import { resolve } from 'node:path';
import { record, string } from '../../sources/types.js';
import type { SourceEntry } from '../../sources/types.js';
import type { Conversation, ConversationReader } from '../conversation.js';
import { exportHolds, readJsonArray } from './json-array.js';

type Row = Record<string, unknown>;

/** ChatGPT writes seconds, with a fraction. */
const ms = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value > 1e12 ? value : value * 1000)
    : null;

/** The node ids of the visible branch, from the root: up from `current_node`, else down by the last child. */
function branch(mapping: Map<string, Row>, current: string): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  if (mapping.has(current)) {
    for (let id = current; mapping.has(id) && !seen.has(id); id = string(mapping.get(id)!.parent)) {
      seen.add(id);
      path.push(id);
    }
    return path.reverse();
  }
  let id = [...mapping.keys()].find((key) => !mapping.has(string(mapping.get(key)!.parent))) ?? '';
  while (mapping.has(id) && !seen.has(id)) {
    seen.add(id);
    path.push(id);
    const children = mapping.get(id)!.children;
    id = Array.isArray(children) ? string(children[children.length - 1]) : '';
  }
  return path;
}

/** A part that is not text: a picture, a voice turn's words, or some other file. */
function partText(part: unknown): string {
  if (typeof part === 'string') return part;
  const value = record(part);
  const type = string(value.content_type);
  if (type === 'audio_transcription') return string(value.text);
  return type.includes('image') ? '[image]' : '[file]';
}

function conversationOf(path: string, raw: unknown): Conversation | null {
  const value = record(raw);
  const id = string(value.id) || string(value.conversation_id);
  if (!id) return null;
  const mapping = new Map<string, Row>();
  for (const [key, node] of Object.entries(record(value.mapping))) mapping.set(key, record(node));
  const started = ms(value.create_time);
  const entries: SourceEntry[] = [];
  let last = started ?? 0;
  for (const key of branch(mapping, string(value.current_node))) {
    const message = record(mapping.get(key)!.message);
    if (!Object.keys(message).length) continue;
    if (record(message.metadata).is_visually_hidden_from_conversation === true) continue;
    const at = ms(message.create_time) ?? last;
    last = at;
    const author = record(message.author);
    const role = string(author.role);
    if (role === 'tool') {
      // A tool's answer stands for its call. Several in a row from one tool (a search) read as one.
      const name = string(author.name);
      const text = `(tool ${name})`;
      if (name && entries[entries.length - 1]?.text !== text)
        entries.push({ id: key, at, kind: 'tool', text });
      continue;
    }
    if (role !== 'user' && role !== 'assistant') continue;
    // A message the assistant writes to a tool is that tool's call.
    const recipient = string(message.recipient);
    if (role === 'assistant' && recipient && recipient !== 'all') continue;
    const content = record(message.content);
    if (content.content_type !== 'text' && content.content_type !== 'multimodal_text') continue;
    const text = (Array.isArray(content.parts) ? content.parts : [])
      .map(partText)
      .filter((part) => part.trim())
      .join('\n')
      .trim();
    if (text) entries.push({ id: key, at, kind: role, text });
  }
  const title = string(value.title);
  return {
    id: `chatgpt:${id}`,
    agent: 'chatgpt',
    from: resolve(path),
    ...(title ? { title } : {}),
    started: started ?? entries[0]?.at ?? 0,
    entries,
  };
}

export const chatgptReader: ConversationReader = {
  agent: 'chatgpt',
  claims: (path) => exportHolds(path, 'mapping', 'chat_messages'),
  async *read(path, skipped = { count: 0 }) {
    for await (const raw of readJsonArray(path, skipped)) {
      const found = conversationOf(path, raw);
      if (found) yield found;
      else skipped.count++;
    }
  },
};
