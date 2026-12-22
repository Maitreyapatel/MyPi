// Drafts of your answers (0.35, STEP3 A3), in the table `thread_drafts`. A draft may hold private
// notes and code, so it stays on this computer: no function here sends, logs or syncs one, and the
// views that a teammate's words or an agent can reach (thread-view.ts, `threadView`) never read this
// table. The person sends a draft by `threads/send`, as their own words.
//
// A second look (STEP3 A3b) is a draft too: more to say after an answer that went by itself, because
// of a note the answer could not have. That there is one says that there is such a note. So only the
// page on this computer reads of it (`here`): what a paired browser gets passes through the server.
import { transaction, type Row } from '@mypi/memory';
import {
  forTeam,
  keyKind,
  serverText,
  type DraftSource,
  type ThreadDetail,
  type ThreadDraft,
  type ThreadPage,
  type ThreadSource,
} from '@mypi/shared';
import { rulesFor, useOf } from './agent.js';
import { answerSources, noteWords } from './answer-sources.js';
import type { TeamSync } from './sync.js';
import { lastAsked } from './threads.js';

/** What a draft is, as it is made (`composeDraft`). */
export interface MadeDraft {
  text: string;
  used: { kind: 'note' | 'summary'; id: number; private: boolean; cited: boolean }[];
  page: boolean;
  /** The project whose files it could read, by its key, and those it read. */
  project: string | null;
  files: string[];
  copied: { path: string; text: string }[];
}
/**
 * `wanted`: one is to be written, or is being written now. It is there before the question is passed
 * on, so a computer that stops in between goes on with it. `sent`: on its way to the server.
 */
type DraftState = 'wanted' | 'ready' | 'sent';
/** `ask`: the draft of an answer. `look`: a second look at an answer that went by itself. */
type DraftKind = 'ask' | 'look';
/** The rows of this file, among those of `thread_drafts`. */
const OURS = "kind IN ('ask', 'look')";
interface Kept extends Partial<MadeDraft> {
  /** The asker's message it answers. With another one after it, it answers nothing. */
  message: string;
  /** The projects the asker reads, as the server said with the claim. */
  reads: string[];
  /** A second look: the answer it is about, by its message. */
  answer?: string;
}
const kept = (sync: TeamSync, thread: string) => {
  const row = sync.db
    .prepare(`SELECT * FROM thread_drafts WHERE thread = ? AND ${OURS}`)
    .get(thread) as Row | undefined;
  return row
    ? {
        kind: String(row.kind) as DraftKind,
        state: String(row.state) as DraftState,
        at: Number(row.at),
        data: JSON.parse(String(row.data)) as Kept,
      }
    : null;
};
type KeptDraft = NonNullable<ReturnType<typeof kept>>;
const setState = (sync: TeamSync, thread: string, from: DraftState, to: DraftState) =>
  Number(
    sync.db
      .prepare(`UPDATE thread_drafts SET state = ? WHERE thread = ? AND ${OURS} AND state = ?`)
      .run(to, thread, from).changes,
  ) > 0;
/**
 * Whether a draft is still about the thread as it is: about the last thing the asker wrote, or for a
 * second look, about an answer that is the last word of it.
 */
const fits = (t: ThreadDetail, { kind, data }: KeptDraft) =>
  kind === 'look'
    ? t.state === 'answered' && t.messages.at(-1)?.id === data.answer
    : data.message === lastAsked(t)?.id;
const want = (sync: TeamSync, thread: string, kind: DraftKind, data: Kept) =>
  void sync.db
    .prepare(
      `INSERT INTO thread_drafts(thread, kind, data, used, opened, state, at)
       VALUES (?, ?, ?, '[]', 0, 'wanted', ?)
       ON CONFLICT(thread) DO UPDATE SET kind = excluded.kind, data = excluded.data,
         used = excluded.used, opened = excluded.opened, state = excluded.state, at = excluded.at`,
    )
    .run(thread, kind, JSON.stringify(data), Date.now());

/** A draft is to be written for the last question of a thread. */
export function wantDraft(sync: TeamSync, t: ThreadDetail, reads: readonly string[]) {
  const message = lastAsked(t);
  if (message) want(sync, t.id, 'ask', { message: message.id, reads: [...reads] });
}
/**
 * A second look is to be taken at an answer that goes by itself, once the server has it. Every such
 * answer gets one, in the step that queues it: nothing on the way there depends on what it finds.
 */
