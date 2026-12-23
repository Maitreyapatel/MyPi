// The answer your MyPi sends a teammate by itself (0.35, STEP3 A2). Code picks what the model may
// read (`answerSources`), one call answers from that and nothing else (`answerRequest`), and code
// decides whether the answer goes out. In every other case the question goes to its person.
import {
  answerRequest,
  summaryWords,
  type AskedQuestion,
  type EarlierMessage,
  type RequestNote,
} from '@mypi/assistant';
import { answersAlone } from '@mypi/harness';
import {
  callsToday,
  countBudget,
  parseJsonLoose,
  retrievalParams,
  retrieveItems,
  retrieveSummaries,
  today,
  transaction,
  type Llm,
  type Row,
} from '@mypi/memory';
import {
  cleanLines,
  findSecret,
  forTeam,
  messageProblem,
  serverText,
  type Episode,
  type ThreadDetail,
  type ThreadSource,
} from '@mypi/shared';
import {
  answerSources,
  mayName,
  noteWords,
  pageOf,
  useOf,
  type AnswerSources,
  type NoteWords,
  type SourceWhy,
  type TeamSync,
} from '@mypi/team';
import type { HeardModel } from '../model-health.js';
import { chatModelRef, contextLlm, type ModelSettings } from '../models.js';

/** The notes and session summaries one answer may be made from, the summaries at most 3 of them. */
export const ANSWER_NOTES = 12;
export const ANSWER_SUMMARIES = 3;
/** The longest answer that goes by itself, in characters. */
export const ANSWER_LENGTH = 2000;
/** Answers a day for one asker that held anything only a "who gets more" rule opens. */
export const OPENED_PER_DAY = 10;
/** Model calls a day for each answer that may go: most questions cost one, also those passed on. */
export const CALLS_PER_ANSWER = 3;
/** How long the one call may take. */
export const ANSWER_MS = 120_000;

/** Why a question goes to its person. For this computer only: the asker never learns it. */
export type PassReason =
  /** It is no question to you, or the last word in the thread is not the asker's. */
  | 'no-question'
  /** Your MyPi does not answer this person in this team. */
  | 'off'
  /** There is nothing they may have an answer from. No model was called. */
  | 'no-source'
  /** Codex would add its own AGENTS.md (`answersAlone`). */
  | 'agent-not-alone'
  | 'day-limit'
  | 'asker-limit'
  /** The day's model calls are used up, so there is no draft either. */
  | 'call-limit'
  | 'no-model'
  | 'model-failed'
  | 'unreadable'
  | 'not-covered'
  | 'no-cite'
  | 'empty'
  | 'secret'
  | 'too-long'
  /** A rule, a note or the page changed while the model was at it. */
  | 'changed'
  /** The server would refuse the message. */
  | 'not-sendable';
/** One thing an answer was made from, as this computer keeps it (`agent_answers.used`). */
export interface UsedSource {
  kind: 'note' | 'summary' | 'page';
  id?: number;
  why?: SourceWhy;
  /** The answer names it as a source. The others were only read. */
  cited: boolean;
}
export type Answered =
  | {
      send: { text: string; sources: ThreadSource[] };
      kept: { used: UsedSource[]; opened: boolean };
    }
  | { pass: PassReason };
export interface AnswerDeps {
  sync: TeamSync;
  /** Pi's folder, for its model and sign-in. */
  agentDir: string;
  /** The model behind a setting. Tests and the test set give their own. */
  llm?: (ref: string | null) => Promise<Llm | null>;
  /** Hears what came of the model call. */
  heard?: HeardModel;
}

