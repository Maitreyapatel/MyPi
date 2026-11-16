import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { agentNote, ago, type MemoryItem } from '@mypi/shared';
import type { Daemon } from './client.js';

interface SearchResult {
  items: MemoryItem[];
  archive: { session: string; role: string; at: number; snippet: string; agent?: string }[];
}
const text = (value: string) => ({
  content: [{ type: 'text' as const, text: value }],
  details: undefined,
});

export function registerMemoryTools(
  pi: ExtensionAPI,
  daemon: Daemon,
  getCwd: () => string,
  onSaved: () => void,
) {
  pi.registerTool({
    name: 'memory_search',
    label: 'Search memory',
    description:
      'Search MyPi memory: notes about this user and project, earlier session summaries, and optionally raw past transcripts. Use when the user refers to earlier work or you need a past decision, command or result.',
    parameters: Type.Object({
      query: Type.String({ description: 'What to look for.' }),
      include_transcripts: Type.Optional(
        Type.Boolean({ description: 'Also search raw past conversations.' }),
      ),
    }),
    async execute(_id, params) {
      const result = await daemon.call<SearchResult>('/memory/search', {
        query: params.query,
        cwd: getCwd(),
        archive: params.include_transcripts ?? false,
      });
      const lines = result.items.map(
        (item) => `[m:${item.id}] ${item.type} · ${ago(item.updated)} — ${item.text}`,
      );
      for (const hit of result.archive)
        lines.push(
          `(transcript ${ago(hit.at)}, ${hit.role}${agentNote(hit.agent)}) ${hit.snippet}`,
        );
      return text(lines.length ? lines.join('\n') : 'No matching memories.');
    },
  });
  pi.registerTool({
    name: 'memory_save',
    label: 'Save to memory',
    description:
      'Save a lasting note to MyPi memory. Use when the user asks you to remember something, or states a durable preference, project convention, decision or lesson. One fact per call, under 200 characters.',
    parameters: Type.Object({
      text: Type.String({ description: 'The note, written to make sense on its own.' }),
      type: Type.Optional(
        Type.Union(
          ['preference', 'convention', 'decision', 'lesson', 'fact', 'command'].map((v) =>
            Type.Literal(v),
          ),
          {
            description: 'Kind of note.',
          },
        ),
      ),
      scope: Type.Optional(
        Type.Union([Type.Literal('user'), Type.Literal('project')], {
          description: '"user" for things true in every project, "project" for this repo.',
        }),
      ),
    }),
    async execute(_id, params) {
      const item = await daemon.call<MemoryItem>('/memory/save', {
        text: params.text,
        cwd: getCwd(),
        source: 'tool',
        ...(params.type ? { type: params.type } : {}),
        ...(params.scope ? { kind: params.scope === 'user' ? 'profile' : 'project' } : {}),
      });
      onSaved();
      return text(
        `Saved as [m:${item.id}] (${item.kind}/${item.type}). The user can undo with /memory undo.`,
      );
    },
  });
  pi.registerTool({
    name: 'memory_forget',
    label: 'Forget memory',
    description:
      'Delete a MyPi memory note by id. Only use when the user asks to forget or delete it.',
    parameters: Type.Object({ id: Type.Integer({ description: 'Note id, e.g. 42 for [m:42].' }) }),
    async execute(_id, params) {
      await daemon.call('/memory/forget', { id: params.id });
      return text(`Forgot [m:${params.id}]. The user can undo with /memory undo.`);
    },
  });
}