export function wantLook(
  sync: TeamSync,
  t: ThreadDetail,
  answer: string,
  reads: readonly string[],
) {
  const message = lastAsked(t);
  if (message) want(sync, t.id, 'look', { message: message.id, reads: [...reads], answer });
}
/** What is to be written: a draft for a question, or a second look at an answer, by its message. */
export interface Wanted {
  message: string;
  look: boolean;
  reads: string[];
}
/**
 * What is still to be written for this thread, or null. The person may have answered or dropped it
 * meanwhile, or the asker may have written on.
 */
export function wantedFor(sync: TeamSync, t: ThreadDetail | null): Wanted | null {
  const draft = t?.owner === sync.me ? kept(sync, t.id) : null;
  if (draft?.state !== 'wanted' || !fits(t!, draft)) return null;
  const { message, reads, answer } = draft.data;
  if (draft.kind === 'look') return { message: answer!, look: true, reads };
  return t!.state === 'passed' ? { message, look: false, reads } : null;
}
/** The threads with a draft to write, the first wanted first. */
export const wantedDrafts = (sync: TeamSync): string[] =>
  (
    sync.db
      .prepare(`SELECT thread FROM thread_drafts WHERE ${OURS} AND state = 'wanted' ORDER BY at`)
      .all() as Row[]
  ).map((row) => String(row.thread));
/** Keep the draft written for a thread, when it is still wanted for that one message. */
export function saveDraft(
  sync: TeamSync,
  t: ThreadDetail | null,
  wanted: Pick<Wanted, 'message'>,
  draft: MadeDraft,
): boolean {
  return transaction(sync.db, () => {
    if (!t || wantedFor(sync, t)?.message !== wanted.message) return false;
    const { message, reads, answer } = kept(sync, t.id)!.data;
    sync.db
      .prepare(
        "UPDATE thread_drafts SET data = ?, used = ?, opened = ?, state = 'ready', at = ? WHERE thread = ?",
      )
      .run(
        JSON.stringify({ message, reads, ...(answer && { answer }), ...draft } satisfies Kept),
        JSON.stringify(draft.used),
        Number(draft.used.some((source) => source.private)),
        Date.now(),
        t.id,
      );
    return true;
  });
}
/** Remove the draft of a thread, ready or not. */
export const forgetDraft = (sync: TeamSync, thread: string) =>
  void sync.db.prepare(`DELETE FROM thread_drafts WHERE thread = ? AND ${OURS}`).run(thread);
/** An answer never went, or was taken back on its way: there is nothing to look at again. */
export const forgetLook = (sync: TeamSync, answer: string) =>
  void sync.db
    .prepare("DELETE FROM thread_drafts WHERE kind = 'look' AND json_extract(data, '$.answer') = ?")
    .run(answer);
/**
 * After a change of its thread. A draft goes once the thread waits for no answer. A second look goes
 * with any other word after the answer, with the answer, and when the thread is closed.
 */
export function settleDraft(sync: TeamSync, t: ThreadDetail) {
  const draft = kept(sync, t.id);
  if (!draft) return;
  const asked = t.state === 'waiting' || t.state === 'passed';
  // The answer it is about is on its way: the thread still waits, for the same question.
  const onItsWay =
    draft.state === 'wanted' && t.state === 'waiting' && draft.data.message === lastAsked(t)?.id;
  if (draft.kind === 'look' ? !fits(t, draft) && !onItsWay : !asked) forgetDraft(sync, t.id);
}
/** The person sends it. False: there is none, or it is on its way already. */
export const draftSent = (sync: TeamSync, thread: string) =>
  setState(sync, thread, 'ready', 'sent');
/** The server did not take it: it is a draft again. */
export const draftNotSent = (sync: TeamSync, thread: string) =>
  setState(sync, thread, 'sent', 'ready');

/** One note or summary a draft read, as the person reads it here. Null when it is gone. */
export function usedSource(
  sync: TeamSync,
  used: { kind: 'note' | 'summary'; id: number; private: boolean; cited: boolean },
): DraftSource | null {
  const row = sync.db
    .prepare(
      used.kind === 'note'
        ? `SELECT i.text, i.created AS at, coalesce(p.label, p.name) AS project FROM items i
           LEFT JOIN projects p ON p.id = i.project WHERE i.id = ?`
        : `SELECT trim(coalesce(e.goal || ': ', '') || e.summary) AS text,
             coalesce(e.ended, e.started) AS at, coalesce(p.label, p.name) AS project
           FROM episodes e LEFT JOIN projects p ON p.id = e.project WHERE e.id = ?`,
    )
    .get(used.id) as Row | undefined;
  return row
    ? {
        ...used,
        text: String(row.text),
        project: row.project == null ? null : String(row.project),
        at: row.at == null ? null : Number(row.at),
      }
    : null;
}
/** The team's projects here, by the name people read. A handbook is one only with `handbook`. */
export const teamProjects = (sync: TeamSync, team: string, handbook = false) =>
  sync
    .allProjects()
    .filter((p) => !p.personal && p.workspace === team && keyKind(p.remote) !== 'me')
    .filter((p) => handbook || keyKind(p.remote) !== 'handbook')
    .map((p) => ({ ...p, name: serverText(p.name) || p.remote }));
