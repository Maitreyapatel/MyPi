// A second look at an answer that went by itself, for its person only (0.35, STEP3 A3b). The answer was
// made from what the asker may have. A note they may not have can still change it: "the field is called
// status", while a private note says that it gets another name in January. The asker never learns that
// there is such a note. Its person does, as a draft of what they may want to add.
//
// It begins once the server has the answer, and calls nothing there. What it finds, and that it was
// taken at all, stays on this computer (`drafts.ts`). Nothing here logs a word of it.
import { lookRequest } from '@mypi/assistant';
import {
  parseJsonLoose,
  retrievalParams,
  retrieveItems,
  retrieveSummaries,
  type Row,
} from '@mypi/memory';
import {
  cleanLines,
  redact,
  THREAD_LIMITS,
  truncate,
  type ThreadDetail,
  type ThreadMessage,
} from '@mypi/shared';
import { answerSources, draftSources, noteWords, type TeamSync } from '@mypi/team';
import { chatModelRef, contextLlm, type ModelSettings } from '../models.js';
import type { Draft, Drafted } from './answer-draft.js';
import {
  ANSWER_MS,
  ANSWER_NOTES,
  ANSWER_SUMMARIES,
  askedIn,
  summaryNote,
  type AnswerDeps,
  type UsedSource,
} from './answer.js';

export interface LookDeps extends AnswerDeps {
  /** Take one of the day's drafts, or say that none is left. Asked only when a model would be. */
  take: () => boolean;
}
type Used = Draft['used'][number];

/** What the answer was made from (`agent_answers`): that is no news to it. */
function hadIn(sync: TeamSync, answer: string): Set<string> {
  const row = sync.db.prepare('SELECT used FROM agent_answers WHERE message = ?').get(answer) as
    | Row
    | undefined;
  const used = row ? (JSON.parse(String(row.used)) as UsedSource[]) : [];
  return new Set(used.map((source) => `${source.kind} ${source.id}`));
}
/**
 * The person's notes and summaries about the question that the answer could not have: private, or not
 * given to this asker. With a floor, unlike an answer's own search: near enough in meaning, or two words
 * of the question. Best first.
 */
async function lacked(
  sync: TeamSync,
  { thread, reads, answer }: { thread: ThreadDetail; reads: readonly string[]; answer: string },
  question: string,
) {
  const { db, embedder, vectors } = sync.options.memory;
  const all = draftSources(sync, thread);
  const had = hadIn(sync, answer);
  const could = answerSources(sync, { team: thread.team, asker: thread.asker, reads });
  for (const { id } of could.notes) had.add(`note ${id}`);
  for (const { id } of could.summaries) had.add(`summary ${id}`);
  const notes = new Map(
    all.notes.filter(({ id }) => !had.has(`note ${id}`)).map((note) => [note.id, note]),
  );
  const summaries = retrieveSummaries(db, {
    query: question,
    only: new Set(all.summaries.map((s) => s.id).filter((id) => !had.has(`summary ${id}`))),
    limit: ANSWER_SUMMARIES,
  });
  const found = await retrieveItems(db, {
    project: null,
    everywhere: true,
    query: question,
    only: new Set(notes.keys()),
    embedder,
    vectors,
    params: { ...retrievalParams(db), tau: 0 },
  });
  const near = found.flatMap(({ item }) => {
    const note = notes.get(item.id);
    const words = note && noteWords(sync, { id: note.id, onServer: !note.private });
    return words ? [{ kind: 'note' as const, id: note.id, private: note.private, words }] : [];
  });
  return [
    ...near.slice(0, ANSWER_NOTES - summaries.length),
    ...summaries.map((e) => ({
      kind: 'summary' as const,
      id: e.id,
      private: true,
      words: summaryNote(sync, e),
    })),
  ];
}
/** What the model says there is to add, and from which of its notes; null for nothing. */
function readLook(raw: string): { text: string; cites: number[] } | null {
  try {
    const { add, text, cites } = parseJsonLoose(raw) as Record<string, unknown>;
    const said =
      typeof text === 'string' ? truncate(redact(cleanLines(text)), THREAD_LIMITS.text) : '';
    return add === true && said ? { text: said, cites: Array.isArray(cites) ? cites : [] } : null;
  } catch {
    return null;
  }
}

/**
 * Look again at the answer that is the last word of this thread. One call with no tools, and none when
 * no note is about the question. Nothing is sent, stored or logged here.
 */
export async function composeLook(
  deps: LookDeps,
  { thread, reads }: { thread: ThreadDetail; reads: readonly string[] },
  signal?: AbortSignal,
): Promise<Drafted> {
  const { sync, heard } = deps;
  const answer = thread.messages.at(-1) as ThreadMessage | undefined;
  const question = askedIn(sync, { ...thread, messages: thread.messages.slice(0, -1) });
  if (!question || answer?.author !== sync.me || answer.via !== 'mypi') return { none: 'off' };
  const notes = await lacked(sync, { thread, reads, answer: answer.id }, question.question);
  if (!notes.length) return { none: 'nothing' };

  const model =
    deps.llm ?? ((r) => contextLlm(deps.agentDir, r, { alone: true, ...(heard && { heard }) }));
  const ref = chatModelRef(sync.options.memory.settings() as ModelSettings);
  const llm = await model(ref).catch(() => null);
  if (!llm) return { none: 'no-model' };
  if (!deps.take()) return { none: 'day-limit' };
  const request = lookRequest({
    ...question,
    answer: answer.text,
    notes: notes.map(({ words }) => words),
  });
  const late = AbortSignal.timeout(ANSWER_MS);
  const said = await llm
    .complete(request.system, request.user, signal ? AbortSignal.any([signal, late]) : late)
    .catch(() => null);
  if (!said) return { none: 'failed' };
  const look = readLook(said.text);
  if (!look) return { none: 'nothing' };
  // A model that names no note, or none it was given, says nothing of where this comes from: then it
  // may be from any of them.
  const named = notes.map((_, i) => look.cites.includes(i + 1));
  const used = notes.map(
    ({ kind, id, private: isPrivate }, i): Used => ({
      kind,
      id,
      private: isPrivate,
      cited: named.includes(true) ? named[i]! : true,
    }),
  );
  return {
    draft: { text: look.text, used, page: false, project: null, files: [], copied: [] },
  };
}
