/**
 * The helper scripts the goal finder writes next to a spec (`.mypi/research/NAME/`). Each runs as
 * `node <script> -- <command>`: the command runs through `sh -c`, what it prints goes to stderr
 * (its last 50 lines), and the one number goes to stdout. A failing command's exit code passes
 * through. A script that finds no number prints none, so MyPi says so.
 *
 * They are plain JavaScript in strings, copied into the person's repository: no backticks and no
 * template placeholders inside them.
 */
const PRELUDE = String.raw`// Written by MyPi's goal finder (mypi try). Run it as: node <this file> -- <command>
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const at = process.argv.indexOf('--');
const words = at < 0 ? [] : process.argv.slice(at + 1);
const quote = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : "'" + w.replace(/'/g, "'\\''") + "'");
// One word is the whole command (quoted in the spec); several are put back together.
const command = words.length === 1 ? words[0] : words.map(quote).join(' ');
if (!command) {
  console.error('Usage: node ' + process.argv[1] + ' -- <command>');
  process.exit(2);
}
/** Run the command through sh and keep what it printed. */
function run(extra) {
  return new Promise((done) => {
    const started = process.hrtime.bigint();
    const child = spawn('sh', ['-c', command + (extra || '')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => err.push(Buffer.from(String(error) + '\n')));
    child.on('close', (code) =>
      done({
        code: code === null ? 1 : code,
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
        seconds: Number(process.hrtime.bigint() - started) / 1e9,
      }),
    );
  });
}
/** What the command printed, cut to its last 50 lines, goes to stderr. */
function echo(text) {
  const lines = text.trimEnd().split('\n').slice(-50).map((line) => line.slice(0, 400));
  if (lines.join('').trim()) process.stderr.write(lines.join('\n') + '\n');
}
`;

/** Times the command: prints its seconds (3 decimals) on the last line. */
export const TIME_SCRIPT = String.raw`${PRELUDE}
const result = await run();
echo(result.stdout + result.stderr);
if (result.code !== 0) process.exit(result.code);
console.log(result.seconds.toFixed(3));
`;

/** Counts a linter's problems from its JSON: ESLint's files (errors and warnings) or Ruff's list. */
export const COUNT_SCRIPT = String.raw`${PRELUDE}
const result = await run();
echo(result.stderr);
// Both exit 1 when they find problems, and 2 when they could not run.
if (result.code > 1) {
  echo(result.stdout);
  process.exit(result.code);
}
let found = null;
try {
  found = JSON.parse(result.stdout);
} catch {
  found = null;
}
if (!Array.isArray(found)) {
  echo(result.stdout);
  console.error('The linter printed no JSON list of problems.');
  process.exit(0);
}
const count = found.reduce(
  (n, entry) =>
    n +
    (entry && typeof entry.errorCount === 'number'
      ? entry.errorCount + (entry.warningCount || 0)
      : 1),
  0,
);
console.log(count);
`;

/**
 * Reads the share of lines covered: the "all files" row of a coverage table (istanbul's text
 * reporter, or node --test's), in its lines column, else istanbul's "Lines : 85.5%" summary.
 */
export const COVERAGE_SCRIPT = String.raw`${PRELUDE}
const result = await run();
const text = result.stdout + '\n' + result.stderr;
echo(text);
if (result.code !== 0) process.exit(result.code);
let value = null;
let column = -1;
for (const line of text.split('\n')) {
  const cells = line.split('|').map((cell) => cell.trim());
  if (cells.length < 3) continue;
  const header = cells.findIndex((cell) => /^(% ?lines?|lines? ?%)$/i.test(cell));
  if (header >= 0) column = header;
  else if (/all files$/i.test(cells[0]) && column >= 0) {
    const n = Number(cells[column]);
    if (cells[column] && Number.isFinite(n)) value = n;
  }
}
if (value === null)
  for (const line of text.split('\n')) {
    const match = /^\s*Lines\s*:\s*([\d.]+)%/.exec(line);
    if (match) value = Number(match[1]);
  }
if (value === null) console.error('No coverage summary with a lines % was found.');
else console.log(value);
`;

/** Runs pytest-benchmark and prints the first benchmark's mean time, in milliseconds. */
export const PYTEST_BENCH_SCRIPT = String.raw`${PRELUDE}
const dir = mkdtempSync(join(tmpdir(), 'mypi-bench-'));
const file = join(dir, 'bench.json');
const result = await run(" --benchmark-json='" + file + "'");
echo(result.stdout + result.stderr);
let mean = null;
try {
  mean = JSON.parse(readFileSync(file, 'utf8')).benchmarks[0].stats.mean;
} catch {
  mean = null;
}
rmSync(dir, { recursive: true, force: true });
if (result.code !== 0) process.exit(result.code);
if (typeof mean !== 'number') console.error('pytest-benchmark wrote no result.');
else console.log(Number((mean * 1000).toPrecision(6)));
`;

/**
 * Runs cargo bench and prints the first benchmark's time in nanoseconds: Criterion's middle
 * estimate ("time: [26.0 µs 26.2 µs 26.5 µs]"), else libtest's "1,234 ns/iter".
 */
export const CARGO_BENCH_SCRIPT = String.raw`${PRELUDE}
const result = await run();
const text = result.stdout + '\n' + result.stderr;
echo(text);
if (result.code !== 0) process.exit(result.code);
const NS = { ps: 1e-3, ns: 1, us: 1e3, 'µs': 1e3, 'μs': 1e3, ms: 1e6, s: 1e9 };
let value = null;
const criterion = /time:\s+\[\s*[\d.]+\s*\S+\s+([\d.]+)\s*(\S+)\s+[\d.]+\s*\S+\s*\]/.exec(text);
if (criterion && NS[criterion[2]] !== undefined) value = Number(criterion[1]) * NS[criterion[2]];
const libtest = /bench:\s+([\d,.]+) ns\/iter/.exec(text);
if (value === null && libtest) value = Number(libtest[1].replace(/,/g, ''));
if (value === null) console.error('No benchmark time was found.');
else console.log(Number(value.toPrecision(6)));
`;
