import { expect, test } from 'vitest';
import { benchSeeds, runScenario, saveBench, SCENARIOS } from '../helpers/research-sim.js';
import { guard } from '../helpers/research-guards.js';

// The research bench (tests/helpers/research-sim.ts): a pass/fail benchmark of 12 tasks (most never change).
test('research bench: a pass/fail benchmark of 12 tasks (most never change)', async () => {
  const results = [];
  for (const seed of benchSeeds()) results.push(await runScenario(SCENARIOS.tasks, seed));
  await saveBench('tasks', results);
  for (const r of results) guard(expect, r);
}, 900_000);

test('research bench: the same benchmark with a minimum gain of 3 tasks', async () => {
  const results = [];
  for (const seed of benchSeeds()) results.push(await runScenario(SCENARIOS.tasksMargin, seed));
  await saveBench('tasksMargin', results);
  for (const r of results) guard(expect, r);
}, 900_000);
