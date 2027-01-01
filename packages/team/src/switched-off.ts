// `mypi cloud off`, on this computer (0.35.8). The server holds the last word about a project for all of a person's
// computers, and makes no project in their private workspace that is off (`Switches` in the protocol). Here is what
// was said on this computer (`cloudWords`) or heard from the server, whether a project may join, and what stays here.
//
// Two things are kept apart. A project may be *the same* under several names: one that merged into it, a plain folder
// that became this repository, the repository before it had an address. The newest word about any of them counts, and is
// told for the others. And a project may only be *alike*: another one that stood in this folder. It does not join by
// itself on this computer, and nobody else hears of that.
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import {
  cloudWords,
  expertUidsIn,
  firstKey,
  getMeta,
  keptOf,
  mergedByHand,
  newBatch,
  resolveProject,
  sameProject,
  sayWord,
  setMeta,
  wordsOf,
  wordsTold,
  type CloudWord,
  type Row,
} from '@mypi/memory';
import {
  keptUid,
  keyKind,
  localProjectId,
  LONG_AGO,
  newerWord,
  NOT_READ,
  projectMark,
  type MeResponse,
  type Said,
  type Switches,
  type SwitchesAnswer,
  type SwitchesBody,
  type TeamProjectInfo,
  type SwitchWord,
} from '@mypi/shared';
import { passesByItself, TeamError } from './api.js';
import type { TeamSync } from './sync.js';

/** The words that the server had the last time, of whose projects, and how far its clock is ahead of this one. */
const HEARD = 'cloud.switches';
interface Heard {
  user: string;
  words: SwitchWord[];
  ahead: number;
  /** The server's clock as it said so. */
  now: number;
  epoch?: string;
  /** Of these words the server knows nothing any more: it came back from an older copy. They are told once more. */
  lost?: SwitchWord[];
}
const heard = (sync: TeamSync): Heard => {
  const said = getMeta<Heard>(sync.db, HEARD);
  // Of another account: that one knows nothing of this one's projects.
  return said?.words && said.user === sync.me
    ? said
    : { user: sync.me, words: [], ahead: 0, now: 0 };
};
/** How far the server's clock is ahead of this one. */
const aheads = new WeakMap<TeamSync, number>();
export const aheadOf = (sync: TeamSync) => aheads.get(sync) ?? heard(sync).ahead;
/** The words as they were read last: the same question comes for each of a thousand notes. */
const read = new WeakMap<TeamSync, { raw: string; ids: ReadonlySet<string> }>();
/** Whether a project was ever switched, as far as this computer knows. */
export function wasOff(sync: TeamSync, project: string | null): boolean {
  if (!project) return false;
  const row = sync.db.prepare("SELECT value FROM meta WHERE key = 'cloud.words'").get();
  const raw = String((row as Row | undefined)?.value ?? '');
  if (read.get(sync)?.raw !== raw)
    read.set(sync, { raw, ids: new Set(cloudWords(sync.db).map((word) => word.id)) });
  return read.get(sync)!.ids.has(project);
}
/** Records in one call, and projects: far below what a server takes. */
const PER_CALL = 100;
const RECORDS = 1000;
interface Here {
  id: string;
  name: string;
  key: string | null;
  root: string | null;
  into: string | null;
}
type Named = { id: string; key?: string | null; root?: string | null };
/**
 * One name of a project: what it is, or was. `first`: by its first commit alone, which a fork has too. That keeps it from
 * joining, and takes nothing away. `byHand`: another project, which its person merged into this one.
 */
type Name = Pick<Here, 'id' | 'key'> & { first?: boolean; byHand?: boolean };

