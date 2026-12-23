import { expect, it } from 'vitest';
import { makeWalk, run, shortest, written } from '../helpers/kept-walk.js';

// Hundreds of steps of everything a person, a model, an outage and a team can do to a note, by a fixed
// seed. No text that Ann only ever kept is anywhere at Ben's, at any moment. One she kept later is gone
// there once all computers synced, and nothing of hers is lost.
//
// More of them: KEPT_WALKS=200 KEPT_FROM=1000 pnpm vitest run tests/team/kept-walk.test.ts
const walks = Number(process.env.KEPT_WALKS ?? 6);
const from = Number(process.env.KEPT_FROM ?? 1);
const length = Number(process.env.KEPT_STEPS ?? 220);
/** How long to look for the shortest part of a walk that still fails. */
const patience = Number(process.env.KEPT_PATIENCE ?? 90_000);

it.concurrent.each(Array.from({ length: walks }, (_, i) => from + i))(
  'whatever happens to a note, what she keeps stays hers, and nothing is lost (seed %i)',
  async (seed) => {
    const walk = makeWalk(seed, length);
    const found = await run(walk);
    if (!found.length) return;
    const least = await shortest(walk, patience);
    const [problems, steps] = least.found.length ? [least.found, least.walk] : [found, walk];
    expect.fail(`${problems.join('\n')}\nThe shortest walk to it:\n${written(steps)}`);
  },
  400_000,
);