/** The question of a thread, or null when there is none for you to answer. */
export function askedIn(sync: TeamSync, thread: ThreadDetail): AskedQuestion | null {
  const last = thread.messages.at(-1);
  if (thread.owner !== sync.me || !sync.me || last?.author !== thread.asker) return null;
  // Who wrote a message is its author. What the asker says of itself (`via`) is not trusted.
  const earlier = thread.messages
    .slice(0, -1)
    .flatMap((m): EarlierMessage[] =>
      m.author === thread.asker
        ? [{ from: 'asker', text: m.text }]
        : m.author === thread.owner
          ? [{ from: m.via === 'mypi' ? 'mypi' : 'person', text: m.text }]
          : [],
    );
  return {
    person: sync.link?.user.name ?? '',
    asker: thread.askerName,
    question: last.text,
    project: askedAbout(sync, thread),
    earlier,
    page: pageText(sync),
  };
}
/**
 * The project a thread is about, by the name its team gives it. A server shows the person asked its
 * key only for a project of this team they are in. None for one they set to never.
 */
function askedAbout(sync: TeamSync, { team, project }: ThreadDetail): string | null {
  const row = sync
    .allProjects()
    .find((p) => project && p.remote === project && p.workspace === team && !p.personal);
  return row && useOf(sync, row.remote) !== 'never' ? serverText(row.name) || null : null;
}
/** Your page. One that came from another computer with a secret in it counts as none. */
function pageText(sync: TeamSync): string | null {
  const text = pageOf(sync)?.text;
  return text && !findSecret(text) ? text : null;
}

/** A session summary as a source: its words, and its project when that is a team's. */
export function summaryNote(sync: TeamSync, e: Episode): RequestNote {
  const project = sync.teamOf(e.project);
  return {
    text: summaryWords(e),
    project: project && !project.personal ? serverText(project.name) || null : null,
    at: e.ended ?? e.started ?? 0,
  };
}
/** One numbered source of the request. The page has no `id`. */
type Given =
  | { kind: 'note'; id: number; why: SourceWhy; words: NoteWords }
  | { kind: 'summary'; id: number; why: 'opened'; words: RequestNote }
  | { kind: 'page' };
/**
 * The notes of a set that are about a question: near enough in meaning, or with two of its words. It is the
 * floor for what is private: only that is read for a question. Best first.
 */
export async function notesAbout(
  sync: TeamSync,
  question: string,
  only: ReadonlySet<number>,
): Promise<number[]> {
  if (!only.size) return [];
  const { db, embedder, vectors } = sync.options.memory;
  const found = await retrieveItems(db, {
    project: null,
    everywhere: true,
    query: question,
    only,
    embedder,
    vectors,
    params: { ...retrievalParams(db), tau: 0 },
  });
  return found.map(({ item }) => item.id);
}
/** The notes and summaries of the set for this question, best first. */
async function pick(sync: TeamSync, sources: AnswerSources, question: string): Promise<Given[]> {
  const { db, embedder, vectors } = sync.options.memory;
  const summaries = retrieveSummaries(db, {
    query: question,
    only: new Set(sources.summaries.map((s) => s.id)),
    limit: ANSWER_SUMMARIES,
  });
  const listed = new Map(sources.notes.map((note) => [note.id, note]));
  // What only a "who gets more" rule opens is private: the model reads it for a question it is about, and
  // never because there is a place left. This comes first, so the others are not searched among it.
  const opened = sources.notes.filter((note) => note.why === 'opened').map((note) => note.id);
  const about = new Set(await notesAbout(sync, question, new Set(opened)));
  for (const id of opened) if (!about.has(id)) listed.delete(id);
  const found = await retrieveItems(db, {
    project: null,
    everywhere: true,
    query: question,
    only: new Set(listed.keys()),
    embedder,
    vectors,
    // No floor for what teammates have: they ask in words of their own, and the note that answers may
    // share none with them. So the nearest go, and the model says whether they cover it.
    all: true,
    params: { ...retrievalParams(db), tau: 0 },
  });
  // Without the search model (a new computer), only shared words find a note, and "prices" does not
  // find "amounts". So the places left go to the newest shared notes: a small set goes whole.
  const near = found.map(({ item }) => item.id);
  const rest = [...listed.values()]
    .filter((note) => note.why !== 'opened' && !near.includes(note.id))
    .map((note) => note.id)
    .sort((a, b) => b - a);
  const notes: Given[] = [];
  for (const id of [...near, ...rest]) {
    if (notes.length === ANSWER_NOTES - summaries.length) break;
    const note = listed.get(id);
    const words = note && noteWords(sync, note);
    if (words) notes.push({ kind: 'note', id: note.id, why: note.why, words });
  }
  return [
    ...notes,
    ...summaries.map(
      (e): Given => ({ kind: 'summary', id: e.id, why: 'opened', words: summaryNote(sync, e) }),
    ),
  ];
}
const isOpened = (source: Given) => source.kind !== 'page' && source.why === 'opened';