/** A project's fingerprint for the person who is signed in. The same few are asked for again and again. */
const marks = new Map<string, string>();
function markOf(sync: TeamSync, key: string): string {
  const name = `${sync.me}\n${key}`;
  const mark = marks.get(name) ?? projectMark(sync.me, key);
  if (marks.size > 5000) marks.clear();
  marks.set(name, mark);
  return mark;
}
const inGit = (id: string) => /^(git|root|gitdir):/.test(id);
/** What this computer knows, read once for many questions. */
class View {
  private readonly rows: Here[];
  /** Each project with those that were merged into it, by its id; and which one it is, by the id of any of them. */
  private readonly groups = new Map<string, Here[]>();
  private readonly heads = new Map<string, string>();
  private readonly said: CloudWord[];
  private readonly there: Map<string, SwitchWord>;
  /** Which project each is by now, but for merges by hand (`sameProject`). */
  private readonly sames = new Map<string, string>();
  readonly heard: Heard;
  constructor(readonly sync: TeamSync) {
    this.rows = (
      sync.db
        .prepare('SELECT id, coalesce(label, name) AS name, key, root, merged_into FROM projects')
        .all() as Row[]
    ).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      key: (row.key as string | null) ?? null,
      root: (row.root as string | null) ?? null,
      into: (row.merged_into as string | null) ?? null,
    }));
    const into = new Map(this.rows.map((row) => [row.id, row.into]));
    const byHand = this.rows.some((row) => row.into) ? mergedByHand(sync.db) : new Set<string>();
    for (const row of this.rows) {
      let id = row.id;
      let same: string | null = null;
      for (let hop = 0; hop < 5 && into.get(id); hop++) {
        if (byHand.has(id)) same ??= id;
        id = into.get(id)!;
      }
      this.groups.set(id, [...(this.groups.get(id) ?? []), row]);
      this.heads.set(row.id, id);
      this.sames.set(row.id, same ?? id);
    }
    this.said = cloudWords(sync.db);
    this.heard = heard(sync);
    this.there = new Map(this.heard.words.map((word) => [word.mark, word]));
  }
  /** When a word was said, by the server's clock. */
  time = (word: CloudWord) => word.there ?? (word.at ? word.at + this.heard.ahead : LONG_AGO);
  nameOf = (id: string) => this.rows.find((row) => row.id === id)?.name;
  /** Those that are not merged into another one. */
  projects = () => this.rows.filter((row) => !row.into);
  /** All that a project is known by, its own name first. `look`: git may be asked. */
  names(p: Named, look = false): Name[] {
    const own = this.groups.get(this.heads.get(p.id) ?? p.id) ?? [];
    const root = p.root ?? own.find((row) => row.id === p.id)?.root ?? null;
    const key = p.key ?? own.find((row) => row.id === p.id)?.key ?? null;
    // A plain folder that synced, and is a repository since: it is the same folder still.
    const folder =
      root && inGit(p.id)
        ? this.projects().filter((row) => row.root === root && /^(folder|path):/.test(row.id))
        : [];
    const first = look && root && key && keyKind(key) === 'address' ? firstKey(root) : null;
    // This very folder, before it had an address: then it is no fork.
    const id = first && localProjectId(first);
    const same = !!id && this.rows.some((row) => row.id === id && row.root === root);
    /** A row of a group, and whether it is another project than this one, merged by hand. */
    const of = (one: string) => (row: Here) => ({
      ...{ id: row.id, key: row.key },
      ...((this.sames.get(row.id) ?? row.id) === one ? {} : { byHand: true }),
    });
    return [
      { id: p.id, key },
      ...own.filter((row) => row.id !== p.id).map(of(this.sames.get(p.id) ?? p.id)),
      ...folder.flatMap((row) => (this.groups.get(row.id) ?? [row]).map(of(row.id))),
      ...(first && id ? [{ id, key: first, ...(same ? {} : { first: true }) }] : []),
    ];
  }
  /** The mark of a name, where it has a key that a server could know. */
  mark = ({ key }: Name) => (key ? markOf(this.sync, key) : null);
  there_ = (mark: string | null) => (mark ? this.there.get(mark) : undefined);
  /**
   * When a word was said, by the server's clock, now that it was told. The server says so, unless it holds a newer one that
   * says something else, or the project has no name there.
   */
  heardAt = (word: CloudWord) => {
    const key = this.rows.find((row) => row.id === word.id)?.key ?? null;
    const known = this.there_(this.mark({ id: word.id, key }));
    return known?.off === word.off ? known.at : this.time(word);
  };
  /**
   * Its names, but for those that are projects of their own on a server: a word about this one says nothing of what they
   * have there.
   */
  alone = (p: Named) =>
    this.names(p)
      .filter((name) => name.id === p.id || !this.sync.teamOf(name.id))
      .map((name) => name.id);
  /**
   * The last word about a project, by the server's clock. `mine`: only what this account said or heard, which is
   * what the server may be told. Null: nobody ever said anything.
   */
  last(p: Named, { look = false, mine = false } = {}): (SwitchWord & { of: string }) | null {
    let last: (SwitchWord & { of: string }) | null = null;
    const only = this.said.find((word) => word.only && word.id === p.id);
    const until = only ? this.time(only) : 0;
    const takes = (word: SwitchWord & { of: string }) => {
      if (word.of === p.id || word.at > until) last = newerWord(last, word);
    };
    const others = new Map<string, SwitchWord & { of: string }>();
    const syncs = !!this.sync.teamOf(p.id);
    for (const name of this.names(p, look)) {
      // Their person merged one that was off into this one, which syncs: then all of it does. What they say of that one,
      // where nobody knows of the merge, is not said of this one.
      if (name.byHand && syncs) continue;
      const mark = this.mark(name);
      const known = this.there_(mark);
      if (known) takes({ ...known, of: name.id });
      for (const word of this.said) {
        if (word.id !== name.id || word.only) continue;
        const { by } = word;
        if (by !== null && by !== this.sync.me) {
          const said = { mark: mark ?? '', off: word.off, at: this.time(word), of: name.id };
          others.set(by, newerWord(others.get(by) ?? null, said)!);
          continue;
        }
        // Told, it is the server's to say, unless that has forgotten it.
        if (word.told && known && word.by === this.sync.me) continue;
        takes({ mark: mark ?? '', off: word.off, at: this.time(word), of: name.id });
      }
    }
    // Another account said "off" here: the notes are the same, so it holds for this one too. Its "on" is not this one's.
    if (!mine) for (const word of others.values()) if (word.off) takes(word);
    return last;
  }
  /** What was said here of exactly this project, for this account, and the server does not know yet. */
  untold = (id: string) =>
    this.said.find((word) => word.id === id && word.by === this.sync.me && !word.told);
  /** What this account has here of exactly this project. */
  mine = (id: string) => this.said.find((word) => word.id === id && word.by === this.sync.me);
  /** Another project that is off, and whose folder is this one's now, or lies in this repository. */
  alike(p: Named): Here | undefined {
    if (this.said.some((word) => word.only && word.id === p.id)) return undefined;
    const root = p.root ?? this.groups.get(p.id)?.find((row) => row.id === p.id)?.root;
    if (!root) return undefined;
    const names = new Set(this.names(p).map((name) => name.id));
    return this.projects().find(
      (q) =>
        !names.has(q.id) &&
        !!q.root &&
        (q.root === root || (inGit(p.id) && q.root.startsWith(root + sep))) &&
        this.last(q)?.off === true &&
        (q.root === root || (existsSync(q.root) && !existsSync(join(q.root, '.git')))),
    );
  }
}
/** The view that was made last, as long as nothing was written since: a list of all projects asks for each of them. */
const views = new WeakMap<TeamSync, { stamp: string; view: View }>();
function viewOf(sync: TeamSync): View {
  const { n } = sync.db.prepare('SELECT total_changes() AS n').get() as { n: number };
  const { data_version: others } = sync.db.prepare('PRAGMA data_version').get() as {
    data_version: number;
  };
  const stamp = `${n} ${others} ${sync.me}`;
  const had = views.get(sync);
  if (had?.stamp === stamp) return had.view;
  const view = new View(sync);
  views.set(sync, { stamp, view });
  return view;
}
/** Nobody ever switched anything off, as with nearly everyone. */
const quiet = (sync: TeamSync) => !heard(sync).words.length && !cloudWords(sync.db).length;

