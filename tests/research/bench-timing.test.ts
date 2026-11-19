import { expect, test } from 'vitest';
import { benchSeeds, runScenario, saveBench, SCENARIOS } from '../helpers/research-sim.js';
import { guard } from '../helpers/research-guards.js';

// The research bench (tests/helpers/research-sim.ts): timing with machine-wide slowdowns.
test('research bench: timing with machine-wide slowdowns', async () => {
  const results = [];
  for (const seed of benchSeeds()) results.push(await runScenario(SCENARIOS.timing, seed));
  await saveBench('timing', results);
  for (const r of results) guard(expect, r);
}, 900_000);
