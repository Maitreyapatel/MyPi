// A note Ann keeps from her team, or one about her, reaches Ben by no way (0.34.2): not in the team's
// records, not on a card, and not on his computer, his history included. Each case (`holds`) is one way a note
// changes place, owner or form. F1 to F14 are the names of the review that found them.
import { it } from 'vitest';
import { join } from 'node:path';
import { keptOf } from '@mypi/memory';
import { evidenceRoutes } from '../../apps/mypi/src/daemon/evidence-route.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { fakeLlm } from './fake-llm.js';
import { keptWorld, type Computer, type KeptWorld, type WorldOptions } from './kept-world.js';
import { assistantMsg, userMsg, writeSession } from './tmp.js';

export type Run = (w: KeptWorld) => Promise<void>;
export const cases =
  (test: typeof it.concurrent) =>
  (name: string, run: Run, options: WorldOptions = {}) =>
    test(
      name,
      async () => {
        const w = await keptWorld(options);
        try {
          await run(w);
        } finally {
          await w.close();
        }
      },
      60_000,
    );
export const holds = cases(it.concurrent);
export const PRIVATE: WorldOptions = { start: 'private' };
export const WAYS = [
  ['to her computers', '/memory/private', 'me'],
  ['on this computer', '/memory/here', 'here'],
] as const;

export const state = (who: Computer, id: number) => {
  const item = who.memory.items.get(id);
  return item ? keptOf(item) : 'gone';
};
export const batchOf = (who: Computer, item: number, op: string) =>
  who.memory.items.journal(200).find((j) => j.item === item && j.op === op)!.batch;
export const share = (w: KeptWorld, who: Computer) =>
  who.route('/team/share', { cwd: w.repo, team: w.team.slug });
/** The daemon's own memory routes, as agents and the command line reach them. */
export const withMemoryRoutes = {
  setup: (routes: Map<string, (b: Record<string, unknown>) => unknown>, memory: unknown) =>
    memoryRoutes({
      memory,
      routes,
      events: { emit: () => undefined, on: () => undefined },
      log: () => undefined,
      jobs: { queue: async () => undefined, extractSoon: () => undefined },
    } as unknown as DaemonContext),
};
export const withEvidence = {
  setup: (routes: Map<string, (b: Record<string, unknown>) => unknown>, memory: unknown) =>
    evidenceRoutes(
      {
        memory,
        routes,
        log: () => undefined,
        jobs: { queue: async (_name: string, work: () => Promise<unknown>) => work() },
        resolveSession: () => undefined,
      } as unknown as DaemonContext,
      { freshMs: 15_000 },
    ),
};
/** One session is learned from, and the model answers with these changes. */
export async function learn(w: KeptWorld, who: Computer, turns: [string, string], ops: object[]) {
  await writeSession(join(who.root, 'sessions'), 's1', w.repo, [
    userMsg(turns[0]),
    assistantMsg(turns[1]),
  ]);
  await who.memory.index();
  return who.memory.extract(
    's1',
    fakeLlm([() => JSON.stringify({ ops, episode: { summary: 'Worked on it.' } })]),
  );
}
/** What MyPi 0.33 and 0.34 send for a note they changed while it was kept elsewhere. */
export const olderPush = (
  w: KeptWorld,
  uid: string,
  text: string,
  more: Record<string, unknown> = {},
) =>
  w.call(w.a.token, 'POST', 'push', {
    ops: [
      {
        opId: `older-${uid.slice(-8)}`,
        kind: 'note',
        uid,
        project: w.project,
        patch: {
          text,
          type: 'fact',
          status: 'active',
          supersededBy: null,
          source: 'manual',
          learned: Date.now(),
          ...more,
        },
        before: null,
        unkeep: true,
      },
    ],
  });
