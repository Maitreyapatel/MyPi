// Claude.ai's data export: `conversations.json` beside `users.json` and `projects.json`. It has no published spec;
// this follows the shape several public descriptions agree on. Its name is ChatGPT's too: the keys tell them apart.
import { resolve } from 'node:path';
import { record, string } from '../../sources/types.js';
import type { SourceEntry } from '../../sources/types.js';
import type { Conversation, ConversationReader } from '../conversation.js';
import { exportHolds, readJsonArray } from './json-array.js';

const ms = (value: unknown): number | null => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** One line for each file the person attached, by its name. Never what the file holds. */
function attached(message: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const list of [message.attachments, message.files])
    for (const file of Array.isArray(list) ? list : []) {
      const name = string(record(file).file_name) || string(record(file).name);
      if (name) names.add(name);
    }
  return [...names].map((name) => `[attachment ${name}]`);
}

function conversationOf(path: string, raw: unknown): Conversation | null {
  const value = record(raw);
  const uuid = string(value.uuid);
  if (!uuid) return null;
  const started = ms(value.created_at);
  const entries: SourceEntry[] = [];
  const ids = new Set<string>();
  let last = started ?? 0;
  const messages = Array.isArray(value.chat_messages) ? value.chat_messages : [];
  messages.forEach((item, n) => {
    const message = record(item);
    const kind =
      message.sender === 'human' ? 'user' : message.sender === 'assistant' ? 'assistant' : null;
    if (!kind) return;
    const at = ms(message.created_at) ?? last;
    last = at;
    const base = string(message.uuid) || String(n);
    const add = (type: SourceEntry['kind'], text: string) => {
      if (!text) return;
      let id = base;
      for (let k = 1; ids.has(id); k++) id = `${base}:${k}`;
      ids.add(id);
      entries.push({ id, at, kind: type, text });
    };
    // `content` holds the turn in order, tools too. Newer exports put a stand-in for each tool into `text`, so
    // `content` goes first; `text` is read when `content` has none.
    const content = (Array.isArray(message.content) ? message.content : []).map(record);
    const fromContent = content.some((part) => part.type === 'text' && string(part.text).trim());
    let block: string[] = fromContent ? [] : [string(message.text)];
    const flush = () => {
      add(kind, block.join('\n').trim());
      block = [];
    };
    for (const part of content) {
      if (part.type === 'text' && fromContent) block.push(string(part.text));
      else if (part.type === 'tool_use' && string(part.name)) {
        flush();
        add('tool', `(tool ${string(part.name)})`);
      }
    }
    block.push(...attached(message));
    flush();
  });
  const title = string(value.name);
  return {
    id: `claudeai:${uuid}`,
    agent: 'claudeai',
    from: resolve(path),
    ...(title ? { title } : {}),
    started: started ?? entries[0]?.at ?? 0,
    entries,
  };
}

export const claudeAiReader: ConversationReader = {
  agent: 'claudeai',
  claims: (path) => exportHolds(path, 'chat_messages', 'mapping'),
  async *read(path, skipped = { count: 0 }) {
    for await (const raw of readJsonArray(path, skipped)) {
      const found = conversationOf(path, raw);
      if (found) yield found;
      else skipped.count++;
    }
  },
};
