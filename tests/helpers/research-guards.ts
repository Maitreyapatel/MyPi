import type { ExpectStatic } from 'vitest';
import type { SimResult } from './research-sim.js';

/**
 * What every bench run must hold, whatever the seed. Loose on purpose (2 seeds in `pnpm test`):
 * the rates themselves are in docs/dev/research-bench.md.
 */
export function guard(expect: ExpectStatic, r: SimResult) {
  const why = `${r.scenario} seed ${r.seed}:\n${r.notes.join('\n')}`;
  // A harmful change is never kept, and a gain is never confirmed when there is none.
  expect(r.harmKept, why).toBe(0);
  if (r.verdict === 'confirmed') expect(r.trueGain, why).toBeGreaterThan(0);
  // A fix for a task nothing else solves is named in its experiment's note when measured.
  const fix = r.notes.find((n) => / fix-unsolved: (kept|discarded)/.test(n));
  if (fix && r.scenario.startsWith('tasks'))
    expect(fix, why).toContain('no earlier version reached it');
  // A clean metric keeps every planted win and confirms the result.
  if (r.scenario === 'clean') {
    expect(r.wins, why).toBe(r.winsPlanted);
    expect(r.verdict, why).toBe('confirmed');
  }
}