/** Whether a project that does not sync is switched off: by a word about it, or by one that it is only alike. */
export function isOff(sync: TeamSync, p: Named, look = false): boolean {
  if (quiet(sync)) return false;
  const view = viewOf(sync);
  const last = view.last(p, { look });
  return last ? last.off : !!view.alike(p);
}
/** The projects that are off here, by the id they have now, for many questions at once. */
export function offHere(sync: TeamSync): ReadonlySet<string> {
  if (quiet(sync)) return new Set();
  const view = viewOf(sync);
  return new Set(
    view
      .projects()
      .filter((p) => view.last(p)?.off ?? !!view.alike(p))
      .map((p) => p.id),
  );
}
/** Whether a project of this computer is off and syncs with nobody: nothing of it goes, to `me:` neither. */
export const staysOff = (sync: TeamSync, project: string | null) =>
  !!project && !sync.teamOf(project) && isOff(sync, { id: project });
/** A project of the private workspace that was switched off here: the server has not heard so yet, or cannot. */
export function isUntold(sync: TeamSync, p: TeamProjectInfo): boolean {
  if (!p.personal || quiet(sync)) return false;
  const id = sameProject(sync.db, localProjectId(p.remote));
  const view = viewOf(sync);
  return (
    view.last({ id })?.off === true && view.names({ id }).some((name) => view.untold(name.id)?.off)
  );
}

const list = (ids: readonly string[]) => JSON.stringify(ids);
/** What stands in `me:` of these projects, as far as this computer knows: summaries, and notes its person keeps. */
const IN_ME = `(kind = 'summary' AND uid IN (SELECT uid FROM episodes
    WHERE project IN (SELECT value FROM json_each(?1)) AND uid IS NOT NULL))
  OR (kind = 'note' AND uid IN (SELECT uid || '.me' FROM items
    WHERE project IN (SELECT value FROM json_each(?1)) AND kind = 'project' AND author IS NULL))`;
/** Nothing of these projects is on its way to `me:` any more. */
function stopInMe(sync: TeamSync, ids: readonly string[]) {
  sync.db.prepare(`DELETE FROM team_outbox WHERE ${IN_ME}`).run(list(ids));
  // Their experts too (0.39).
  sync.db
    .prepare(
      "DELETE FROM team_outbox WHERE kind = 'expert' AND uid IN (SELECT value FROM json_each(?))",
    )
    .run(list(expertUidsIn(sync.db, ids)));
  sync.db
    .prepare(
      `UPDATE episodes SET share = 'local'
       WHERE share IN ('pending', 'shared') AND project IN (SELECT value FROM json_each(?))`,
    )
    .run(list(ids));
}
/**
 * And the server has nothing of them there any more: it said so. What this computer knew of their notes is from before
 * (`TeamSync.was`): what was changed since can still be told by it when a note goes again.
 */
