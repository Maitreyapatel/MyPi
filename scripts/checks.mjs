// What `pnpm check` is made of, here and in MyPi Cloud: steps that run beside each other, the time each one
// took, the slowest test files, and a note that this exact code passed, so that nobody checks it twice.
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, homedir, loadavg, tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const DAY = 24 * 3_600_000;
/** A test file that takes longer than this holds up all the others: split it. */
export const LONGEST_FILE = 45;

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
/** The committed code here: its commit, its tree (the content alone), and whether the folder holds just that. */
export function codeIn(cwd) {
  return {
    commit: git(cwd, 'rev-parse', 'HEAD'),
    tree: git(cwd, 'rev-parse', 'HEAD^{tree}'),
    clean: !git(cwd, 'status', '--porcelain'),
  };
}
/** The files that differ between a commit and what is in the folder now, new ones too. */
export function changedSince(cwd, commit) {
  const lines = (...args) => git(cwd, ...args).split('\n');
  return [
    ...new Set([
      ...lines('diff', '--name-only', commit),
      ...lines('ls-files', '--others', '--exclude-standard'),
    ]),
  ].filter(Boolean);
}
/** Only words: guides and notes, no code and no settings. Copies in vendor/ are read by the tests that use them. */
export const isWords = (path) =>
  /^docs\/|(^|\/)[^/]+\.md$/.test(path) && !/^(evals|tests|vendor)\//.test(path);

// Notes of what passed. They stay on this computer, one file for each state of the code.
const notesOf = (name) =>
  join(
    process.env.MYPI_CHECK_NOTES ??
      join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'mypi-checks'),
    name.replace(/[^\w.-]/g, '-'),
  );
