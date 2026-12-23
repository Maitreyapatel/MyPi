// A session that reads and then hands in one thing (0.35, STEP3 A3): the draft of an answer, and the
// plan for a teammate's request. Its agent can search the person's notes (those `draftSources`
// lists) and, when it is given a repository, read a copy of its committed files. It has no shell, no
// web and no tool that writes. What it read is counted here, and nothing of it is logged.
import { rm } from 'node:fs/promises';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ModelRequest } from '@mypi/assistant';
import { runCliAgent } from '@mypi/harness';
import { retrievalParams, retrieveItems, retrieveSummaries, today } from '@mypi/memory';
import {
  openReadingCopy,
  readingPath,
  removeStaleReadings,
  runAgent,
  type AgentOptions,
  type AgentResult,
  type ModelChoice,
  type ReadingCopy,
} from '@mypi/research';
import { agentLine, errorMessage, isOtherAgent } from '@mypi/shared';
import { noteWords, type DraftSources, type TeamSync } from '@mypi/team';
import { Type, type TSchema } from 'typebox';
import { launcher } from '../agents/config.js';
import { hearSession, type HeardModel } from '../model-health.js';
import { summaryNote } from './answer.js';

/** How long a session may take, and how many tools it may use, the one that hands in included. */
export const SESSION_LIMITS = { ms: 4 * 60_000, calls: 16 };
/** What one search returns at most. */
const FOUND = 12;

export interface ReadSessionDeps {
  sync: TeamSync;
  /** Pi's folder, for its model and sign-in. */
  agentDir: string;
  /** MyPi's folder for copies of repositories. */
  worktrees: string;
  limits?: { ms: number; calls: number };
  /** Who runs the session. Left out: Pi, or the agent the model names. */
  agent?: (options: AgentOptions) => Promise<AgentResult>;
  /** Hears what came of the session's model calls. */
  heard?: HeardModel;
}
export interface ReadSessionInput {
  /** The only notes and summaries it can find. */
  sources: DraftSources;
  /** The repository it may read a copy of, or null; `commit`: of that one, not of what is checked out. */
  repo: string | null;
  commit?: string | undefined;
  model: ModelChoice;
  request: ModelRequest;
  /** The tool that hands in the result and ends the session. */
  submit: { name: string; description: string; parameters: TSchema };
}
/** A note or summary the session was shown, by the number it had there. */
export interface ReadSource {
  n: number;
  kind: 'note' | 'summary';
  id: number;
  private: boolean;
}
export interface ReadSession {
  /** What was handed in, as it came. Null: nothing was. */
  handedIn: Record<string, unknown> | null;
  /** Why nothing was handed in. */
  why: 'time' | 'failed' | 'stopped' | 'nothing' | null;
  /** Every note and summary it was shown, in the order of their numbers. */
  sources: ReadSource[];
  /** Every file it was shown words of, with the file's words. */
  files: ReadonlyMap<string, string>;
}

