import { expect, test } from 'vitest';
import { benchSeeds, runRepeat, saveBench } from '../helpers/research-sim.js';

// The research bench (tests/helpers/research-sim.ts): a second run of a task in the same project
// starts from what the first run tried (ADR 0009). Its agent reads "What was tried here": with
// it, no recorded dead end is tried again; without it (the run outside the project), the agent
// goes by its own order. `pnpm bench:research` prints attempts to the first run's best for both.
test('research bench: a second run starts from what the first run in the project tried', async () => {
  const results = [];
  for (const seed of benchSeeds()) results.push(await runRepeat(seed));
  await saveBench('repeat', results);
  for (const r of results) {
    expect(r.withBlock.sawBlock, `seed ${r.seed}`).toBe(true);
    expect(r.without.sawBlock, `seed ${r.seed}`).toBe(false);
    expect(r.withBlock.deadEndsRetried, `seed ${r.seed}: ${r.withBlock.tried.join(', ')}`).toBe(0);
    expect(r.withBlock.toBest, `seed ${r.seed}: ${r.withBlock.tried.join(', ')}`).not.toBeNull();
  }
}, 900_000);