function notInMe(
  sync: TeamSync,
  ids: readonly string[],
  /** Also the records of your other computers' experts: not when the projects are on again (`goesAgain`). */
  { received = true } = {},
) {
  stopInMe(sync, ids);
  const notes = sync.db
    .prepare(
      `SELECT uid FROM team_records WHERE kind = 'note' AND deleted = 0 AND version > 0 AND (${IN_ME})`,
    )
    .all(list(ids)) as Row[];
  sync.fromBefore(notes.map((row) => String(row.uid)));
  sync.db.prepare(`DELETE FROM team_records WHERE kind = 'summary' AND (${IN_ME})`).run(list(ids));
  // Its experts are not there either: once on again, one made here goes whole. When the project was on all along (`cloud on`
  // said again), they are there still: one kept here since is taken back all the same (`EXPERTS_UNSURE`).
  // Switched on, the records your other computers made are there still, or come again from them: this computer keeps its
  // copies, so a choice it makes about one still goes.
  const made = new Set(
    (sync.db.prepare('SELECT uid FROM experts WHERE uid IS NOT NULL').all() as Row[]).map((row) =>
      String(row.uid),
    ),
  );
  const experts = list(expertUidsIn(sync.db, ids).filter((uid) => received || made.has(uid)));
  const went = (
    sync.db
      .prepare(
        "SELECT uid FROM team_records WHERE kind = 'expert' AND deleted = 0 AND version > 0 AND uid IN (SELECT value FROM json_each(?))",
      )
      .all(experts) as Row[]
  )
    .map((row) => String(row.uid))
    .filter((uid) => made.has(uid));
  if (went.length)
    setMeta(sync.db, EXPERTS_UNSURE, [
      ...new Set([...(getMeta<string[]>(sync.db, EXPERTS_UNSURE) ?? []), ...went]),
    ]);
  sync.db
    .prepare(
      "DELETE FROM team_records WHERE kind = 'expert' AND uid IN (SELECT value FROM json_each(?))",
    )
    .run(experts);
}
/**
 * Experts made here whose record this computer let go of, though the server may have it still: one kept here is taken back
 * once more, which a server without it takes as done. Each leaves the list with the server's ok.
 */
export const EXPERTS_UNSURE = 'team.experts.unsure';
/** They may sync again: their summaries go once more, and what stayed here only since they were off. */
function goesAgain(sync: TeamSync, ids: readonly string[]) {
  notInMe(sync, ids, { received: false });
  const uids = new Set(
    (
      sync.db
        .prepare('SELECT uid FROM items WHERE project IN (SELECT value FROM json_each(?))')
        .all(list(ids)) as Row[]
    ).map((row) => String(row.uid)),
  );
  const rest = staying(sync).filter((uid) => !uids.has(uid));
  if (rest.length < staying(sync).length) setMeta(sync.db, STAYING, rest);
  sync.db
    .prepare(
      `UPDATE episodes SET share = 'local' WHERE share = 'blocked' AND project IN (SELECT value FROM json_each(?))`,
    )
    .run(list(ids));
  // Kept for this computer by nobody's word, but by `stayHere`.
  const held = sync.db
    .prepare(
      `SELECT i.id FROM items i WHERE i.author IS NULL AND i.project IN (SELECT value FROM json_each(?))
         AND EXISTS (SELECT 1 FROM journal j WHERE j.item = i.id AND j.batch GLOB 'kept:cloud-off:*')`,
    )
    .all(list(ids)) as Row[];
  for (const { id } of held) sync.items.asBeforeOff(Number(id));
}
/**
 * A project that was off comes from elsewhere: a team has it, or another computer syncs it under a name that was never
 * switched off. What is here by then stays on this computer: what its person keeps, its summaries, and where the project
 * is in the private workspace (`open`) also the notes that nobody keeps, which would go there by themselves.
 */
function stayHere(sync: TeamSync, id: string, open: boolean): string[] {
  sync.db.prepare("UPDATE episodes SET share = 'blocked' WHERE project = ?").run(id);
  const notes = sync.db
    .prepare(
      "SELECT uid, private_to FROM items WHERE project = ? AND author IS NULL AND kind = 'project'",
    )
    .all(id) as Row[];
  return notes.filter((n) => open || n.private_to === 'me').map((n) => String(n.uid));
}
/** The notes that stay (`stayHere`), by their ids, until the project was read. */
const STAYING = 'cloud.staying';
const staying = (sync: TeamSync) => getMeta<string[]>(sync.db, STAYING) ?? [];
/** All of the project was read, also what another computer of theirs brought back. */
export function wasRead(sync: TeamSync) {
  const uids = staying(sync);
  if (!uids.length) return;
  setMeta(sync.db, STAYING, []);
  keepBehind(sync, uids);
}
/**
 * They stay on this computer. Not a note that stands in the project, or in `me:`: that was not written while this was off,
 * and taken away here it would be gone for all of their computers.
 */
