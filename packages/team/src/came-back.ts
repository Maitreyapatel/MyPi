// A project was switched off, and is on again (0.35.8). Its person's computers changed notes apart from each other
// meanwhile, or one of them had not heard of the last change before "off". Each brings what it has, with how long ago
// every part of a note was changed here, and of each part the newer one counts (`newerParts` in the protocol). In whatever
// order they come, all of them end with the same.
import { keptOf, newBatch, type RemoteNote } from '@mypi/memory';
import {
  findSecret,
  forTeam,
  keptUid,
  newerParts,
  PART_NAMES,
  samePart,
  unkeptUid,
  type Dated,
  type MemoryItem,
  type PartTimes,
  type TeamRecord,
} from '@mypi/shared';
import { keepHere, noteIn, takeChange, type Known } from './apply.js';
import { queueMe } from './me.js';
import { aheadOf, wasOff } from './switched-off.js';
import type { TeamSync } from './sync.js';

/** The parts of a note as a record would say them. */
function partsOf(sync: TeamSync, item: MemoryItem): Record<string, unknown> {
  const next = item.supersededBy ? sync.items.get(item.supersededBy) : undefined;
  return {
    text: forTeam(item.text),
    type: item.type,
    status: item.status,
    supersededBy: next?.uid ?? null,
    paths: item.paths?.length ? item.paths : null,
  };
}
/** The last record of a note that this computer knew, kept or open: what it had in common with the others. */
function lastKnown(sync: TeamSync, item: MemoryItem): Known | undefined {
  return [String(item.uid), keptUid(String(item.uid))]
    .flatMap((uid) => [sync.known('note', uid), sync.was(uid)])
    .filter((known) => !!known && !known.deleted && known.author === sync.me)
    .sort((a, b) => b!.updated - a!.updated)[0];
}
/** A note as it is here, and since when, by the server's clock. */
function dated(sync: TeamSync, item: MemoryItem): Dated {
  const data = partsOf(sync, item);
  const known = lastKnown(sync, item);
  const here = sync.items.history(item.id);
  const times: PartTimes = {};
  for (const part of PART_NAMES) {
    // Where the server says one time for all of it, none of its parts was changed later.
    const there = (known?.data.times as PartTimes | undefined)?.[part] ?? known?.updated ?? 0;
    times[part] =
      known && samePart(part, known.data, data)
        ? there
        : // Changed here since the last record: then it is newer than that, whatever the clock said.
          Math.max(here[part].at + aheadOf(sync), there + 1);
  }
  return { data, times };
}
/** With a note that goes to your private workspace: how long ago each part of it was changed. */
export function agesOf(sync: TeamSync, item: MemoryItem): PartTimes | undefined {
  if (item.author || item.kind !== 'project' || !sync.features.has('switches')) return undefined;
  const now = Date.now() + aheadOf(sync);
  const { times } = dated(sync, item);
  return Object.fromEntries(PART_NAMES.map((part) => [part, Math.max(0, now - times[part]!)]));
}
/** Where a note is by its record: another computer may have moved it, with its project, to one that syncs. */
function homeOf(sync: TeamSync, item: MemoryItem, r: TeamRecord): string | null {
  if (r.uid !== unkeptUid(r.uid) || sync.teamOf(item.project)) return item.project;
  const row = sync.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(r.project);
  return row ? String(row.project) : item.project;
}
/**
 * The note is as the server has it, which knows what is newest. `sent`: what went there; what was changed here since that
 * goes next.
 */
