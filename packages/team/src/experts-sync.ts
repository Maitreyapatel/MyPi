// Your experts on all your computers (0.39, STEP2B in the plans, ADR 0016): to your own `me:` project and back, as your MyPi's
// page and rules travel (agent.ts). Never to a team: the server keeps them in `me:` only.
// - One made here goes with both parts: what this computer wrote of it, and what its person chose. Only this computer writes
//   the first part (T72); any computer, and the dashboard, the second.
// - It stays here when it rests on a note kept to this computer (T70), when its project syncs nowhere, or with `cloud me off`.
// - One from another computer is kept apart (`expert_records`). Its person's choices about it go back from here too.
import { randomBytes } from 'node:crypto';
import {
  applyExpertRecord,
  expertParts,
  expertUseCounts,
  listExperts,
  partsOfRecord,
  projectName,
  CHOSEN_KEYS,
  WRITTEN_KEYS,
  type ExpertRecordData,
  type ExpertWritten,
  type Row,
} from '@mypi/memory';
import {
  findSecret,
  getMeta,
  setMeta,
  type PushOp,
  type PushResult,
  type TeamRecord,
} from '@mypi/shared';
import { keyOf, meOn, meRow } from './me.js';
import { offHere } from './switched-off.js';
import type { TeamSync } from './sync.js';

/** Whether your experts go to your other computers: the server keeps them, and you let notes about you go. */
export const expertsTravel = (sync: TeamSync) => sync.features.has('experts') && meOn(sync);
/** The server whose experts this computer has had all of, once (`GET /v1/experts`). */
const LOADED = 'team.experts.loaded';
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
 * Whether one made here stays on this computer whatever happens to its project: it rests on a note kept here (T70), or its
 * words look like a secret, as a topic's name with one stays (topics.ts). One that went before leaves the server then.
 */
function keptHere(
  db: TeamSync['db'],
  e: { id: number; here?: true; scope: string },
  parts = expertParts(db, e.id),
): boolean {
  if (e.here) return true;
  if (!parts) return false;
  const words = [parts.topicName, parts.summary, parts.chosen.name, parts.chosen.own];
  return !!findSecret([projectName(db, e.scope), ...words].filter(Boolean).join('\n'));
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
  if (!expertsTravel(sync)) return 0;
  const now = Date.now();
  const off = offHere(sync);
  const counts = expertUseCounts(db);
  let queued = 0;
  const queue = (uid: string) => {
    sync.queue('expert', uid, String(me.id), 0);
    queued++;
  };
  const all = listExperts(db);
  for (const e of all) {
    if (e.received) continue;
    const row = db.prepare('SELECT * FROM experts WHERE id = ?').get(e.id) as Row;
    const key = keyOf(sync, e.scope);
    const parts = expertParts(db, e.id);
    const here = keptHere(db, e, parts);
    // Its project syncs nowhere, or is off: it stays here, as its notes do. What went before stays there.
    const stays = here || !key || !sync.teamOf(e.scope) || off.has(e.scope);
    const shadow = row.uid ? shadowData(shadowOf(sync, String(row.uid))) : null;
    if (stays || !parts) {
      // It went once, and is kept here now: it goes from the server and your other computers too.
      if (here && shadow) queue(String(row.uid));
      continue;
    }
    const written: ExpertWritten = {
      scope: key,
      scopeName: projectName(db, e.scope),
      topicName: parts.topicName,
      summary: parts.summary,
      notes: parts.notes.slice(0, 300),
      size: {
        notes: e.notes,
        sessions: e.sessions,
        first: e.first,
        last: e.last,
        used: counts.get(e.id) ?? 0,
      },
      reason: e.reason,
    };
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
    if (now_.chosen !== row.chosen) {
      sets.push('chosen = ?', 'chosen_at = ?');
      values.push(now_.chosen, Math.max(now, Number(row.chosen_at ?? 0) + 1));
    }
    if (sets.length)
      db.prepare(`UPDATE experts SET ${sets.join(', ')} WHERE id = ?`).run(...values, e.id);
    const after = db.prepare('SELECT * FROM experts WHERE id = ?').get(e.id) as Row;
    if (
      !shadow ||
      Number(shadow.writtenAt ?? 0) < Number(after.written_at) ||
      Number(shadow.chosenAt ?? 0) < Number(after.chosen_at)
    )
      queue(uid);
  }
  // One made here that is listed no more, as a proposal whose topic went: it leaves your other computers.
  const listed = new Set(all.map((e) => e.id));
  for (const row of db.prepare('SELECT id, uid FROM experts WHERE uid IS NOT NULL').all() as Row[])
    if (!listed.has(Number(row.id)) && shadowData(shadowOf(sync, String(row.uid))))
      queue(String(row.uid));
  // Your choices about those of your other computers, made here.
  for (const row of db
    .prepare('SELECT uid, chosen_at FROM expert_records WHERE deleted = 0')
    .all() as Row[]) {
    const shadow = shadowData(shadowOf(sync, String(row.uid)));
    if (shadow && Number(shadow.chosenAt ?? 0) < Number(row.chosen_at)) queue(String(row.uid));
  }
  return queued;
}

/** The op for one expert: the parts the server has older than here; null when it has them all, or the expert stays here. */
export function buildExpertOp(
  sync: TeamSync,
  base: Omit<PushOp, 'patch'>,
  shadowRow: Row | undefined,
): PushOp | null {
  if (!expertsTravel(sync)) return null;
  const db = sync.db;
  const shadow = shadowData(shadowRow);
  const local = db.prepare('SELECT * FROM experts WHERE uid = ?').get(base.uid) as Row | undefined;
  if (local) {
    const e = listExperts(db).find((x) => x.id === Number(local.id));
    // It is kept here now: it leaves your other computers.
    if (!e || keptHere(db, e)) return shadow ? { ...base, deleted: true } : null;
    if (local.written == null || local.chosen == null) return null;
    const written = JSON.parse(String(local.written)) as Record<string, unknown>;
    const chosen = JSON.parse(String(local.chosen)) as Record<string, unknown>;
    const sendWritten = !shadow || Number(shadow.writtenAt ?? 0) < Number(local.written_at);
    const sendChosen = !shadow || Number(shadow.chosenAt ?? 0) < Number(local.chosen_at);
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
  if (!there || !shadow || Number(shadow.chosenAt ?? 0) >= Number(there.chosen_at)) return null;
  const data = JSON.parse(String(there.data)) as Record<string, unknown>;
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
  // The server has it no more (its project was switched off, say): it goes whole next time.
  if (!result.ok && !result.record && /both of its parts/.test(result.error ?? ''))
    sync.db.prepare("DELETE FROM team_records WHERE kind = 'expert' AND uid = ?").run(op.uid);
}
/** The fields of each part, for tests and readers. */
export const EXPERT_PART_KEYS = { written: WRITTEN_KEYS, chosen: CHOSEN_KEYS } as const;