function keepBehind(sync: TeamSync, uids: readonly string[]) {
  const batch = `kept:${newBatch('cloud-off')}`;
  for (const item of uids.map((uid) => sync.itemOf(uid))) {
    const kept = item && keptOf(item);
    if (!item || item.author || kept === 'here') continue;
    const uid = String(item.uid);
    if (!sync.noteStands(kept ? keptUid(uid) : uid))
      sync.items.keep(item.id, 'here', { by: 'sync', line: false, batch });
  }
}
/** A project came from the server that this computer did not sync (`TeamSync.addProject`). */
export function comes(sync: TeamSync, id: string, p: TeamProjectInfo) {
  if (quiet(sync)) return;
  const view = viewOf(sync);
  if (view.last({ id })?.off ?? view.alike({ id })) syncsAnyway(sync, id, p);
}
/**
 * A project that syncs has something here that is off: it was off itself, or a folder that was off became it (`from`).
 * What is of that time stays on this computer, once for each word. What comes later is of the time in which it syncs.
 */
export function syncsAnyway(
  sync: TeamSync,
  id: string,
  { name, personal }: { name: string; personal?: unknown },
  from = id,
) {
  const view = viewOf(sync);
  const had = view.mine(id);
  const last = view.last({ id: from });
  if (from !== id) keepBehind(sync, stayHere(sync, from, !!personal));
  else if (!had?.stayed)
    setMeta(sync.db, STAYING, [...staying(sync), ...stayHere(sync, id, !!personal)]);
  const now = { id, at: Date.now(), by: sync.me, there: Date.now() + view.heard.ahead };
  // A team has it. Your word is about your private workspace, and stands.
  if (!personal) {
    const there = last?.at ?? now.there;
    const word = { ...now, off: true, at: there - view.heard.ahead, there };
    return sayWord(sync.db, { ...word, told: true, stayed: true });
  }
  sayWord(sync.db, { ...now, off: false, only: true, stayed: true, told: true });
  say(
    sync,
    `${name} syncs: another computer of yours brought it. What was written here while it was off stays on this computer. To sync that too, run mypi cloud on in its folder.`,
  );
}
/** Whether something of a project that syncs stays here since it was off: `mypi cloud on` sends that. */
export const staysPartly = (sync: TeamSync, id: string) => !!viewOf(sync).mine(id)?.stayed;

/** How often this computer said something to the server: what was asked for before that is an old answer. */
const says = new WeakMap<TeamSync, number>();
export const saidSoFar = (sync: TeamSync) => says.get(sync) ?? 0;
function hear(sync: TeamSync, { words, now, epoch }: Switches) {
  // Two calls at once: an answer from before what was said last says nothing any more. Minutes apart, the server's clock
  // was set right.
  const before = heard(sync);
  if (now < before.now && before.now - now < 5000) return;
  const there = new Map(words.map((word) => [word.mark, word]));
  // Its data are older by now: it came back from a copy.
  const older = !words.length || (!!before.epoch && !!epoch && before.epoch !== epoch);
  const lost = !older
    ? []
    : before.words.filter((word) => {
        const known = there.get(word.mark);
        return known ? known.at < word.at : word.off;
      });
  for (const word of lost) there.set(word.mark, word);
  aheads.set(sync, now - Date.now());
  setMeta(sync.db, HEARD, {
    user: sync.me,
    words: [...there.values()],
    ahead: now - Date.now(),
    now,
    ...((epoch ?? before.epoch) ? { epoch: (epoch ?? before.epoch)! } : {}),
    ...(lost.length ? { lost } : {}),
  } satisfies Heard);
}
/** Tell the server. It answers with the projects it deleted. Null: it holds no switches (before 0.35.8). */
async function tell(sync: TeamSync, all: SwitchesBody): Promise<string[] | null> {
  if (!sync.features.has('switches')) return null;
  const deleted: string[] = [];
  const { words, records = [] } = all;
  const part = <T>(list: readonly T[], size: number, i: number) =>
    list.slice(i * size, (i + 1) * size);
  const calls = Math.max(Math.ceil(words.length / PER_CALL), Math.ceil(records.length / RECORDS));
  for (let i = 0; i < calls; i++) {
    says.set(sync, saidSoFar(sync) + 1);
    const answer = await sync
      .api!.post<SwitchesAnswer>('switches', {
        words: part(words, PER_CALL, i),
        records: part(records, RECORDS, i),
        seen: sync.readTo(),
      } satisfies SwitchesBody)
      .finally(() => says.set(sync, saidSoFar(sync) + 1));
    hear(sync, answer.switches);
    deleted.push(...answer.deleted);
  }
  return deleted;
}
const agoOf = (view: View, at: number) =>
  at <= LONG_AGO ? null : Math.max(0, view.heard.ahead + Date.now() - at);
