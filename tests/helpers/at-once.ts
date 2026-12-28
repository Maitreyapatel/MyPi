// Ann's two computers and Ben's, where nothing syncs but by a step of the test: for what happens when both of hers
// change notes at once, or one of them is away meanwhile.
import { consolidateDeterministic, consolidateWithModel, type Pairs } from '@mypi/memory';
import type { MemoryItem, TeamRecord } from '@mypi/shared';
import { teamView } from '@mypi/team';
import { fakeLlm } from './fake-llm.js';
import { keptWorld, tables, type Computer, type KeptWorld } from './kept-world.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';

export type { Computer };
const EVERY = ['active', 'pinned', 'retired', 'superseded'] as const;
const withRoutes = {
  setup: (routes: Map<string, (b: Record<string, unknown>) => unknown>, memory: unknown) =>
    memoryRoutes({
      memory,
      routes,
      events: { emit: () => undefined, on: () => undefined },
      log: () => undefined,
      jobs: { queue: async () => undefined, extractSoon: () => undefined },
    } as unknown as DaemonContext),
};
/** No timer, and no word from the server in between. */
const still = (who: Computer) => {
  const inner = who.sync as unknown as { timer: NodeJS.Timeout; abort: AbortController };
  clearInterval(inner.timer);
  inner.abort.abort();
  return who;
};
export async function atOnce(start: 'team' | 'private' = 'team') {
  const w = await keptWorld({ start });
  w.fake.holdEvents = true;
  w.fake.epoch = 'one';
  const desk = still(await w.computer('desk', w.a.token, withRoutes));
  const lap = still(await w.computer('lap', w.a.token, withRoutes));
  const ben = still(await w.computer('ben', w.b.token));
  if (start === 'private') {
    await w.join(desk);
    for (const who of [desk, lap]) await who.sync.sync();
  }
  return { w, desk, lap, ben, ...tools(w) };
}
function tools(w: KeptWorld) {
  const due = (who: Computer) => who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  return {
    due,
    /** What waits goes now, and nobody looks first: as when both send in the same moment. */
    blind: (who: Computer) => (due(who), who.sync.push({ pulled: true })),
    /** An ordinary sync: pull, then push. */
    sync: (who: Computer) => (due(who), who.sync.sync()),
    /** Everything this computer has goes, also what waits for a new note to go first. */
    async out(who: Computer) {
      for (let i = 0; i < 5; i++) {
        due(who);
        await who.sync.sync();
        if (!who.sync.pending().count) return;
      }
      throw new Error('it never sends all it has');
    },
    /** Everybody syncs until nothing more comes of it. Returns how many rounds brought something new. */
    async settle(...all: Computer[]) {
      const has = () =>
        w.server
          .records()
          .map((r) => `${r.seq}`)
          .join();
      let rounds = 0;
      for (; rounds < 15; rounds++) {
        const before = has();
        for (const who of all) {
          due(who);
          await who.sync.sync();
        }
        const waits = all.some((who) => who.sync.pending().count > 0);
        if (rounds > 1 && !waits && has() === before) break;
      }
      return rounds;
    },
    records: (uid: string) =>
      w.server.records().filter((r) => r.uid === uid || r.uid === `${uid}.me`),
    /** The record of a note where its project is, not in `me:`. */
    rec: (uid: string) =>
      w.server.records().find((r) => r.kind === 'note' && r.uid === uid) as TeamRecord,
    team: () => JSON.stringify(w.teamRecords()),
    benHas: (who: Computer, text: string) =>
      tables(who)
        .filter((t) => t.text.includes(text))
        .map((t) => t.name),
  };
}
export const all = (who: Computer, kind: 'project' | 'profile' | null = null) =>
  who.memory.items
    .list({ status: [...EVERY], limit: 10_000, ...(kind ? { kind } : {}) })
    .sort((a, b) => a.id - b.id);
export const by = (who: Computer, uid: string) => all(who).find((n) => n.uid === uid)!;
/** The words of the notes that recall would use, in order. */
export const active = (who: Computer) =>
  all(who)
    .filter((n) => ['active', 'pinned'].includes(n.status))
    .map((n) => n.text)
    .sort();
/** As learning from a session changes a note, in place. */
export const learn = (who: Computer, uid: string, text: string) =>
  who.memory.items.update(by(who, uid).id, { text }, 'update', 'extract');
/** As its person corrects a note: a new one replaces it. */
export const correct = async (who: Computer, uid: string, text: string) =>
  (await who.route<MemoryItem>('/memory/edit', { id: by(who, uid).id, text })) as MemoryItem;
/** MyPi's tidy-up of notes, with this answer of the model. */
export const tidy = (who: Computer, ...actions: Record<string, unknown>[]) =>
  consolidateWithModel(
    who.memory.db,
    who.memory.items,
    fakeLlm([
      (_system: string, user: string) => {
        const ids = [...user.matchAll(/^(\d+) · /gm)].map((m) => Number(m[1]));
        return JSON.stringify({
          actions: actions.filter((a) =>
            [a.id, ...((a.ids as number[]) ?? [])]
              .filter(Boolean)
              .every((id) => ids.includes(id as number)),
          ),
        });
      },
    ]),
  );
export const merge = (who: Computer, uids: string[], text: string) =>
  tidy(who, { action: 'merge', ids: uids.map((uid) => by(who, uid).id), text });
export const rewrite = (who: Computer, uid: string, text: string) =>
  tidy(who, { action: 'rewrite', id: by(who, uid).id, text });
export const questions = async (who: Computer) =>
  (await teamView(who.sync, who.memory)).needs!.conflicts;
/** The questions in short. */
export const asks = async (who: Computer) =>
  (await questions(who)).map((q) => `${q.field}: "${q.current}" or "${q.other}"`);
/**
 * The daily tidy-up, where these notes are near-duplicates for the search model. Returns how many it dropped.
 * `synced` is what comes after a sync, `here` what the background service does by itself.
 */
export function daily(who: Computer, uids: readonly string[], pairs: Pairs = 'synced') {
  const alike = new Map(uids.map((uid) => [by(who, uid)?.id ?? 0, new Float32Array([1, 0])]));
  const vectors = { get: () => alike } as never;
  const { db, items } = who.memory;
  return consolidateDeterministic(db, items, vectors, 'model', Date.now(), pairs).merged;
}
