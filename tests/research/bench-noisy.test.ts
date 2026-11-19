import { expect, test } from 'vitest';
import { benchSeeds, runScenario, saveBench, SCENARIOS } from '../helpers/research-sim.js';
import { guard } from '../helpers/research-guards.js';

// The research bench (tests/helpers/research-sim.ts): a noisy single number (wins of 1-3 noise widths).
test('research bench: a noisy single number (wins of 1-3 noise widths)', async () => {
  const results = [];
  for (const seed of benchSeeds()) results.push(await runScenario(SCENARIOS.noisy, seed));
  await saveBench('noisy', results);
  for (const r of results) guard(expect, r);
}, 900_000);
