// The research bench: run the simulated scenarios over many seeds and print one table.
//   pnpm bench:research [--seeds 20] [--label NAME]
// Results go to .local/bench/<label>/ (one JSON per scenario plus summary.json). The same tests
// run with 2 seeds inside `pnpm test` as guards; see tests/helpers/research-sim.ts.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const seeds = Number(opt('seeds', '20'));
const label = opt('label', new Date().toISOString().slice(0, 10));
const out = join('.local', 'bench', label);
mkdirSync(out, { recursive: true });
const run = spawnSync(
  'pnpm',
  ['exec', 'vitest', 'run', 'tests/research/bench-', 'tests/research/policy.test.ts'],
  {
    stdio: 'inherit',
    env: { ...process.env, MYPI_BENCH_SEEDS: String(seeds), MYPI_BENCH_OUT: out },
  },
);
const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
const pct = (x) => `${(100 * x).toFixed(0)}%`;
const f2 = (x) => x.toFixed(2);
const summary = {};
const rows = [];
for (const file of readdirSync(out).filter((f) => f.endsWith('.json') && f !== 'summary.json')) {
  const name = file.slice(0, -5);
  const data = JSON.parse(readFileSync(join(out, file), 'utf8'));
  if (name === 'policy') {
    summary.policy = data;
    continue;
  }
  const s = {
    runs: data.length,
    winsKept: mean(data.map((r) => r.wins / r.winsPlanted)),
    falseKeeps: mean(data.map((r) => r.nullsKept + r.harmKept)),
    harmKept: data.filter((r) => r.harmKept > 0).length,
    trueGain: mean(data.map((r) => r.trueGain)),
    overstated: mean(data.map((r) => r.reportedGain - r.trueGain)),
    falseConfirmed: data.filter((r) => r.verdict === 'confirmed' && r.trueGain <= 0).length,
    confirmedReal: data.filter((r) => r.verdict === 'confirmed' && r.trueGain > 0).length,
    metricRuns: mean(data.map((r) => r.metricRuns)),
    seconds: mean(data.map((r) => r.wallMs / 1000)),
  };
  summary[name] = s;
  rows.push([
    name,
    `${pct(s.winsKept)}`,
    f2(s.falseKeeps),
    String(s.harmKept),
    f2(s.trueGain),
    f2(s.overstated),
    `${s.confirmedReal}/${s.runs}`,
    String(s.falseConfirmed),
    s.metricRuns.toFixed(0),
  ]);
}
const head = [
  'scenario',
  'wins kept',
  'false keeps/run',
  'harm kept',
  'true gain',
  'overstated by',
  'confirmed (real)',
  'confirmed (not real)',
  'metric runs',
];
const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const line = (cells) => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`;
console.log(`\nResearch bench, ${seeds} seeds per scenario (${label}):\n`);
console.log(line(head));
console.log(`| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`);
for (const r of rows) console.log(line(r));
if (summary.policy) {
  console.log('\nFirst decision (layer 0): share kept, runs per change\n');
  for (const c of summary.policy)
    console.log(
      `  ${c.model.padEnd(6)} ${c.calibration} baseline runs, ${c.effect ? `${c.effect} sd win` : 'no effect'}: ${pct(c.kept)} kept, ${c.runsPerChange.toFixed(2)} runs`,
    );
}
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
process.exit(run.status ?? 1);
