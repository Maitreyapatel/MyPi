// Drafts of your answers (0.35, STEP3 A3), in the table `thread_drafts`. A draft may hold private
// notes and code, so it stays on this computer: no function here sends, logs or syncs one, and the
// views that a teammate's words or an agent can reach (thread-view.ts, `threadView`) never read this
// table. The person sends a draft by `threads/send`, as their own words.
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
interface Kept extends Partial<MadeDraft> {
  /** The asker's message it answers. With another one after it, it answers nothing. */
  message: string;
  /** The projects the asker reads, as the server said with the claim. */
  reads: string[];
}
const kept = (sync: TeamSync, thread: string) => {
  const row = sync.db
    .prepare("SELECT * FROM thread_drafts WHERE thread = ? AND kind = 'ask'")
    .get(thread) as Row | undefined;
  return row
    ? {
        state: String(row.state) as DraftState,
        at: Number(row.at),
        data: JSON.parse(String(row.data)) as Kept,
      }
    : null;
};
const setState = (sync: TeamSync, thread: string, from: DraftState, to: DraftState) =>
  Number(
    sync.db
      .prepare("UPDATE thread_drafts SET state = ? WHERE thread = ? AND kind = 'ask' AND state = ?")
      .run(to, thread, from).changes,
  ) > 0;

/** A draft is to be written for the last question of a thread. */
export function wantDraft(sync: TeamSync, t: ThreadDetail, reads: readonly string[]) {
  const message = lastAsked(t);
  if (!message) return;
  const data: Kept = { message: message.id, reads: [...reads] };
  sync.db
    .prepare(
      `INSERT INTO thread_drafts(thread, kind, data, used, opened, state, at)
       VALUES (?, 'ask', ?, '[]', 0, 'wanted', ?)
       ON CONFLICT(thread) DO UPDATE SET kind = excluded.kind, data = excluded.data,
         used = excluded.used, opened = excluded.opened, state = excluded.state, at = excluded.at`,
    )
    .run(t.id, JSON.stringify(data), Date.now());
}
/**
 * The question a draft of this thread is still to be written for, by its message's id, or null. The
 * person may have answered or dropped it meanwhile, or the asker may have written on.
 */
export function wantedFor(sync: TeamSync, t: ThreadDetail | null): string | null {
  const draft = t && t.owner === sync.me && t.state === 'passed' ? kept(sync, t.id) : null;
  return draft?.state === 'wanted' && draft.data.message === lastAsked(t!)?.id
    ? draft.data.message
    : null;
}
/** The threads with a draft to write, the first wanted first. */
export const wantedDrafts = (sync: TeamSync): string[] =>
  (
    sync.db
      .prepare(
        "SELECT thread FROM thread_drafts WHERE kind = 'ask' AND state = 'wanted' ORDER BY at",
      )
      .all() as Row[]
  ).map((row) => String(row.thread));
/** Keep the draft written for one question of a thread, when it is still wanted for that one. */
export function saveDraft(
  sync: TeamSync,
  t: ThreadDetail | null,
  message: string,
  draft: MadeDraft,
): boolean {
  return transaction(sync.db, () => {
    if (!t || wantedFor(sync, t) !== message) return false;
    const { reads } = kept(sync, t.id)!.data;
    sync.db
      .prepare(
        "UPDATE thread_drafts SET data = ?, used = ?, opened = ?, state = 'ready', at = ? WHERE thread = ?",
      )
      .run(
        JSON.stringify({ message, reads, ...draft } satisfies Kept),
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
  void sync.db.prepare("DELETE FROM thread_drafts WHERE thread = ? AND kind = 'ask'").run(thread);
/** After a change of its thread: once that waits for no answer, its draft goes. */
export function settleDraft(sync: TeamSync, t: ThreadDetail) {
  if (t.state !== 'waiting' && t.state !== 'passed') forgetDraft(sync, t.id);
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
/** Whether a draft is being written or ready, for the person's own list. */
export function draftState(sync: TeamSync, t: ThreadDetail): 'writing' | 'ready' | null {
  const draft = t.owner === sync.me ? kept(sync, t.id) : null;
  if (!draft || draft.data.message !== lastAsked(t)?.id) return null;
  if (draft.state === 'wanted') return t.state === 'passed' ? 'writing' : null;
  return draft.state === 'ready' ? 'ready' : null;
}
/** The draft of a thread as its person reads it, with all that it used. */
export function readDraft(sync: TeamSync, t: ThreadDetail): ThreadPage['draft'] {
  const state = draftState(sync, t);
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
