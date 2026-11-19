import { expect, test } from 'vitest';
import { benchSeeds, runScenario, saveBench, SCENARIOS } from '../helpers/research-sim.js';
import { guard } from '../helpers/research-guards.js';

// The research bench (tests/helpers/research-sim.ts): a clean metric (small noise, three planted wins).
test('research bench: a clean metric (small noise, three planted wins)', async () => {
  const results = [];
  for (const seed of benchSeeds()) results.push(await runScenario(SCENARIOS.clean, seed));
  await saveBench('clean', results);
  for (const r of results) guard(expect, r);
}, 900_000);
