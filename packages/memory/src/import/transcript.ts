// A conversation read from OpenCode's database or a chat export, written as a transcript of MyPi's own (0.40). Indexing,
// learning and the Sessions page then read it as they read any session file. It lies in the import's folder, on this
// computer, and holds only what the reader kept: what was said, tool calls condensed, never a tool's output.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { record, string, type SessionSource, type SourceEntry } from '../sources/types.js';
import type { Conversation, ImportAgent } from './conversation.js';

export const TRANSCRIPT = 'mypi-conversation';
const KINDS = new Set<SourceEntry['kind']>(['user', 'assistant', 'tool', 'error', 'summary']);

/** Where a conversation's transcript goes in `dir`: the same name for the same id. */
export const transcriptName = (id: string) =>
  `${createHash('sha256').update(id).digest('hex').slice(0, 24)}.jsonl`;

/** Writes the transcript, whole, and returns its path. */
export async function writeTranscript(dir: string, conversation: Conversation): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const { entries, ...head } = conversation;
  const lines = [
    JSON.stringify({ type: TRANSCRIPT, version: 1, ...head }),
    ...entries.map((entry) => JSON.stringify({ type: 'entry', ...entry })),
  ];
  const path = join(dir, transcriptName(conversation.id));
  await writeFile(path, `${lines.join('\n')}\n`, { mode: 0o600 });
  return path;
}

/** Reads such a transcript; `files` finds none, since an import names each one. */
const source = (agent: ImportAgent): SessionSource => ({
  agent,
  files: async () => [],
  parse(value) {
    const line = record(value);
    if (line.type === TRANSCRIPT) {
      const id = string(line.id);
      if (!id) return {};
      const cwd = string(line.cwd);
      const remote = string(line.remote);
      return {
        session: id,
        at: typeof line.started === 'number' ? line.started : Date.now(),
        ...(cwd ? { cwd } : {}),
        ...(remote ? { remote } : {}),
        ...(line.skip === true ? { skip: true } : {}),
      };
    }
    if (line.type !== 'entry') return {};
    const kind = line.kind as SourceEntry['kind'];
    const id = string(line.id);
    const text = string(line.text);
    if (!id || !text || !KINDS.has(kind)) return {};
    return { entries: [{ id, at: typeof line.at === 'number' ? line.at : 0, kind, text }] };
  },
});
export const IMPORTED_SOURCES: Record<ImportAgent, SessionSource> = {
  opencode: source('opencode'),
  chatgpt: source('chatgpt'),
  claudeai: source('claudeai'),
};
