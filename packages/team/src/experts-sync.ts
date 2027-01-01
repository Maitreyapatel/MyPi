// Your experts on all your computers (0.39, STEP2B in the plans, ADR 0016): to your own `me:` project and back, as your MyPi's
// page and rules travel (agent.ts). Never to a team: the server keeps them in `me:` only.
// - One made here goes with both parts: what this computer wrote of it, and what its person chose. Only this computer writes
//   the first part (T72); any computer, and the dashboard, the second.
// - It stays here when it rests on a note kept to this computer (T70), when its project syncs nowhere, or with `cloud me off`.
// - One from another computer is kept apart (`expert_records`). Its person's choices about it go back from here too.
import { randomBytes } from 'node:crypto';
import {
  applyExpertRecord,
  choiceAt,
  expertParts,
  expertUseCounts,
  laterPart,
  listExperts,
  partsOfRecord,
  projectName,
  CHOSEN_KEYS,
  WRITTEN_KEYS,
  type ExpertRecordData,
  type Expert,
  type ExpertWritten,
  type Row,
} from '@mypi/memory';
import {
  findSecret,
  getMeta,
  LIMITS,
  setMeta,
  type PushOp,
  type PushResult,
  type TeamRecord,
} from '@mypi/shared';
import { keyOf, meOn, meRow } from './me.js';
import { EXPERTS_UNSURE, offHere } from './switched-off.js';
import type { TeamSync } from './sync.js';

/**
 * Whether this part goes to the server: it is newer than the one the server has, or as new and its fields sort later. Both
 * sides keep such a part (`laterPart`), so it must reach the other side too.
 */
const ahead = (
  at: number,
  part: Record<string, unknown>,
  shadow: Record<string, unknown>,
  time: 'writtenAt' | 'chosenAt',
  keys: readonly string[],
) => laterPart(at, part, Number(shadow[time] ?? 0), shadow, keys);