/** All that the server has to hear of a project that was switched here: its names, its numbers, what is in `me:`. */
function wholeWord(sync: TeamSync, id: string, look: boolean): SwitchesBody | null {
  const view = viewOf(sync);
  const word = view.untold(id);
  if (!word || word.only) return null;
  const names = view.names({ id }, look).filter((name) => !name.byHand);
  const { first } = word;
  if (first && !names.some((name) => name.key === first))
    names.push({ id: localProjectId(first), key: first, first: true });
  const words = new Map<string, Said>();
  const ago = agoOf(view, view.time(word));
  for (const name of names) {
    const mark = view.mark(name);
    // By its first commit alone it may be another one, a fork: "on" says nothing of that.
    if (!mark || (!word.off && name.first)) continue;
    const row = sync.teamOf(name.id);
    const project = row?.personal ? String(row.id) : view.untold(name.id)?.project;
    words.set(mark, {
      mark,
      off: word.off,
      ago,
      ...(word.off && name.first ? { hold: true } : {}),
      ...(word.off && project ? { project } : {}),
    });
  }
  const ids = names.filter((name) => !name.first).map((name) => name.id);
  if (!word.off) return { words: [...words.values()] };
  const rows = (sql: string) => sync.db.prepare(sql).all(list(ids)) as Row[];
  return {
    words: [...words.values()],
    records: rows(
      `SELECT uid FROM team_records WHERE deleted = 0 AND version > 0 AND (${IN_ME})`,
    ).map((row) => String(row.uid)),
  };
}
/**
 * `mypi cloud off` or `on`, said on this computer. It counts here at once, and the server hears of it now, or with the
 * next look. `deleted`: the projects that the server deleted, or null when it could not hear yet. `copies`: those that
 * this computer synced, by their id there. `refused`: a no for good. Here it counts all the same.
 */
export async function switchProject(
  sync: TeamSync,
  id: string,
  off: boolean,
): Promise<{ deleted: string[] | null; copies: string[]; refused?: TeamError }> {
  const { db } = sync;
  const all = viewOf(sync)
    .names({ id }, true)
    .filter((name) => !name.byHand);
  const names = all.filter((name) => !name.first);
  const first = off ? all.find((name) => name.first)?.key : null;
  const ids = names.map((name) => name.id);
  const synced = () =>
    sync
      .projects()
      .filter((p) => p.personal && ids.includes(p.project))
      .map((p) => p.id);
  const by = sync.me || (getMeta<string>(db, 'team.me') ?? null);
  const can = !!sync.api && sync.features.has('switches');
  const copies = synced();
  let said = false;
  let gone = false;
  // Each name of it has the word: which of them git told, nobody asks again when the server hears later.
  const sayHere = () => {
    const at = Date.now();
    for (const one of ids) {
      const row = off ? sync.teamOf(one) : null;
      sayWord(db, {
        ...{ id: one, off, at, by },
        ...(first && one === id ? { first } : {}),
        ...(row?.personal ? { project: String(row.id) } : {}),
      });
    }
    said = true;
  };
  const told = async () => {
    sayHere();
    const deleted = await tell(sync, wholeWord(sync, id, true)!);
    wordsTold(db, ids, sync.me, viewOf(sync).heardAt);
    gone = !!deleted;
    return deleted;
  };
  try {
    if (!can) return (sayHere(), { deleted: null, copies });
    if (!off) return { deleted: await told(), copies };
    const marks = new Set(names.map((name) => viewOf(sync).mark(name)));
    const deleted = await sync.readFirst(goingOf(sync, sync.listed, marks, copies), told);
    return { deleted, copies };
  } catch (error) {
    // It counts here all the same. The server hears of it with the next look (`settle`).
    if (!said) sayHere();
    if (!(error instanceof TeamError)) throw error;
    const later = passesByItself(error.status) || error.code === NOT_READ;
    return { deleted: null, copies, ...(later ? {} : { refused: error }) };
  } finally {
    if (!off) goesAgain(sync, ids);
    else if (gone) notInMe(sync, ids);
    else stopInMe(sync, ids);
  }
}
/** The projects on the server that go with words of "off": by their fingerprint, or by their id there. */
const goingOf = (
  sync: TeamSync,
  listed: readonly TeamProjectInfo[],
  marks: ReadonlySet<string | null>,
  ids: readonly string[],
) =>
  listed.filter(
    (p) =>
      p.personal &&
      !p.mergedInto &&
      keyKind(p.remote) !== 'me' &&
      (ids.includes(p.id) || marks.has(markOf(sync, p.remote))),
  );
/** Whether somebody said "off" of a project here since then. */
export function offSince(sync: TeamSync, id: string, since: number): boolean {
  const word = viewOf(sync).mine(id);
  return !!word?.off && word.at >= since;
}
const say = (sync: TeamSync, message: string) => sync.options.emit('notify', { message });

/**
 * With each look at the server, before anything goes: what was said here goes there, and what was said on another
 * computer counts here. Returns whether what the server lists has changed by that.
 */
