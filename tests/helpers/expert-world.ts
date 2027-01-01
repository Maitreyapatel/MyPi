// Ann's desk and laptop for experts on all your computers (0.39, ADR 0016), from the review that walked them at random: each
// computer has a clock of its own (`skew`), both are asleep so that only the test's syncs run, and a sync that fails while
// online is kept, for the test to see.
import { expertNotes, listExperts, readText, type Expert, type Row } from '@mypi/memory';
import { comesAlong, expertBlock, expertsAtStart, expertWhole, EXPERTS_HEADER } from '@mypi/shared';
import { TeamError } from '@mypi/team';
import { annsComputers, asleep, work, type Computer } from './two-computers.js';

const SITE = 'github.com/acme/site';
// One clock for the file; each computer's skew holds while it acts. The server keeps the real time: a real server runs in
// this process too, so the skew rests while a request is with it (`wrapApi`).
const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;

export interface Box {
  name: 'desk' | 'lap';
  c: Computer;
  folder: string;
  /** How far its clock is ahead, while it acts (`as`). */
  skew: number;
  online: boolean;
  /** Expert ops it pushed, in all. */
  expertOps: number;
  /** What failed in a sync while it was online. */
  errors: string[];
  scope: () => string;
}

/** Ann with her desk and laptop, both asleep, a repository on each, synced twice. */
export async function world() {
  const ann = await annsComputers();
  if (ann.server.fake) ann.server.fake.now = () => realNow();
  const desk = await ann.computer('desk');
  const lap = await ann.computer('lap');
  asleep(desk);
  asleep(lap);
  const at = await ann.repository(SITE, 'desk', 'site');
  const copy = ann.clone(at, SITE, 'lap', 'site');
  const box = (name: 'desk' | 'lap', c: Computer, folder: string): Box => ({
    name,
    c,
    folder,
    skew: 0,
    online: true,
    expertOps: 0,
    errors: [],
    scope: () => c.memory.project(folder).id,
  });
  const [d, l] = [box('desk', desk, at), box('lap', lap, copy)];
  await work(desk, at);
  await work(lap, copy);
  for (let i = 0; i < 2; i++) for (const b of [d, l]) await syncOf(b);
  return { ann, desk: d, lap: l };
}

/** Counts expert ops in pushes, and plays "offline". Done again when the api object changes. */
function wrapApi(b: Box) {
  const api = b.c.sync.api as unknown as {
    request: (m: string, p: string, body?: unknown) => Promise<unknown>;
    wrapped?: boolean;
  };
  if (!api || api.wrapped) return;
  const inner = api.request.bind(api);
  api.request = async (method: string, path: string, body?: unknown) => {
    if (!b.online) throw new TeamError(0, 'offline');
    if (method === 'POST' && path === 'push')
      b.expertOps += (body as { ops: { kind: string }[] }).ops.filter(
        (o) => o.kind === 'expert',
      ).length;
    const before = skew;
    skew = 0;
    try {
      return await inner(method, path, body);
    } finally {
      skew = before;
    }
  };
  api.wrapped = true;
}

/** Runs `fn` with this computer's clock. */
export async function as<T>(b: Box, fn: () => T | Promise<T>): Promise<T> {
  const before = skew;
  skew = b.skew;
  try {
    return await fn();
  } finally {
    skew = before;
  }
}

/** One sync of one computer, with all that waits due. */
export async function syncOf(b: Box): Promise<void> {
  wrapApi(b);
  b.c.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  try {
    await as(b, () => b.c.sync.sync());
  } catch (error) {
    if (b.online) b.errors.push(String((error as Error)?.stack ?? error));
  }
}
/** Syncs, one after the other. */
export async function syncs(...order: Box[]) {
  for (const b of order) await syncOf(b);
}

export const db = (b: Box) => b.c.memory.db;
let seq = 0;
/** A note of the project, from one of four sessions; its words name it (`w7x`). */
export function addNote(b: Box, session = 0, text?: string): number {
  return b.c.memory.items.add(
    {
      kind: 'project',
      type: 'convention',
      project: b.scope(),
      text: text ?? `Rule w${++seq}x for the site`,
      source: `session:claude:${b.name}-s${session}`,
    },
    'test',
  ).id;
}
/** A topic of these notes with a summary written from them now, as the topic maker leaves it. */
export function writeTopic(b: Box, ids: number[], name: string, topic?: number): number {
  const d = db(b);
  const summary = `S${++seq}q covers ${ids.length} rules.`;
  const read = readText(d, summary, ids);
  if (topic === undefined)
    topic = Number(
      d
        .prepare(
          'INSERT INTO topics(scope, name, summary, read, created, updated) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(b.scope(), name, summary, read, Date.now(), Date.now()).lastInsertRowid,
    );
  else
    d.prepare('UPDATE topics SET name = ?, summary = ?, read = ?, updated = ? WHERE id = ?').run(
      name,
      summary,
      read,
      Date.now(),
      topic,
    );
  for (const id of ids) d.prepare('UPDATE items SET topic = ? WHERE id = ?').run(topic, id);
  return topic;
}
/** A note's uid. */
export const uidOf = (b: Box, id: number) =>
  String((db(b).prepare('SELECT uid FROM items WHERE id = ?').get(id) as Row).uid);
/** A note's id on the other computer, by its uid. */
export const idThere = (b: Box, uid: string) =>
  Number((db(b).prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row).id);

/** Each expert made on this computer that has gone, by its record's uid, as this computer lists it. */
export function madeHere(b: Box) {
  const out = new Map<string, ReturnType<typeof listExperts>[number]>();
  for (const e of listExperts(db(b))) {
    if (e.received) continue;
    const row = db(b).prepare('SELECT uid FROM experts WHERE id = ?').get(e.id) as Row;
    if (row.uid) out.set(String(row.uid), e);
  }
  return out;
}
/** Each expert from the other computer, by its record's uid, as this computer lists it. */
export function receivedHere(b: Box) {
  const out = new Map<string, ReturnType<typeof listExperts>[number]>();
  const list = listExperts(db(b));
  for (const row of db(b)
    .prepare('SELECT id, uid FROM expert_records WHERE deleted = 0')
    .all() as Row[]) {
    const e = list.find((x) => x.id === -Number(row.id));
    if (e) out.set(String(row.uid), e);
  }
  return out;
}

/** The words an agent there gets of an expert: at the start, and all it knows by the tool. */
export function agentText(b: Box, e: Expert): string {
  if (!comesAlong(e)) return '';
  const start = expertBlock(EXPERTS_HEADER, expertsAtStart([e]));
  const whole = expertWhole(e, expertNotes(db(b), e));
  return `${start}\n${expertBlock(whole.header, whole.lines, whole.left, whole.footer)}`;
}