/** Its reason as it goes: one that stays here, for any reason, is "another expert" there (here it keeps its `@name`). */
function sentReason(
  e: Expert,
  all: Expert[],
  staying: { has: (id: number) => boolean },
): string | null {
  let reason = e.reason ?? null;
  for (const other of all)
    if (
      reason &&
      !other.received &&
      other.scope === e.scope &&
      other.id !== e.id &&
      reason.includes(`@${other.slug}`) &&
      staying.has(other.id)
    )
      reason = reason.replace(
        new RegExp(`@${escape(other.slug)}(?![\\w-])`, 'g'),
        'another expert',
      );
  return reason;
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether your experts go to your other computers: the server keeps them, and you let notes about you go. */
export const expertsTravel = (sync: TeamSync) => sync.features.has('experts') && meOn(sync);
/** The server whose experts this computer has had all of, once (`GET /v1/experts`). */
const LOADED = 'team.experts.loaded';
/**
 * Records the server refused, by uid, with the times of what was refused: they go again only once something changed here.
 * Else one the server cannot take would go at every sync.
 */
const REFUSED = 'team.experts.refused';
const refusedOf = (sync: TeamSync) => getMeta<Record<string, string>>(sync.db, REFUSED) ?? {};
const timesOf = (row: Row) => `${Number(row.written_at ?? 0)}:${Number(row.chosen_at ?? 0)}`;
const newUid = () => `x_${randomBytes(8).toString('hex')}`;
const shadowData = (row: Row | undefined) =>
  row && Number(row.version) > 0 && !Number(row.deleted)
    ? (JSON.parse(String(row.data)) as Partial<ExpertRecordData>)
    : null;
const shadowOf = (sync: TeamSync, uid: string) =>
  sync.db.prepare("SELECT * FROM team_records WHERE kind = 'expert' AND uid = ?").get(uid) as
    | Row
    | undefined;

/**
 * Whether one made here stays on this computer whatever happens to its project: it rests on a note kept here (T70), its
 * topic's name has words of a note kept here in the project, which a model may have named it from before that note left the
 * topic, or its words look like a secret, as a topic's name with one stays (topics.ts). One that went before leaves the
 * server then.
 */
function keptHere(db: TeamSync['db'], e: Expert, parts = expertParts(db, e.id, e)): boolean {
  if (e.here) return true;
  if (!parts) return false;
  // `here` holds the names too: a topic's name, own name or `@name` with words of a note kept here (`listExperts`).
  const words = [parts.topicName, parts.summary, parts.chosen.name, parts.chosen.own];
  return !!findSecret([projectName(db, e.scope), ...words].filter(Boolean).join('\n'));
}

/**
 * The server found this computer's clock ahead (`CLOCK_AHEAD`): what it stamped itself of a record counts from now, at the
 * latest; of one made here, its parts; of another's, its choice. While the clock is still ahead that changes nothing; once it
 * is set right, the next push goes. Times that came with records stay.
 */
export function expertClockAhead(db: TeamSync['db'], uid: string, now = Date.now()): boolean {
  // Never below what the server has, plus one: as a choice made here counts (`choiceAt`).
  const shadow = db
    .prepare("SELECT data FROM team_records WHERE kind = 'expert' AND uid = ? AND deleted = 0")
    .get(uid) as Row | undefined;
  const there = shadow ? (JSON.parse(String(shadow.data)) as Record<string, unknown>) : {};
  const floor = (key: string) => Number(there[key] ?? 0) + 1;
  // No later than now, nor below that floor; never later than it was.
  const lower = (at: number, least: number) => Math.min(at, Math.max(now, least));
  let changed = false;
  const made = db
    .prepare('SELECT id, chose_at, chosen_at, written_at FROM experts WHERE uid = ?')
    .get(uid) as Row | undefined;
  if (made) {
    const next = {
      chose_at: made.chose_at == null ? null : lower(Number(made.chose_at), floor('chosenAt')),
      chosen_at: made.chosen_at == null ? null : lower(Number(made.chosen_at), floor('chosenAt')),
      written_at:
        made.written_at == null ? null : lower(Number(made.written_at), floor('writtenAt')),
    };
    changed =
      next.chose_at !== (made.chose_at == null ? null : Number(made.chose_at)) ||
      next.chosen_at !== (made.chosen_at == null ? null : Number(made.chosen_at)) ||
      next.written_at !== (made.written_at == null ? null : Number(made.written_at));
    if (changed)
      db.prepare('UPDATE experts SET chose_at = ?, chosen_at = ?, written_at = ? WHERE id = ?').run(
        next.chose_at,
        next.chosen_at,
        next.written_at,
        Number(made.id),
      );
  }
  const row = db
    .prepare('SELECT id, data, chosen_at FROM expert_records WHERE uid = ? AND deleted = 0')
    .get(uid) as Row | undefined;
  if (row) {
    const at = lower(Number(row.chosen_at), floor('chosenAt'));
    if (at !== Number(row.chosen_at)) {
      const data = JSON.parse(String(row.data)) as Record<string, unknown>;
      db.prepare('UPDATE expert_records SET chosen_at = ?, data = ? WHERE id = ?').run(
        at,
        JSON.stringify({ ...data, chosenAt: at }),
        Number(row.id),
      );
      changed = true;
    }
  }
  return changed;
}

/** Once a server keeps experts: all of yours it has, also those made before this computer asked for them. */
export async function loadExperts(sync: TeamSync): Promise<void> {
  const server = sync.link?.server;
  if (!server || !sync.api || !expertsTravel(sync) || getMeta<string>(sync.db, LOADED) === server)
    return;
  const answer = await sync.api.get<{ records: TeamRecord[] }>('experts').catch(() => null);
  if (!answer) return;
  for (const record of answer.records) if (record.kind === 'expert') sync.saveRecord(record);
  setMeta(sync.db, LOADED, server);
}

/**
 * With each sync, both ways: what came from the server is taken in, and what changed here is queued. Returns how many records
 * it queued.
 */
export function sweepExperts(sync: TeamSync): number {
  const me = meRow(sync);
  if (!me) return 0;
  const db = sync.db;
  for (const row of db
    .prepare("SELECT * FROM team_records WHERE kind = 'expert' AND team = ? AND version > 0")
    .all(String(me.id)) as Row[])
    applyExpertRecord(db, {
      uid: String(row.uid),
      deleted: !!Number(row.deleted),
      data: JSON.parse(String(row.data)) as Record<string, unknown>,
    });
  const travel = expertsTravel(sync);
  // A server that keeps no experts (gone back to 0.38, say) gets none, not even a take-back: it comes once it keeps them.
  if (!sync.features.has('experts')) return 0;
  const unsure = new Set(getMeta<string[]>(db, EXPERTS_UNSURE) ?? []);
  // Not travelling, one that went before and is kept here now still leaves the server (with `cloud me off`, say).
  if (
    !travel &&
    !unsure.size &&
    !db
      .prepare(
        "SELECT 1 FROM team_records WHERE kind = 'expert' AND deleted = 0 AND version > 0 LIMIT 1",
      )
      .get()
  )
    return 0;
  const now = Date.now();
  const off = offHere(sync);
  const counts = expertUseCounts(db);
  const refused = refusedOf(sync);
  let queued = 0;
  const queue = (uid: string, row?: Row) => {
    if (row && refused[uid] === timesOf(row)) return;
    sync.queue('expert', uid, String(me.id), 0);
    queued++;
  };
  const all = listExperts(db);
  // Each expert's parts and whether it stays here, worked out once a sweep, and only where they are asked for.
  const partsMemo = new Map<number, ReturnType<typeof expertParts>>();
  const partsOf = (e: Expert) => {
    if (!partsMemo.has(e.id)) partsMemo.set(e.id, expertParts(db, e.id, e));
    return partsMemo.get(e.id)!;
  };
  const hereMemo = new Map<number, boolean>();
  const isHere = (e: Expert) => {
    if (!hereMemo.has(e.id)) hereMemo.set(e.id, keptHere(db, e, partsOf(e)));
    return hereMemo.get(e.id)!;
  };
  // Its project syncs somewhere: what it says may go.
  const travels = (scope: string) =>
    !!keyOf(sync, scope) && !!sync.teamOf(scope) && !off.has(scope);
  // Those that stay here, for any reason (`keptHere`): a reason that goes never names one.
  const byId = new Map(all.map((x) => [x.id, x]));
  const staying = { has: (id: number) => isHere(byId.get(id)!) };
  for (const e of all) {
    if (e.received) continue;
    const row = db.prepare('SELECT * FROM experts WHERE id = ?').get(e.id) as Row;
    const shadow = row.uid ? shadowData(shadowOf(sync, String(row.uid))) : null;
    // It went once, and may be there still.
    const went = !!shadow || unsure.has(String(row.uid));
    if (!travel) {
      if (went && isHere(e)) queue(String(row.uid));
      continue;
    }
    // Its project syncs nowhere, or is off: it stays here, as its notes do. What went before stays there.
    if (!travels(e.scope)) {
      // It went once, and is kept here now: it goes from the server and your other computers too.
      if (went && isHere(e)) queue(String(row.uid));
      continue;
    }
    const key = keyOf(sync, e.scope)!;
    const parts = partsOf(e);
    const here = isHere(e);
    if (here || !parts) {
      // It went once, and is kept here now: it goes from the server and your other computers too.
      if (here && went) queue(String(row.uid));
      continue;
    }
    // Cut as the protocol keeps them: a field it refuses would keep the whole record here.
    const written: ExpertWritten = {
      scope: key,
      scopeName: projectName(db, e.scope)?.slice(0, 200) ?? null,
      topicName: parts.topicName,
      summary: parts.summary,
      notes: parts.notes,
      size: {
        notes: e.notes,
        sessions: e.sessions,
        first: e.first,
        last: e.last,
        used: counts.get(e.id) ?? 0,
      },
      reason: sentReason(e, all, staying)?.slice(0, 300) ?? null,
      lost: parts.lost,
      read: parts.read,
      named: parts.named,
    };
    // Too large for the server all the same (its words full of quotes, say): it goes without its summary, as a large one does.
    // Measured with the longest times a record can have.
    const longest = Number.MAX_SAFE_INTEGER;
    if (
      JSON.stringify({ ...written, ...parts.chosen, writtenAt: longest, chosenAt: longest })
        .length > LIMITS.expert
    ) {
      written.summary = null;
      written.read = [];
    }
    const said = { ...written, ...parts.chosen };
    const now_ = partsOfRecord(said);
    const sets: string[] = [];
    const values: (string | number)[] = [];
    let uid = row.uid == null ? null : String(row.uid);
    if (!uid) {
      uid = newUid();
      sets.push('uid = ?');
      values.push(uid);
    }
    if (now_.written !== row.written) {
      sets.push('written = ?', 'written_at = ?');
      values.push(now_.written, Math.max(now, Number(row.written_at ?? 0) + 1));
    }
    // A choice counts from when it was made here, not from this sync (`choiceAt`); one that put back what was said too.
    if (now_.chosen !== row.chosen || choiceAt(row) > Number(row.chosen_at ?? 0)) {
      sets.push('chosen = ?', 'chosen_at = ?');
      values.push(now_.chosen, choiceAt(row));
    }
    if (sets.length)
      db.prepare(`UPDATE experts SET ${sets.join(', ')} WHERE id = ?`).run(...values, e.id);
    const after = db.prepare('SELECT * FROM experts WHERE id = ?').get(e.id) as Row;
    if (
      !shadow ||
      ahead(
        Number(after.written_at),
        JSON.parse(String(after.written)) as Record<string, unknown>,
        shadow,
        'writtenAt',
        WRITTEN_KEYS,
      ) ||
      ahead(
        Number(after.chosen_at),
        JSON.parse(String(after.chosen)) as Record<string, unknown>,
        shadow,
        'chosenAt',
        CHOSEN_KEYS,
      )
    )
      queue(uid, after);
  }
  // One made here that is listed no more, as a proposal whose topic went: it leaves your other computers.
  const listed = new Set(all.map((e) => e.id));
  for (const row of db.prepare('SELECT id, uid FROM experts WHERE uid IS NOT NULL').all() as Row[])
    if (
      !listed.has(Number(row.id)) &&
      (shadowData(shadowOf(sync, String(row.uid))) || unsure.has(String(row.uid)))
    )
      queue(String(row.uid));
  // Your choices about those of your other computers, made here.
  for (const row of db
    .prepare('SELECT uid, written_at, chosen_at, data FROM expert_records WHERE deleted = 0')
    .all() as Row[]) {
    const shadow = shadowData(shadowOf(sync, String(row.uid)));
    const data = JSON.parse(String(row.data)) as Record<string, unknown>;
    if (shadow && ahead(Number(row.chosen_at), data, shadow, 'chosenAt', CHOSEN_KEYS))
      queue(String(row.uid), row);
  }
  return queued;
}

/** The op for one expert: the parts the server has older than here; null when it has them all, or the expert stays here. */
export function buildExpertOp(
  sync: TeamSync,
  base: Omit<PushOp, 'patch'>,
  shadowRow: Row | undefined,
): PushOp | null {
  const travel = expertsTravel(sync);
  const db = sync.db;
  if (!sync.features.has('experts')) return null;
  const shadow = shadowData(shadowRow);
  const local = db.prepare('SELECT * FROM experts WHERE uid = ?').get(base.uid) as Row | undefined;
  // It went once, and may be there still (`EXPERTS_UNSURE`).
  const went = !!shadow || (getMeta<string[]>(db, EXPERTS_UNSURE) ?? []).includes(base.uid);
  if (!travel && !(local && went)) return null;
  if (local) {
    const e = listExperts(db).find((x) => x.id === Number(local.id));
    // It is kept here now: it leaves your other computers, also when experts travel no more.
    if (!e || keptHere(db, e)) return went ? { ...base, deleted: true } : null;
    if (!travel) return null;
    if (local.written == null || local.chosen == null) return null;
    const written = JSON.parse(String(local.written)) as Record<string, unknown>;
    const chosen = JSON.parse(String(local.chosen)) as Record<string, unknown>;
    const sendWritten =
      !shadow || ahead(Number(local.written_at), written, shadow, 'writtenAt', WRITTEN_KEYS);
    const sendChosen =
      !shadow || ahead(Number(local.chosen_at), chosen, shadow, 'chosenAt', CHOSEN_KEYS);
    if (!sendWritten && !sendChosen) return null;
    return {
      ...base,
      patch: {
        ...(sendWritten ? { ...written, writtenAt: Number(local.written_at) } : {}),
        ...(sendChosen ? { ...chosen, chosenAt: Number(local.chosen_at) } : {}),
      },
    };
  }
  const there = db
    .prepare('SELECT * FROM expert_records WHERE uid = ? AND deleted = 0')
    .get(base.uid) as Row | undefined;
  if (!there || !shadow) return null;
  const data = JSON.parse(String(there.data)) as Record<string, unknown>;
  if (!ahead(Number(there.chosen_at), data, shadow, 'chosenAt', CHOSEN_KEYS)) return null;
  return {
    ...base,
    patch: {
      ...Object.fromEntries(CHOSEN_KEYS.map((key) => [key, data[key] ?? null])),
      chosenAt: Number(there.chosen_at),
    },
  };
}

/** After a push: the server answers with what it has, of each part the newer one. */
export function expertPushed(sync: TeamSync, op: PushOp, result: PushResult): void {
  if (result.record)
    applyExpertRecord(sync.db, {
      uid: result.record.uid,
      deleted: result.record.deleted,
      data: result.record.data,
    });
  if (!result.ok) sync.options.log(`team: an expert not synced: ${result.error ?? 'refused'}`);
  // Refused for what it says: it goes again once it says something else. A clock ahead, a gone record, or a server that
  // keeps no experts (yet), is tried again.
  const row = (sync.db
    .prepare('SELECT written_at, chosen_at FROM experts WHERE uid = ?')
    .get(op.uid) ??
    sync.db
      .prepare('SELECT written_at, chosen_at FROM expert_records WHERE uid = ?')
      .get(op.uid)) as Row | undefined;
  const refused = refusedOf(sync);
  if (
    !result.ok &&
    !result.record &&
    row &&
    result.code === undefined &&
    !/both of its parts|Unknown record kind|keeps experts from/.test(result.error ?? '')
  )
    setMeta(sync.db, REFUSED, { ...refused, [op.uid]: timesOf(row) });
  else if (result.ok && op.uid in refused) {
    delete refused[op.uid];
    setMeta(sync.db, REFUSED, refused);
  }
  // The server has it as sent, or had it not: it is sure now.
  const unsure = getMeta<string[]>(sync.db, EXPERTS_UNSURE) ?? [];
  if (result.ok && unsure.includes(op.uid))
    setMeta(
      sync.db,
      EXPERTS_UNSURE,
      unsure.filter((uid) => uid !== op.uid),
    );
  // The server has it no more (its project was switched off, say): it goes whole next time.
  if (!result.ok && !result.record && /both of its parts/.test(result.error ?? ''))
    sync.db.prepare("DELETE FROM team_records WHERE kind = 'expert' AND uid = ?").run(op.uid);
}
/** The fields of each part, for tests and readers. */
export const EXPERT_PART_KEYS = { written: WRITTEN_KEYS, chosen: CHOSEN_KEYS } as const;