export async function settle(sync: TeamSync, me: MeResponse): Promise<boolean> {
  if (!sync.features.has('switches')) return false;
  if (me.switches) aheads.set(sync, me.switches.now - Date.now());
  if (!me.switches?.words.length && quiet(sync)) return false;
  wordsOf(sync.db, sync.me);
  hear(sync, me.switches ?? { words: [], now: Date.now() + heard(sync).ahead });
  const synced = new Map(sync.projects().map((p) => [p.id, p.project]));
  const listed = me.projects.filter((p): p is TeamProjectInfo => !!p);
  const deleted = await tellAll(sync, listed).catch((error: unknown) => {
    if (!(error instanceof TeamError) || passesByItself(error.status)) throw error;
    // A no for good is no reason to sync nothing else. The project stays off here, whatever the server has.
    sync.options.log(`cloud: the server did not take what is switched off: ${error.message}`);
    return [];
  });
  // Of these their person has just read.
  const told = new Set(deleted.map((id) => synced.get(id)));
  const view = viewOf(sync);
  let more = false;
  for (const p of view.projects()) {
    const last = view.last(p, { mine: true });
    const team = sync.teamOf(p.id);
    if (!last) continue;
    const had = view.mine(p.id);
    const heardNow = { id: p.id, at: last.at - view.heard.ahead, there: last.at, by: sync.me };
    if (team && !team.personal) {
      // A team's project is not touched by it: "off" waits for the day the team has it no more. "On" says that what
      // stayed here goes to their other computers: the notes they keep, and their summaries.
      if (last.off || !had?.off || view.time(had) >= last.at) continue;
      sayWord(sync.db, { ...heardNow, off: false, told: true });
      goesAgain(sync, view.alone(p));
      continue;
    }
    if (team && last.off && last.of !== p.id) {
      // Said on another computer just now, of a folder that is this repository here already: it is about this one too.
      const before = view.mine(last.of);
      const off = !before || view.time(before) < last.at - 5000;
      sayWord(
        sync.db,
        off
          ? { ...heardNow, off }
          : { ...heardNow, off, at: Date.now(), there: view.heard.now, only: true, told: true },
      );
      more ||= off;
      continue;
    }
    // Said here, or heard before: it counts already. A few seconds are the way there and back.
    if (had && !had.only && had.off === last.off && view.time(had) >= last.at - 5000) continue;
    sayWord(sync.db, { ...heardNow, off: last.off, told: true });
    const ids = view.alone(p);
    if (!last.off) {
      goesAgain(sync, ids);
      // It syncs again under a name that this computer does not have: then it joins by its own.
      if (hasNotes(sync, p.id)) sync.turnedOn.add(p.id);
    } else {
      stopInMe(sync, ids);
      // It synced here until now. Without a folder nobody works in it at this computer.
      if (team && p.root && !told.has(p.id) && hasNotes(sync, p.id))
        say(
          sync,
          `${p.name} no longer syncs: you switched it off. Its notes stay on this computer. To sync it, run mypi cloud on in its folder.`,
        );
    }
  }
  // Nobody has to wait for the next look with that.
  const last = more ? await tellAll(sync, listed) : [];
  return deleted.length + last.length > 0;
}
/**
 * What `me:` still has of a project that is off, as far as this computer knows. Mostly it went with the word. But a team
 * may have had the project then, or for a while since: its summaries, and what its person kept, were there for that.
 */
