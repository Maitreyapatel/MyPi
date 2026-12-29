import { keptOf, type RemoteNote, type Row } from '@mypi/memory';
import {
  forTeam,
  keptUid,
  pathsProblem,
  sha256,
  unkeptUid,
  type ItemStatus,
  type ItemType,
  type MemoryItem,
  type TeamRecord,
} from '@mypi/shared';
import { handedOff } from './handoff.js';
import type { TeamSync } from './sync.js';
import { receiveTried } from './tried.js';

/**
 * A note's `paths` as a record carries them (0.34): a list or null (cleared), or nothing when the
 * record says nothing of them or holds a list this MyPi cannot use. Then the paths here stay.
 */
export function remotePaths(data: Record<string, unknown>): { paths?: string[] | null } {
  if (!('paths' in data)) return {};
  if (data.paths === null) return { paths: null };
  return pathsProblem(data.paths) ? {} : { paths: data.paths as string[] };
}
/**
 * When a note was learned, as its author's computer says, but never later than the server first got
 * it (0.34). Team rules are read newest first, up to a limit, so a date in the future would put
 * one teammate's rules before everyone else's for good.
 */
export function learnedAt(r: Pick<TeamRecord, 'data' | 'created'>): number {
  const learned = Number(r.data.learned ?? r.created);
  return Number.isFinite(learned) ? Math.min(learned, r.created) : r.created;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The kind of a record here that is from before: its project went from the server (0.35.8). `TeamSync.was` asks for it, and
 * `resultsAgain`. For all others the record is gone, and it is never sent.
 */
export const WAS = 'was';
/** What this computer knew of a record before the one that comes in. */
export interface Known {
  /** Below zero: known from before the server was restored from a copy (`newEpoch`). */
  version: number;
  deleted: boolean;
  data: Record<string, unknown>;
  updated: number;
  team: string;
  author: string;
  seq: number;
}
/**
 * A record of the copy that a restored server came back from, older than what this computer knew. By its
 * place in the server's order, which goes on above everything before: a record made anew counts from 1.
 */
export const isOld = (r: TeamRecord, known: Known | undefined) =>
  !!known && known.team === r.project && known.version < 0 && r.seq < known.seq;
/** It says more than this computer knew: not the echo of its own change. */
export const isNews = (r: TeamRecord, known: Known | undefined) =>
  !known ||
  known.team !== r.project ||
  (known.version < 0 ? r.seq > known.seq : r.version > known.version);
/** The person shared a note they had kept: only a MyPi that asks for that act says so (0.34.2). */
export const sharedByAct = (data: Record<string, unknown>) => 'conflict' in data;

/** A record's note as this computer holds one. A note it replaces, or that replaces it, may come later. */
export function noteIn(
  s: TeamSync,
  r: Pick<TeamRecord, 'data' | 'created'>,
  project: string | null,
  author: string | null,
): RemoteNote {
  const next = r.data.supersededBy ? s.itemOf(unkeptUid(String(r.data.supersededBy))) : undefined;
  return {
    // Only a note about you has no project.
    kind: project === null ? 'profile' : 'project',
    project,
    text: String(r.data.text ?? ''),
    type: String(r.data.type ?? 'fact') as ItemType,
    status: String(r.data.status ?? 'active') as ItemStatus,
    supersededBy: next?.id ?? null,
    held: author !== null && !!r.data.held,
    author,
    created: learnedAt(r),
    // Where it applies (0.34), when the record says.
    ...remotePaths(r.data),
  };
}
/**
 * One of your notes changed on another computer. What only one side changed is taken from that side, by
 * `base`, the record both knew. Without it, words this note had here before are no news from there.
 * Returns 1 when the note changed.
 */
export function takeChange(
  s: TeamSync,
  item: MemoryItem,
  note: RemoteNote,
  base: Record<string, unknown> | null,
  batch: string,
): number {
  const ours = forTeam(item.text);
  const [there, here] = base
    ? [!same(base.text, note.text), !same(base.text, ours)]
    : [!s.items.hadText(item.id, note.text), s.items.rewritten(item.id)];
  const next = { ...note, text: item.text, type: item.type, status: item.status };
  next.supersededBy = item.supersededBy;
  if (note.text !== ours && there) {
    // Both changed the words of a note you keep: this computer's stay, and the others become earlier
    // words of it. An open note takes the server's, as ever: the journal has the ones here.
    if (here && keptOf(item)) otherWords(s, item, note.text, batch);
    else next.text = note.text;
  }
  const moved = base ? !same(base.status, note.status) : note.status !== 'active';
  // A pin, or "wrong", does not say anything against new words from another computer: those replace it.
  const replaced = note.supersededBy !== null && item.status !== 'superseded';
  const back = base?.status === 'superseded';
  const mine =
    (!replaced || back) && (base ? !same(base.status, item.status) : item.status !== 'active');
  if (moved && !mine) Object.assign(next, { status: note.status, supersededBy: note.supersededBy });
  // The note that replaces it may have come only now. Replaced by two at once, each computer knows it by its
  // own one: both are of its line.
  else if (item.status === 'superseded' && note.status === 'superseded')
    next.supersededBy ??= note.supersededBy;
  if (!base || same(base.type, item.type)) next.type = note.type;
  if (note.paths !== undefined && base && !same(base.paths, item.paths)) delete next.paths;
  if (
    item.project === next.project &&
    item.text === next.text &&
    item.type === next.type &&
    item.status === next.status &&
    item.supersededBy === next.supersededBy &&
    (next.paths === undefined || same(item.paths, next.paths))
  )
    return 0;
  s.items.applyRemote(String(item.uid), next, batch);
  // You kept its new words here before this computer knew what they replace: it is one line with them.
  const late = next.supersededBy !== item.supersededBy && s.items.get(next.supersededBy ?? 0);
  if (late && keptOf(late) && !keptOf(item) && s.items.said(late.id)?.by === 'user')
    if (s.items.said(item.id)?.how !== 'open')
      s.items.keep(item.id, keptOf(late), { by: 'sync', line: s.items.line(item.id, late.id) });
  return 1;
}
/**
 * The record this computer and another one both knew, for what the other one changed. After a server came back
 * from a copy, words that this note had here before are only what the other computer had: no news.
 */
export function baseOf(
  s: TeamSync,
  known: Known | undefined,
  item: MemoryItem,
  note: RemoteNote,
): Record<string, unknown> | null {
  if (!known || known.deleted) return null;
  const older = known.version < 0 && s.items.hadText(item.id, note.text);
  return older ? { ...known.data, text: note.text } : known.data;
}
/** Keep words of a kept note that would be lost, as earlier words of it. The same id on every computer. */
function otherWords(s: TeamSync, item: MemoryItem, text: string, batch: string) {
  const uid = `n_${sha256(`${item.uid} ${text}`).slice(0, 16)}`;
  if (s.itemOf(uid)) return;
  s.items.applyRemote(
    uid,
    {
      kind: item.kind,
      project: item.project,
      kept: keptOf(item),
      text,
      type: item.type,
      status: 'superseded',
      supersededBy: item.id,
      held: false,
      author: null,
      created: item.created,
    },
    batch,
  );
}
/**
 * The person shared this note on another computer, with the words that came. It is shared here too. Words
 * it was given here meanwhile, which they did not see, stay kept.
 */
export function openHere(
  s: TeamSync,
  item: MemoryItem,
  note: RemoteNote,
  batch: string,
  shared = true,
): number {
  if (forTeam(item.text) !== note.text && s.items.rewritten(item.id))
    otherWords(s, item, item.text, batch);
  // What waited here was its removal. The words first: the share is for those.
  s.drop('note', String(item.uid));
  s.items.applyRemote(String(item.uid), note, batch);
  if (shared) s.items.keep(item.id, null, { by: 'sync' });
  // Nobody shared it by an act: the first look at its words is still to come, when a team gets it.
  else s.items.openAgain(item.id);
  return 1;
}
/**
 * Keep a note that was kept on another computer, with its line: new words of a kept note are kept. What
 * replaced it stands by itself only if its person shared it by an act, as it stands in this line.
 */
export function keepHere(s: TeamSync, item: MemoryItem, how: 'me' | 'here') {
  const next = item.supersededBy ? s.items.get(item.supersededBy) : undefined;
  const apart = new Set(next && s.items.sharedApart(next.id) ? s.items.line(next.id, item.id) : []);
  const line = s.items.line(item.id).filter((id) => !apart.has(id));
  s.items.keep(item.id, how, { by: 'sync', line });
}
/**
 * The person kept this note on another computer. It is kept here too, with its line: also a correction
 * made here that the other one could not know of. What this computer still had to send of it goes with
 * the kept note.
 */
function keptThere(s: TeamSync, item: MemoryItem, known: Known | undefined, batch: string): number {
  const copy = s.known('note', keptUid(String(item.uid)));
  const hers = copy && !copy.deleted && copy.version > 0 ? copy : null;
  const waiting = s.waiting('note', String(item.uid));
  const base = waiting?.base ?? (known && !known.deleted ? known.data : null);
  keepHere(s, item, hers ? 'me' : 'here');
  s.drop('note', String(item.uid));
  if (!hers) s.expectKept(item, base);
  else
    takeChange(
      s,
      item,
      noteIn(s, { ...hers, created: item.created }, item.project, null),
      base,
      batch,
    );
  return 1;
}

/** Apply one record from the server; returns 1 when a note changed here. */
export function applyRecord(s: TeamSync, r: TeamRecord, batch: string): number {
  const known = s.known(r.kind, r.uid);
  s.saveRecord(r);
  if (r.kind === 'comment' && !known && !r.deleted && r.author !== s.me) s.commented(r);
  if (r.kind === 'handoff' && !known && !r.deleted && r.author !== s.me) handedOff(s, r);
  // What another computer's run tried joins this computer's record (0.30).
  if (r.kind === 'run') receiveTried(s.db, r);
  if (r.kind === 'vote') {
    s.countVotes(String(r.data.note ?? ''));
    return 0;
  }
  if (r.kind !== 'note') return 0;
  const item = s.itemOf(r.uid);
  const mine = item ? !item.author : r.author === s.me;
  // It stands in another project too, or did: one note has one place.
  const other = known && !known.deleted && known.version > 0 && known.team !== r.project;
  if (other && r.deleted) return 0;
  // You kept it where it was last, and an older record of it stands in a project you were not in then.
  const left = known?.deleted && known.data.kept === true && known.team !== r.project;
  if (left && mine && !r.deleted && !(sharedByAct(r.data) && r.seq > known.seq)) {
    s.stray(r.uid, r.project, true);
    return (s.place(r.uid, known), 0);
  }
  if (other && mine) {
    const stays = item && s.teamOf(item.project)?.id === known.team;
    s.stray(r.uid, stays ? r.project : known.team);
    if (stays) return (s.place(r.uid, known), 0);
  }
  return mine ? applyOwn(s, r, known, item, batch) : applyTheirs(s, r, known, item, batch);
}
const projectOf = (s: TeamSync, team: string) => {
  const row = s.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(team) as
    | Row
    | undefined;
  return row ? String(row.project) : null;
};
/** A teammate's note. */
function applyTheirs(
  s: TeamSync,
  r: TeamRecord,
  known: Known | undefined,
  item: MemoryItem | undefined,
  batch: string,
): number {
  if (r.deleted) {
    // What you were going to change of it has no note to go to.
    s.drop('note', r.uid);
    if (!item) return 0;
    s.items.applyRemote(r.uid, null, batch);
    s.takenBack.add(item.id);
    return 1;
  }
  // Your newer change wins; the server merges it field by field. A pin, or "wrong", says nothing of the new
  // words that replace the note since.
  const waiting = s.waiting('note', r.uid);
  const next = r.data.supersededBy ?? null;
  const replaced = next !== null && waiting?.base && waiting.base.supersededBy !== next;
  const stays = waiting && !(replaced && item?.status !== 'superseded');
  if (waiting && !stays) s.drop('note', r.uid);
  // A restored server has it again, though its author took it back: they do so again.
  if (known?.deleted && known.data.kept === true && isOld(r, known)) return 0;
  const project = projectOf(s, r.project);
  if (project === null) return 0;
  const note = noteIn(s, r, project, r.author);
  // Its words are its author's, whatever you change of it. Those before are not yours to have, also when they took it
  // back and shared it again with others: they leave the journal here (`authorReworded`).
  const reworded = !!item && item.text !== note.text;
  if (stays) {
    if (!reworded) return 0;
    if (waiting!.base) s.rebase('note', r.uid, { ...waiting!.base, text: note.text });
    const { status, supersededBy, held } = item;
    s.items.applyRemote(r.uid, { ...note, status, supersededBy, held: !!held }, batch);
    s.items.authorReworded(item.id, note.text);
    return 1;
  }
  const id = s.items.applyRemote(r.uid, note, batch);
  if (reworded) s.items.authorReworded(item.id, note.text);
  // Notes this one replaces may have arrived first.
  s.db
    .prepare(
      `UPDATE items SET superseded_by = ? WHERE author IS NOT NULL AND uid IN (SELECT uid FROM team_records
       WHERE kind = 'note' AND json_extract(data, '$.supersededBy') = ?)`,
    )
    .run(id, r.uid);
  return 1;
}
/** Its record says since now that its person shared it by itself, out of a line (`TeamSync.buildOp`). */
function heard(s: TeamSync, r: TeamRecord, known: Known | undefined) {
  if (r.data.conflict !== null || (known && !known.deleted && known.data.conflict === null)) return;
  const item = s.itemOf(r.uid);
  // It was said here, and comes back from another computer: no new word, which would count for what came into the
  // note since (0.35.7).
  const said = item && s.items.said(item.id);
  if (item && !(said?.how === 'open' && said.by === 'user')) s.items.heardShared(item.id);
}
/** Your own note, from this computer or another. Whether it is kept is not for a record to undo. */
function applyOwn(
  s: TeamSync,
  r: TeamRecord,
  known: Known | undefined,
  item: MemoryItem | undefined,
  batch: string,
): number {
  if (r.deleted) {
    // The server came back from a copy with an earlier keep of yours, and has forgotten the last one.
    if (item && keptOf(item) && r.data.kept === true && isOld(r, known)) s.tell(r.uid, true);
    if (!isNews(r, known)) return 0;
    if (r.data.kept === true) {
      const how = s.live('note', keptUid(r.uid)) ? 'me' : 'here';
      const went = s.items.keepGone(r.uid, how);
      const next = went === undefined ? s.replacedGone(r.uid) : went;
      // Its words went into another note of yours, before it was forgotten here: that one is of its line.
      if (next !== null) keepHere(s, s.items.require(next), how);
    }
    if (!item || keptOf(item)) return 0;
    if (r.data.kept === true) return keptThere(s, item, known, batch);
    // It did not go along when its project went to a team (0.35.7): it waits here, with what was changed of it.
    if (s.leftBehind(item)) return 1;
    // New words given to it here go, and it is there again. A pin, or "wrong", does not bring it back.
    const waiting = s.waiting('note', r.uid);
    if (waiting && !(waiting.base && forTeam(item.text) === waiting.base.text)) return 0;
    if (waiting) s.drop('note', r.uid);
    // It is gone from there, by someone who may remove it: it stays on this computer.
    s.items.keep(item.id, 'here', { by: 'sync', line: false });
    return 1;
  }
  const project = projectOf(s, r.project);
  if (project === null) return 0;
  const note = noteIn(s, r, project, null);
  if (!item) {
    if (s.waiting('note', r.uid)) return 0;
    // Forgotten here before the server came back from a copy: forgotten there again. So is one that you
    // forgot while you were not in the project.
    const how = s.forgotten(r.uid);
    const wasKept = known?.data.kept === true;
    const unknown = !known || known.team !== r.project;
    // A server that came back from a copy has forgotten what it was told.
    const unheard = how === 'kept' && (!wasKept || known!.version < 0);
    const again = unheard || (unknown && !!how);
    const old = known?.deleted && isOld(r, known) && (wasKept || (!!how && how !== 'heard'));
    if (!again && !old) return (s.create(r.uid, note, batch), heard(s, r, known), 1);
    s.queue('note', r.uid, r.project, 0);
    if (wasKept || (again && how !== 'open')) s.rebase('note', r.uid, { kept: true });
    return 0;
  }
  if (isOld(r, known)) return 0;
  if (keptOf(item)) {
    // Only its removal there kept it here, not a person: it is there again.
    const said = s.items.said(item.id);
    const back =
      known?.deleted && known.data.kept !== true && said?.by === 'sync' && !said.unshared;
    // Kept here again since, which that act could not know of: it stays kept.
    // So does one that a server restored from a copy brings: the word in it is an old one.
    const heard = known?.deleted && known.data.kept === true && known.version > 0;
    const reached = heard && sharedByAct(r.data) && !s.untold(r.uid);
    if ((back || reached) && isNews(r, known)) return openHere(s, item, note, batch, reached);
    // The server came back from a copy, and another computer sent the note again as it knew it.
    if (known?.deleted && known.version < 0 && known.data.kept === true) s.tell(r.uid, true);
    // An older change from elsewhere, or an older MyPi: it stays kept, with that change. The record
    // leaves the project again, and new words that it names there are kept too (`setApart`).
    const base = s.waiting('note', r.uid)?.base ?? baseOf(s, known, item, note);
    return takeChange(s, item, note, base, batch);
  }
  const waiting = s.waiting('note', r.uid);
  if (waiting && known && known.team !== r.project) {
    // Another computer of yours moved it to this project: what waits is a change of it there.
    const changed = takeChange(s, item, note, waiting.base, batch);
    s.queue('note', r.uid, r.project, 0);
    s.rebase('note', r.uid, r.data);
    return changed;
  }
  if (waiting) {
    // Your newer change wins, but only in what it changed. Two new wordings at once are for you to choose
    // from: the server keeps both when the change goes with the words it was made on.
    if (!waiting.base) return 0;
    const ours = forTeam(item.text);
    const both = !same(waiting.base.text, ours) && !same(waiting.base.text, note.text);
    if (both && ours !== note.text) return 0;
    const changed = takeChange(s, item, note, waiting.base, batch);
    s.rebase('note', r.uid, r.data);
    return changed;
  }
  s.items.mark(item.id, 'shared');
  const changed = takeChange(s, item, note, baseOf(s, known, item, note), batch);
  heard(s, r, known);
  // What was changed here while the project did not sync goes now.
  const now = s.items.require(item.id);
  if (forTeam(now.text) !== note.text || now.status !== note.status)
    s.queue('note', r.uid, r.project, 0);
  return changed;
}