/** A project of a thread's team that this computer syncs, by its key. */
export function teamProject(sync: TeamSync, team: string, key: string | null | undefined) {
  const found = sync
    .allProjects()
    .find((p) => key && p.remote === key && p.workspace === team && !p.personal);
  return found
    ? { key: found.remote, name: serverText(found.name) || found.remote, project: found.project }
    : null;
}
/**
 * What the teammate reads under a draft when it is sent: the shared notes it comes from that your
 * rules let them have without you, word for word, and the files the text itself names. Nothing else is
 * named, not even as "one of your own notes": that would say that there is one.
 */
export function namesFor(sync: TeamSync, t: ThreadDetail, text: string): ThreadSource[] {
  const draft = kept(sync, t.id)?.data;
  if (!draft) return [];
  const { reads } = draft;
  const open = answerSources(sync, { team: t.team, asker: t.asker, reads });
  const readable = new Map(
    open.notes.filter((note) => note.why !== 'opened').map((note) => [note.id, note]),
  );
  const quotes = (draft.used ?? []).flatMap((used): ThreadSource[] => {
    const note = used.kind === 'note' && used.cited ? readable.get(used.id) : undefined;
    const words = note && noteWords(sync, note);
    return words?.project
      ? [{ kind: 'note', uid: words.uid, project: words.project, text: words.text, at: words.at }]
      : [];
  });
  const files = (draft.files ?? []).filter((path) => text.includes(path));
  return [...quotes, ...files.map((path): ThreadSource => ({ kind: 'file', path }))].slice(0, 20);
}
/**
 * The person has closed what a draft was made from since: their MyPi is off in this team, or a project
 * it read something of is set to never. Then the draft is not there, until they open that again.
 */
function closed(sync: TeamSync, t: ThreadDetail, { used = [], project }: Kept): boolean {
  if (!rulesFor(sync, t.team).on) return true;
  const keys = new Map(sync.allProjects().map((p) => [p.project, p.remote]));
  const read = used.map(({ kind, id }) => {
    const table = kind === 'note' ? 'items' : 'episodes';
    const row = sync.db.prepare(`SELECT project FROM ${table} WHERE id = ?`).get(id) as
      | Row
      | undefined;
    return keys.get(String(row?.project));
  });
  return [...read, project].some((key) => key && useOf(sync, key) === 'never');
}
/**
 * Whether a draft is being written or ready, for the person's own list. A second look tells of itself
 * only once it found something, and only `here`: a paired browser gets its pages through the server.
 */
export function draftState(
  sync: TeamSync,
  t: ThreadDetail,
  here = true,
): 'writing' | 'ready' | null {
  const draft = t.owner === sync.me ? kept(sync, t.id) : null;
  if (!draft || !fits(t, draft) || (draft.kind === 'look' && !here)) return null;
  if (draft.state === 'wanted')
    return draft.kind === 'ask' && t.state === 'passed' ? 'writing' : null;
  return draft.state === 'ready' && !closed(sync, t, draft.data) ? 'ready' : null;
}
/** The draft of a thread as its person reads it, with all that it used. `here` as in `draftState`. */
export function readDraft(sync: TeamSync, t: ThreadDetail, here = true): ThreadPage['draft'] {
  const state = draftState(sync, t, here);
  if (state !== 'ready') return state && { state };
  const { at, data } = kept(sync, t.id)!;
  const { text = '', used = [], page = false, project, files = [], copied = [] } = data;
  const place = teamProject(sync, t.team, project);
  const asked = teamProject(sync, t.team, t.project);
  const plain = (p: typeof place) => p && { key: p.key, name: p.name };
  const draft: ThreadDraft = {
    text,
    at,
    used: used.flatMap((source) => usedSource(sync, source) ?? []),
    page,
    files,
    project: plain(place),
    copied,
    private: used.some((source) => source.private),
    names: namesFor(sync, t, forTeam(text)),
    keepIn: plain(asked ?? place),
  };
  return { state: 'ready', ...draft };
}