/** `note_search`: only in the notes and summaries of `sources`, each with one number for good. */
function noteSearch(sync: TeamSync, sources: DraftSources, shown: ReadSource[]): ToolDefinition {
  const { db, embedder, vectors } = sync.options.memory;
  const notes = new Map(sources.notes.map((note) => [note.id, note]));
  const summaries = new Set(sources.summaries.map((s) => s.id));
  const numbered = (source: Omit<ReadSource, 'n'>) => {
    const known = shown.find((s) => s.kind === source.kind && s.id === source.id);
    if (known) return known.n;
    shown.push({ n: shown.length + 1, ...source });
    return shown.length;
  };
  const line = (n: number, what: string | null, at: number, text: string) =>
    `[${n}] ${[what && agentLine(what), at > 0 && today(at)].filter(Boolean).join(', ')}: ${agentLine(text)}`;
  return defineTool({
    name: 'note_search',
    label: 'Search notes',
    description:
      "Search the person's notes and session summaries by words or meaning. Each result has a number to cite.",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 1000 }) }),
    async execute(_id, { query }) {
      const found = await retrieveItems(db, {
        project: null,
        everywhere: true,
        query,
        only: new Set(notes.keys()),
        embedder,
        vectors,
        loose: true,
        params: { ...retrievalParams(db), tau: 0.05, cosGate: 0.2 },
      });
      const lines = found.slice(0, FOUND).flatMap(({ item }) => {
        const note = notes.get(item.id);
        const words = note && noteWords(sync, { id: note.id, onServer: !note.private });
        if (!words) return [];
        const n = numbered({ kind: 'note', id: note.id, private: note.private });
        return [line(n, words.project, words.at, words.text)];
      });
      for (const episode of retrieveSummaries(db, { query, only: summaries })) {
        const { text, project, at } = summaryNote(sync, episode);
        const n = numbered({ kind: 'summary', id: episode.id, private: true });
        lines.push(line(n, project ? `${project}, a session` : 'a session', at, text));
      }
      return {
        content: [{ type: 'text', text: lines.join('\n') || 'Nothing found. Try other words.' }],
        details: undefined,
      };
    },
  }) as unknown as ToolDefinition;
}

/** Run one session. The copy it read is removed before this returns, however it ends. */
export async function readSession(
  deps: ReadSessionDeps,
  input: ReadSessionInput,
  signal?: AbortSignal,
): Promise<ReadSession> {
  const { sync, limits = SESSION_LIMITS } = deps;
  const shown: ReadSource[] = [];
  let handedIn: Record<string, unknown> | null = null;
  let calls = 0;
  let copy: ReadingCopy | null = null;
  const root = readingPath(deps.worktrees);
  const scratch = `${root}-agent`;
  // Without its copy a session still has the notes.
  await removeStaleReadings(deps.worktrees);
  if (input.repo) copy = await openReadingCopy(input.repo, root, input.commit).catch(() => null);
  try {
    /** The last call is kept for handing in. */
    const counted = (tool: ToolDefinition): ToolDefinition => ({
      ...tool,
      execute: async (...args) => {
        if (++calls >= limits.calls)
          throw new Error(`That was the last look-up. Call ${input.submit.name} now.`);
        return tool.execute(...args);
      },
    });
    const submit = defineTool({
      ...input.submit,
      label: 'Hand in',
      async execute(_id, params) {
        handedIn ??= params as Record<string, unknown>;
        return { content: [{ type: 'text', text: 'Done.' }], details: undefined, terminate: true };
      },
    }) as unknown as ToolDefinition;
    const provider = input.model.provider;
    const agent =
      deps.agent ??
      (isOtherAgent(provider)
        ? (options: AgentOptions) => runCliAgent(provider, options, { launcher: launcher() })
        : runAgent);
    const result = await agent({
      agentDir: deps.agentDir,
      scratch,
      model: input.model,
      cwd: copy?.root ?? scratch,
      system: input.request.system,
      prompt: input.request.user,
      nudge: `Call ${input.submit.name} now with what you have.`,
      done: () => handedIn !== null,
      tools: [
        ...[noteSearch(sync, input.sources, shown), ...(copy?.tools ?? [])].map(counted),
        submit,
      ],
      timeoutMs: limits.ms,
      // Look-ups past the limit are refused above. This stops an agent that goes on asking.
      maxToolCalls: limits.calls + 4,
      ...(signal ? { signal } : {}),
    }).catch((error: unknown) => {
      deps.heard?.(input.model, errorMessage(error));
      return null;
    });
    if (result) hearSession(deps.heard, input.model, result);
    return {
      handedIn,
      why: handedIn
        ? null
        : signal?.aborted
          ? 'stopped'
          : result?.timedOut
            ? 'time'
            : !result || result.error
              ? 'failed'
              : 'nothing',
      sources: shown,
      files: new Map(copy?.shown),
    };
  } finally {
    await copy?.close();
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}