const machine = () => ({ node: process.version, platform: `${process.platform}-${process.arch}` });
function read(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
/** Whether a note still counts: made here with this Node, the same companions, and less than a day ago. */
function counts(note, companions, now) {
  const { node, platform } = machine();
  return (
    !!note &&
    note.node === node &&
    note.platform === platform &&
    JSON.stringify(note.with ?? {}) === JSON.stringify(companions) &&
    [note.at, note.full ?? note.at].every((at) => at <= now && now - at < DAY)
  );
}
/** The note that this exact code passed the full check, if there is one that counts. */
export function passed(name, tree, companions = {}, now = Date.now()) {
  const note = read(join(notesOf(name), `${tree}.json`));
  return note?.tree === tree && counts(note, companions, now) ? note : null;
}
/** The newest full pass whose code differs from this folder's in words alone. */
export function passedButForWords(cwd, name, companions = {}, now = Date.now()) {
  const dir = notesOf(name);
  if (!existsSync(dir)) return null;
  return (
    readdirSync(dir)
      .map((file) => read(join(dir, file)))
      .filter((note) => counts(note, companions, now) && !note.full)
      .sort((a, b) => b.at - a.at)
      .find((note) => {
        try {
          const files = changedSince(cwd, note.commit);
          return files.length > 0 && files.every(isWords);
        } catch {
          return false; // a commit that is not in this clone
        }
      }) ?? null
  );
}
export function writePass(name, note) {
  const dir = notesOf(name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${note.tree}.json`);
  writeFileSync(`${file}.new`, `${JSON.stringify({ ...note, ...machine() }, null, 1)}\n`);
  renameSync(`${file}.new`, file);
  for (const old of readdirSync(dir))
    if (Date.now() - statSync(join(dir, old)).mtimeMs > 30 * DAY) rmSync(join(dir, old));
}

const seconds = (from) => (Date.now() - from) / 1000;
const time = (s) =>
  s < 100 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
/**
 * Run the steps: `{ name, run: [program, ...args], after: [names], live, env }`. A step starts when those it
 * comes after have passed. What a step prints is shown when it fails; `live` ones print as they go.
 * Returns the time of each step, and those that failed.
 */
export async function runSteps(cwd, steps, say = console.log) {
  const took = {};
  const failed = [];
  const skipped = [];
  const reasons = {};
  const running = new Map();
  const waiting = [...steps];
  const start = (step) => {
    const began = Date.now();
    const [program, ...args] = step.run;
    running.set(
      step.name,
      new Promise((resolve) => {
        const child = spawn(program, args, {
          cwd,
          stdio: ['ignore', step.live ? 'inherit' : 'pipe', step.live ? 'inherit' : 'pipe'],
          env: { ...process.env, ...step.env },
        });
        let said = '';
        for (const stream of [child.stdout, child.stderr])
          stream?.on('data', (part) => (said += part));
        const end = (ok, why = '') => {
          took[step.name] = seconds(began);
          if (!ok) {
            failed.push(step.name);
            reasons[step.name] = `${said}${why}`.trimEnd();
          }
          say(`${ok ? '✓' : '✗'} ${step.name}  ${time(took[step.name])}`);
          if (!ok) say(reasons[step.name]);
          running.delete(step.name);
          resolve();
        };
        child.on('error', (error) => end(false, error.message));
        child.on('close', (code, signal) => end(code === 0, signal ? `Ended by ${signal}.` : ''));
      }),
    );
  };
  while (waiting.length || running.size) {
    for (const step of [...waiting]) {
      const needs = step.after ?? [];
      if (needs.some((name) => failed.includes(name) || skipped.includes(name))) {
        skipped.push(step.name);
        waiting.splice(waiting.indexOf(step), 1);
      } else if (needs.every((name) => name in took)) {
        waiting.splice(waiting.indexOf(step), 1);
        start(step);
      }
    }
    if (running.size) await Promise.race(running.values());
    else if (waiting.length) throw new Error(`Nothing can start: ${waiting.map((s) => s.name)}`);
  }
  return { took, failed, skipped, reasons };
}
/** Folders of this process that go when it ends, whatever ends it. */
const scratched = new Set();
let watching = false;
function clearAtTheEnd() {
  if (watching) return;
  watching = true;
  process.once('exit', () => [...scratched].forEach(clearScratch));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(1));
}
/**
 * Programs that tests started and did not stop: a run that is stopped leaves them. They are known by the folder,
 * which is in their settings or on their command line and has a name of its own. (Linux; elsewhere they stay.)
 */
export function stopWhatUses(dir) {
  const stopped = [];
  let ids = [];
  try {
    ids = readdirSync('/proc').filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid);
  } catch {
    // no /proc here
  }
  for (const id of ids)
    try {
      if (
        ['environ', 'cmdline'].every((file) => !readFileSync(`/proc/${id}/${file}`).includes(dir))
      )
        continue;
      process.kill(Number(id), 'SIGKILL');
      stopped.push(Number(id));
    } catch {
      // it ended meanwhile, or is someone else's
    }
  return stopped;
}
export function clearScratch(dir) {
  stopWhatUses(dir);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    scratched.delete(dir);
  } catch {
    // a program that a test left running still writes there
  }
}
/**
 * A folder for all temporary files of a check, gone when it ends: tests that are stopped leave theirs behind, and
 * those were gigabytes after a week. `memory`: where the system has a file system in memory with enough room.
 */
export function scratch({ memory = false } = {}) {
  const inMemory = '/dev/shm';
  let base = tmpdir();
  try {
    const { bavail, bsize } = statfsSync(inMemory);
    if (memory && process.platform === 'linux' && bavail * bsize > 8e9) base = inMemory;
  } catch {
    // none here
  }
  clearAtTheEnd();
  // A short name: the path of a socket has little room.
  const dir = mkdtempSync(join(base, 'mypi-'));
  scratched.add(dir);
  return dir;
}
/** What a branch changed since it left `main`, new files too, without what it deleted. */
export function changedHere(cwd) {
  let from = 'HEAD';
  let fewest = Infinity;
  // GitHub's and the one here may differ: the branch left the nearer one.
  for (const main of ['main', 'origin/main'])
    try {
      const base = git(cwd, 'merge-base', 'HEAD', main);
      const since = Number(git(cwd, 'rev-list', '--count', `${base}..HEAD`));
      if (since < fewest) [from, fewest] = [base, since];
    } catch {
      // no such branch here
    }
  return changedSince(cwd, from).filter((file) => existsSync(join(cwd, file)));
}
/**
 * The tests for a change while working on it: those of each package that changed (`tests/NAME/` for
 * `packages/NAME/`, `areas.apps` for an app), and every test file that changed itself.
 */
export function testsFor(files, areas = {}) {
  const found = files.map((file) => {
    const [top, name] = file.split('/');
    if (/^tests\/.+\.test\.ts$/.test(file)) return file;
    if (top === 'packages') return areas[name] ?? `tests/${name}/`;
    return top === 'apps' ? (areas[name] ?? areas.apps) : undefined;
  });
  const all = [...new Set(found.filter(Boolean))].sort();
  return all.filter((one) => !all.some((other) => other !== one && one.startsWith(other)));
}
/** Where vitest writes its report, for the slowest files: `args` for its command line, and `read` afterwards. */
export function testReport() {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-check-'));
  const file = join(dir, 'tests.json');
  return {
    args: ['--reporter=default', '--reporter=json', `--outputFile.json=${file}`],
    read(cwd) {
      const report = read(file);
      rmSync(dir, { recursive: true, force: true });
      if (!report) return null;
      // A folder may have two names (a Mac's temporary one has): the report has the real one.
      const nameOf = (one) => relative(realpathSync(cwd), one.name);
      const files = report.testResults
        .map((one) => ({
          file: nameOf(one),
          seconds: (one.endTime - one.startTime) / 1000,
        }))
        .sort((a, b) => b.seconds - a.seconds);
      return {
        files,
        passed: report.numPassedTests,
        skipped: report.numPendingTests + (report.numTodoTests ?? 0),
        left: report.testResults.flatMap((one) =>
          one.assertionResults
            .filter((test) => ['pending', 'skipped', 'todo'].includes(test.status))
            .map((test) => `${nameOf(one)} > ${test.fullName}`),
        ),
        failed: report.testResults.flatMap((one) =>
          one.assertionResults
            .filter((test) => test.status === 'failed')
            .map((test) => ({
              file: nameOf(one),
              name: test.fullName,
              why: String(test.failureMessages?.[0] ?? '').split('\n')[0],
            })),
        ),
      };
    },
  };
}
/** The time of each step and the ten slowest test files. */
export function summary(took, tests, total, say = console.log) {
  say(`\nChecked in ${time(total)}:`);
  for (const [name, s] of Object.entries(took).sort((a, b) => b[1] - a[1]))
    say(`  ${time(s).padStart(12)}  ${name}`);
  if (!tests) return;
  say(`${tests.passed} tests passed, ${tests.skipped} skipped. The slowest files:`);
  // On a busy computer every file takes long.
  const busy = loadavg()[0] > availableParallelism();
  const hint = (s) => (s > LONGEST_FILE && !busy ? '  (too long: split it)' : '');
  for (const { file, seconds: s } of tests.files.slice(0, 10))
    say(`  ${time(s).padStart(12)}  ${file}${hint(s)}`);
  // Few enough to ask why: a test that is always skipped looks like one that passes.
  if (tests.left?.length && tests.left.length < 6) say(`Skipped:\n  ${tests.left.join('\n  ')}`);
  if (tests.failed.length) say(`These failed:\n${failures(tests)}`);
}
/** At the end of a check: what failed and the end of what it said, since that stood far above. */
export function whatFailed({ failed, skipped, reasons }, say = console.error) {
  for (const name of failed) {
    const lines = (reasons[name] ?? '').split('\n').filter((line) => line.trim());
    if (lines.length) say(`\n${name}:\n${lines.slice(-20).join('\n')}`);
  }
  say(`\nFailed: ${failed.join(', ')}${skipped.length ? `. Not run: ${skipped.join(', ')}` : ''}.`);
}
const failures = (tests) =>
  tests.failed.map(({ file, name, why }) => `  ${file} > ${name}\n    ${why}`).join('\n');
/**
 * The same tests `count` times over, as the full check runs them: is one of them unreliable? `run(report)` is
 * the command, and `env` its surroundings. The build has to be there already.
 */
export async function runRounds(cwd, count, { env, run, memory = false, say = console.log }) {
  let bad = 0;
  for (let round = 1; round <= count; round++) {
    const began = Date.now();
    const report = testReport();
    const TMPDIR = scratch({ memory });
    const step = { name: 'tests', env: { ...env, TMPDIR }, run: run(report.args) };
    const result = await runSteps(cwd, [step], () => {});
    const tests = report.read(cwd);
    clearScratch(TMPDIR);
    const ok = !result.failed.length;
    if (!ok) bad++;
    say(
      `Round ${round}: ${ok ? 'fine' : 'FAILED'}, ${time(seconds(began))}, ${tests?.passed ?? 0} passed, ${tests?.skipped ?? 0} skipped`,
    );
    if (tests?.failed.length) say(failures(tests));
  }
  say(`${count - bad} of ${count} rounds without a failure.`);
  return bad === 0;
}