export function asThere(
  sync: TeamSync,
  item: MemoryItem,
  r: TeamRecord,
  batch: string,
  sent: Record<string, unknown> = partsOf(sync, item),
): number {
  const note = noteIn(sync, r, homeOf(sync, item, r), null);
  const here = partsOf(sync, item);
  const mine = (part: (typeof PART_NAMES)[number]) => !samePart(part, here, sent);
  const next: RemoteNote = {
    ...note,
    paths: (r.data.paths as string[] | null | undefined) ?? null,
  };
  if (mine('text') || here.text === note.text) next.text = item.text;
  if (mine('type')) next.type = item.type;
  if (mine('status')) Object.assign(next, { status: item.status, supersededBy: item.supersededBy });
  else if (note.status === 'superseded') next.supersededBy ??= item.supersededBy;
  if (mine('paths') || !sync.features.has('note-paths')) delete next.paths;
  const same =
    next.project === item.project &&
    next.text === item.text &&
    next.type === item.type &&
    next.status === item.status &&
    next.supersededBy === item.supersededBy &&
    (next.paths === undefined || samePart('paths', { paths: next.paths }, here));
  if (same) return 0;
  sync.items.applyRemote(String(item.uid), next, batch);
  return 1;
}
/**
 * A record of one of your notes comes in, whose project was off for a while, and is new to this computer since. Undefined:
 * it has nothing to do with that, and is taken as ever.
 */
export function cameBack(
  sync: TeamSync,
  r: TeamRecord,
  known: Known | undefined,
  batch: string,
): number | undefined {
  // One that was deleted there stands for nothing by now: the note came again.
  if ((known && !known.deleted) || r.kind !== 'note' || r.deleted || r.author !== sync.me)
    return undefined;
  if (!sync.isPrivate(r.project)) return undefined;
  const uid = unkeptUid(r.uid);
  let item = sync.itemOf(uid);
  if (!item || item.author || item.kind !== 'project' || findSecret(item.text)) return undefined;
  if (!wasOff(sync, item.project)) return undefined;
  const was = sync.was(r.uid);
  // It stayed here since its project was off, by nobody's word: now it is there by another computer.
  if (sync.items.asBeforeOff(item.id)) item = sync.items.require(item.id);
  const toMe = r.uid !== uid;
  if (toMe && keptOf(item) === 'here' && sync.items.said(item.id)?.by === 'user') return undefined;
  if (toMe && keptOf(item) !== 'me') {
    keepHere(sync, item, 'me');
    item = sync.items.require(item.id);
  }
  const ours = dated(sync, item);
  // An older MyPi sent it, and nobody can say since when it is so. What it says and was here before is no news.
  if (!r.times) {
    sync.saveRecord(r);
    const note = noteIn(sync, r, homeOf(sync, item, r), null);
    const here = sync.items.history(item.id);
    const base = { ...ours.data, ...was?.data };
    for (const part of PART_NAMES)
      if (here[part].had.has(JSON.stringify(r.data[part] ?? null)))
        Object.assign(base, { [part]: r.data[part] ?? null });
    const changed = takeChange(sync, item, note, base, batch);
    const now = sync.items.require(item.id);
    const all = partsOf(sync, now);
    if (toMe === !!keptOf(now)) {
      if (!toMe) sync.items.mark(now.id, 'shared');
      if (PART_NAMES.every((part) => samePart(part, all, r.data))) sync.drop('note', r.uid);
      else if (toMe) queueMe(sync, now, 0);
      else sync.queue('note', r.uid, r.project, 0);
    }
    return changed;
  }
  const theirs: Dated = { data: r.data, times: r.times };
  // Open there, and kept here: it stays kept, with what is newer there. That record leaves the project (`setApart`).
  if (!toMe && keptOf(item)) {
    sync.saveRecord(r);
    const { data } = newerParts(ours, theirs);
    return asThere(sync, item, { ...r, data: { ...r.data, ...data } }, batch);
  }
  // Something of it is newer here: that goes first, and the server answers with what both make.
  if (newerParts(theirs, ours).changed.length) {
    if (toMe) queueMe(sync, item, 0);
    else sync.queue('note', r.uid, r.project, 0);
    return 0;
  }
  sync.saveRecord(r);
  sync.drop('note', r.uid);
  if (!toMe) sync.items.mark(item.id, 'shared');
  return asThere(sync, item, r, batch);
}
/** After a push of whole notes: what the server made of one, with what another computer had sent. */
export function mergedThere(
  sync: TeamSync,
  uid: string,
  r: TeamRecord,
  sent: Record<string, unknown>,
) {
  const item = sync.itemOf(unkeptUid(uid));
  if (item && !item.author && !r.deleted) asThere(sync, item, r, newBatch('team'), sent);
}