/** The answers that may go by themselves in a day. With 0 every question comes to the person. */
export const answersPerDay = (sync: TeamSync) =>
  (sync.options.memory.settings() as { agentAnswersPerDay?: number }).agentAnswersPerDay ?? 40;
/**
 * Take one of the day's model calls for answers, or say that none is left. It is counted before the
 * call, whatever comes of it: a computer that stops in the middle, again and again, stays within it.
 */
function takeCall(sync: TeamSync): boolean {
  return transaction(sync.db, () => {
    if (callsToday(sync.db, 'answer') >= CALLS_PER_ANSWER * answersPerDay(sync)) return false;
    countBudget(sync.db, 'answer', {});
    return true;
  });
}
/** Which of the day's limits is reached, counted from the answers that went out (`keepAnswer`). */
export function answerLimit(
  sync: TeamSync,
  { asker, opened, now = Date.now() }: { asker: string; opened: boolean; now?: number },
): 'day-limit' | 'asker-limit' | null {
  const from = Date.parse(today(now));
  const count = (where: string, ...values: string[]) =>
    Number(
      (
        sync.db
          .prepare(`SELECT count(*) AS n FROM agent_answers WHERE at >= ? ${where}`)
          .get(from, ...values) as Row
      ).n,
    );
  if (count('') >= answersPerDay(sync)) return 'day-limit';
  return opened && count('AND opened = 1 AND asker = ?', asker) >= OPENED_PER_DAY
    ? 'asker-limit'
    : null;
}
/** Remember an answer that went out, for the day's limits and for "What it did". Never synced. */
export function keepAnswer(
  sync: TeamSync,
  answer: {
    message: string;
    thread: string;
    asker: string;
    kept: { used: UsedSource[]; opened: boolean };
    at?: number;
  },
) {
  sync.db
    .prepare(
      `INSERT OR IGNORE INTO agent_answers(message, thread, asker, used, opened, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      answer.message,
      answer.thread,
      answer.asker,
      JSON.stringify(answer.kept.used),
      Number(answer.kept.opened),
      answer.at ?? Date.now(),
    );
}

/** What the model answered, or null when it is not the JSON it was asked for. */
function readReply(raw: string): { covered: boolean; answer: string; cites: number[] } | null {
  try {
    const reply = parseJsonLoose(raw) as Record<string, unknown>;
    // "partly" is no answer: the person would never hear that the rest is open.
    if (typeof reply.covered !== 'boolean' && reply.covered !== 'partly') return null;
    return {
      covered: reply.covered === true,
      // As it would go out: no character that hides text, and home folders as ~.
      answer: forTeam(cleanLines(typeof reply.answer === 'string' ? reply.answer : '')),
      cites: Array.isArray(reply.cites) ? reply.cites.filter((n) => Number.isInteger(n)) : [],
    };
  } catch {
    return null;
  }
}
/**
 * The sources under the answer. A shared note is quoted with its project and date. What a "who gets
 * more" rule opened is only "one of Ben's own notes", once, however many it was.
 */
function threadSources(cited: Given[]): ThreadSource[] {
  const quoted = cited.flatMap((source): ThreadSource[] =>
    source.kind === 'note' && !isOpened(source)
      ? [
          {
            kind: 'note',
            uid: source.words.uid,
            project: source.words.project ?? '',
            text: source.words.text,
            at: source.words.at,
          },
        ]
      : [],
  );
  return [
    ...quoted,
    ...(cited.some(isOpened) ? [{ kind: 'own' } as const] : []),
    ...(cited.some((source) => source.kind === 'page') ? [{ kind: 'page' } as const] : []),
  ];
}

/**
 * Answer the last message of a thread, or say why it goes to its person. `reads` is what the server
 * said with the claim: the projects of the team the asker can read. Nothing is sent or kept here.
 */
export async function composeAnswer(
  deps: AnswerDeps,
  { thread, reads }: { thread: ThreadDetail; reads: readonly string[] },
  signal?: AbortSignal,
): Promise<Answered> {
  const { sync } = deps;
  const question = askedIn(sync, thread);
  if (!question || thread.kind !== 'ask') return { pass: 'no-question' };
  const allowed = () => answerSources(sync, { team: thread.team, asker: thread.asker, reads });
  const sources = allowed();
  if (!sources.page) return { pass: 'off' };

  const notes = await pick(sync, sources, question.question);
  if (!notes.length && !question.page) return { pass: 'no-source' };
  const given: Given[] = question.page ? [...notes, { kind: 'page' }] : notes;
  const opened = given.some(isOpened);
  const limit = () => answerLimit(sync, { asker: thread.asker, opened });
  const ref = chatModelRef(sync.options.memory.settings() as ModelSettings);
  const alone = () => answersAlone(ref);
  if (!alone()) return { pass: 'agent-not-alone' };
  const reached = limit();
  if (reached) return { pass: reached };

  const request = answerRequest({
    ...question,
    // To someone who cannot read that project its name would say that it is there.
    project:
      thread.project && mayName(sync, { ...thread, reads }, thread.project)
        ? question.project
        : null,
    notes: notes.flatMap((source) => (source.kind === 'page' ? [] : [source.words])),
  });
  const { heard } = deps;
  const model =
    deps.llm ?? ((r) => contextLlm(deps.agentDir, r, { alone: true, ...(heard && { heard }) }));
  const llm = await model(ref).catch(() => null);
  if (!llm) return { pass: 'no-model' };
  if (!takeCall(sync)) return { pass: 'call-limit' };
  const late = AbortSignal.timeout(ANSWER_MS);
  const said = await llm
    .complete(request.system, request.user, signal ? AbortSignal.any([signal, late]) : late)
    .catch(() => null);
  if (!said) return { pass: 'model-failed' };
  const reply = readReply(said.text);
  if (!reply) return { pass: 'unreadable' };

  // The numbers of the request: its first source is 1.
  const cited = given.filter((_, i) => reply.cites.includes(i + 1));
  const send = { text: reply.answer, sources: threadSources(cited) };
  /** It is sent only when all of these hold. The first that does not is the reason it is not. */
  const holds: [PassReason, () => boolean][] = [
    ['agent-not-alone', alone],
    ['changed', () => stillAllowed(sync, given, question.page, allowed())],
    ['not-covered', () => reply.covered],
    ['no-cite', () => cited.length > 0],
    ['empty', () => send.text !== ''],
    ['secret', () => !findSecret(send.text)],
    ['too-long', () => send.text.length <= ANSWER_LENGTH],
    ['day-limit', () => limit() !== 'day-limit'],
    ['asker-limit', () => limit() !== 'asker-limit'],
    ['not-sendable', () => !messageProblem({ id: ANY_ID, via: 'mypi', ...send }, 'owner')],
  ];
  const broken = holds.find(([, check]) => !check());
  if (broken) return { pass: broken[0] };
  return {
    send,
    kept: {
      opened,
      used: given.map((source) => ({
        kind: source.kind,
        ...(source.kind === 'page' ? {} : { id: source.id, why: source.why }),
        cited: cited.includes(source),
      })),
    },
  };
}
/** An id of the right form, to try a message that has none yet. */
const ANY_ID = `tm_${'0'.repeat(16)}`;
/** Everything the model read may still be used for this asker, for the same reason as before. */
function stillAllowed(sync: TeamSync, given: Given[], page: string | null, now: AnswerSources) {
  const notes = new Map(now.notes.map((note) => [note.id, note.why]));
  const summaries = new Set(now.summaries.map((s) => s.id));
  return (
    now.page &&
    given.every((source) =>
      source.kind === 'note'
        ? notes.get(source.id) === source.why
        : source.kind === 'summary'
          ? summaries.has(source.id)
          : pageText(sync) === page,
    )
  );
}