export async function leaveMe(sync: TeamSync) {
  if (!sync.features.has('switches') || quiet(sync)) return;
  const view = viewOf(sync);
  const off = view
    .projects()
    .filter((p) => !sync.teamOf(p.id) && view.last(p, { mine: true })?.off)
    .flatMap((p) => {
      const first = new Set(view.names(p).flatMap((name) => (name.first ? [name.id] : [])));
      return view.alone(p).filter((id) => !first.has(id));
    });
  if (!off.length) return;
  const records = (
    sync.db
      .prepare(
        `SELECT uid, json_extract(data, '$.scope') AS scope FROM team_records
         WHERE deleted = 0 AND version > 0 AND (${IN_ME})`,
      )
      .all(list(off)) as Row[]
  )
    // Not what another computer has in a project that syncs: there it was merged into that one.
    .filter(({ scope }) => {
      const id = scope ? resolveProject(sync.db, localProjectId(String(scope))) : null;
      return !id || !sync.teamOf(id);
    })
    .map((row) => String(row.uid));
  if (!records.length) return;
  const told = await tell(sync, { words: [], records }).catch((error: unknown) => {
    // Another computer changed one of them since. It is read first, and goes with the next look.
    if (error instanceof TeamError && error.code === NOT_READ) return null;
    throw error;
  });
  if (told) notInMe(sync, off);
}
/** All that the server does not know, or knows an older word of. Returns the projects that went by it. */
async function tellAll(sync: TeamSync, listed: readonly TeamProjectInfo[]): Promise<string[]> {
  const deleted: string[] = [];
  const synced = new Map(sync.projects().map((p) => [p.id, p.name]));
  const untold = cloudWords(sync.db).filter((word) => !word.told && word.by === sync.me);
  const whole = () => untold.flatMap((word) => wholeWord(sync, word.id, false) ?? []);
  // What it had heard before it came back from an older copy, as it was said.
  const { lost = [], now: clock } = viewOf(sync).heard;
  const again = lost.map(({ mark, off, at }) => ({ mark, off, ago: Math.max(0, clock - at) }));
  const sayAll = async () => {
    if (again.length) deleted.push(...((await tell(sync, { words: again })) ?? []));
    if (untold.length) {
      const all = whole();
      const words = new Map<string, Said>();
      for (const word of all.flatMap((one) => one.words))
        words.set(word.mark, { ...words.get(word.mark), ...word });
      const gone = await tell(sync, {
        words: [...words.values()],
        records: all.flatMap((one) => one.records ?? []),
      });
      // It holds none, or could not say yet what it can do: these words wait.
      if (!gone) return;
      deleted.push(...gone);
      wordsTold(
        sync.db,
        untold.map((word) => word.id),
        sync.me,
        viewOf(sync).heardAt,
      );
      for (const word of untold) {
        if (word.off) stopInMe(sync, viewOf(sync).alone({ id: word.id }));
        // Said while the server did not answer: now that it knows, it joins by itself.
        else if (hasNotes(sync, word.id)) sync.turnedOn.add(word.id);
      }
    }
    const more = otherNamesTold(sync);
    if (more.length) deleted.push(...((await tell(sync, { words: more })) ?? []));
  };
  const all = whole();
  const said: Said[] = [...again, ...all.flatMap((one) => one.words)];
  const marks = new Set(said.flatMap((word) => (word.off && !word.hold ? [word.mark] : [])));
  const ids = said.flatMap((word) => word.project ?? []);
  if (![...said, ...otherNamesTold(sync)].some((word) => word.off)) await sayAll();
  else await sync.readFirst(goingOf(sync, listed, marks, ids), sayAll);
  // It had come back by another computer: nobody said anything on this one just now.
  for (const name of deleted.flatMap((id) => synced.get(id) ?? []))
    say(
      sync,
      `${name} is off again, on all your computers. Another one had brought it back. To sync it, run mypi cloud on in its folder.`,
    );
  return deleted;
}
/** The other names of what is off or on by now. Such a word only holds: nobody said it of a project by that name. */
function otherNamesTold(sync: TeamSync): Said[] {
  const more = new Map<string, Said>();
  const now = viewOf(sync);
  for (const p of now.projects()) {
    const last = now.last(p, { mine: true });
    if (!last || now.mine(p.id)?.only) continue;
    for (const name of now.names(p)) {
      const mark = now.mark(name);
      const known = now.there_(mark);
      if (!mark || name.byHand) continue;
      if (known && (known.off === last.off || known.at >= last.at)) continue;
      more.set(mark, {
        mark,
        off: last.off,
        ago: agoOf(now, last.at),
        ...(last.off ? { hold: true } : {}),
      });
    }
  }
  return [...more.values()];
}
const hasNotes = (sync: TeamSync, project: string) =>
  !!sync.db.prepare("SELECT 1 FROM items WHERE project = ? AND kind = 'project'").get(project);
/**
 * Somebody works in a project that is off by a word about another name of it, or about its first commit. From now on
 * the word is its own, and the server hears so before the next look.
 */
export async function takesWord(sync: TeamSync, p: Named) {
  const view = viewOf(sync);
  const last = view.last(p, { look: true });
  if (last?.off && !view.mine(p.id))
    sayWord(sync.db, {
      id: p.id,
      off: true,
      at: last.at - view.heard.ahead,
      there: last.at,
      by: sync.me,
      told: true,
    });
  if (sync.api && sync.features.has('switches')) await tellAll(sync, sync.listed);
}
/** Other projects that stood in this folder: those that still sync, or those that are off. Their person reads of them. */
export function alsoHere(sync: TeamSync, p: Named, off: boolean): string[] {
  if (!p.root) return [];
  const view = viewOf(sync);
  const names = new Set(view.names(p).map((name) => name.id));
  return view
    .projects()
    .filter((q) => q.root === p.root && !names.has(q.id))
    .filter((q) => (off ? !sync.teamOf(q.id) && view.last(q)?.off : sync.teamOf(q.id)?.personal))
    .map((q) => q.name);
}
/** The names that a project had here before, and that a server and other computers may know it by. */
export function namesBefore(sync: TeamSync, id: string): { name: string; key: string }[] {
  const view = viewOf(sync);
  const own = new Set(view.projects().map((p) => p.id));
  return view
    .names({ id })
    .filter((one) => one.id !== id && !one.byHand && !one.first && !own.has(one.id))
    .flatMap(({ id: old, key }) =>
      key && view.mine(old) ? [{ name: view.nameOf(old) ?? key, key }] : [],
    );
}
/** Its other names that are projects of their own here: a folder that synced, before it was a repository. */
export function otherNames(sync: TeamSync, id: string): string[] {
  const view = viewOf(sync);
  const own = new Set(view.projects().map((p) => p.id));
  return view
    .names({ id })
    .map((name) => name.id)
    .filter((one) => one !== id && own.has(one));
}
