#!/usr/bin/env node
// Makes tests/fixtures/vault/mypi-X.Y.Z.sqlite: a memory written by a released MyPi, for the tests
// of data made by the release before (tests/memory/migrations.test.ts). Each release commits one.
//   node tests/fixtures/vault/make-fixture.mjs .local/releases/mypi-X.Y.Z-linux-x64.tar.gz
// The archive's .sha256 file must be beside it. MYPI_NODE names the Node that release runs on
// (default: the Node running this script), so nothing is downloaded.
//
// Everything in the file is made up. The release is installed in a scratch home,
// /tmp/mypi-fixture-X.Y, with an empty environment: a memory stores the folders of its projects,
// so the path must name nobody. There `mypi remember` saves three notes in a project, `api`. One
// finished research run with two attempts goes in by SQL (a real run needs a model). Then the
// release's own `mypi daemon stop` closes the file.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const archive = resolve(process.argv[2] ?? '');
const named = /^mypi-((\d+\.\d+)\.\d+)-[a-z0-9]+-[a-z0-9]+\.tar\.gz$/.exec(basename(archive));
if (!process.argv[2] || !named || !existsSync(archive)) {
  console.error('Give a release archive: node make-fixture.mjs mypi-X.Y.Z-linux-x64.tar.gz');
  process.exit(1);
}
const [, version, line] = named;
const home = `/tmp/mypi-fixture-${line}`;
if (existsSync(home)) {
  console.error(`${home} is already there. Remove it, then run this again.`);
  process.exit(1);
}
const node = resolve(process.env.MYPI_NODE ?? process.execPath);
// The whole environment: nothing of the person running this reaches the release.
const env = {
  HOME: home,
  PATH: '/usr/bin:/bin',
  MYPI_CLOUD_URL: '',
  MYPI_TEAM_KEYRING: 'off',
  MYPI_DESKTOP_ALERTS: 'off',
};
const run = (cwd, command, ...args) =>
  execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

mkdirSync(home, { mode: 0o700 });
const mypi = join(home, '.local', 'bin', 'mypi');
const repo = join(home, 'api');
const file = join(home, 'MyPi', 'Personal', 'mypi.sqlite');
const sidecars = () => ['-wal', '-shm'].filter((extra) => existsSync(file + extra));
let stopped = false;
try {
  execFileSync('sh', [join(root, 'scripts', 'install.sh'), archive], {
    env: { ...env, MYPI_NODE: node },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const said = run(home, mypi, '--version');
  if (!said.includes(version)) throw new Error(`Installed "${said.trim()}", not ${version}.`);

  run(home, 'git', 'init', '-q', repo);
  run(repo, 'git', 'remote', 'add', 'origin', 'https://github.com/example/api.git');
  for (const [scope, type, text] of [
    ['--global', 'preference', 'Prefers short answers.'],
    ['--project', 'convention', 'Run pnpm test before pushing.'],
    ['--project', 'lesson', 'The upload test is flaky on CI; retry once.'],
  ])
    run(repo, mypi, 'remember', scope, '--type', type, text);

  // A finished run, shaped as the release's own store writes one: 1000 → 500, the second attempt
  // discarded. The spec is what the release parses from a spec file with these lines.
  const spec = {
    name: 'speed',
    kind: 'optimize',
    goal: 'Lower the iteration count.',
    metric: {
      command: 'node metric.js',
      parse: { kind: 'json', path: 'score' },
      name: 'score',
      direction: 'minimize',
      repeat: 1,
      minImprovement: { value: 0, percent: false },
    },
    check: null,
    scope: {
      editable: ['params.json'],
      readOnly: ['metric.js', '.mypi/**'],
      data: [],
      path: [],
      network: true,
    },
    setup: null,
    budget: {
      experiments: 2,
      hours: 8,
      experimentTimeoutMs: 60000,
      metricTimeoutMs: 30000,
      plateau: 10,
      costUsd: null,
      agents: 1,
      maxAgents: null,
      metricSlots: 1,
    },
    ideas: '',
  };
  const task = '0f1e2d3c-4b5a-4687-9a0b-c1d2e3f4a5b6';
  const base = 'a1b2c3d4'.repeat(5);
  const best = 'b2c3d4e5'.repeat(5);
  const at = Date.now();
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=5000');
  const project = db.prepare("SELECT id FROM projects WHERE name = 'api'").get().id;
  db.prepare(
    `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, kind, state, isolation,
       branch, base_commit, best_commit, direction, baseline, best, best_runs, experiments, kept,
       tokens_in, tokens_out, stop_reason, created, started, ended)
     VALUES (?, 'speed', ?, ?, '.mypi/research/speed.md', ?, ?, 'loop', 'optimize', 'done', 'worktree',
       ?, ?, ?, 'minimize', 1000, 500, '[500]', 2, 1, 20, 10, 'finished 2 experiments', ?, ?, ?)`,
  ).run(
    task,
    project,
    repo,
    'c3d4e5f6'.repeat(8),
    JSON.stringify(spec),
    `mypi/research/speed-${task.slice(0, 6)}`,
    base,
    best,
    at,
    at + 1000,
    at + 5000,
  );
  const attempt = db.prepare(
    `INSERT INTO experiments(task, n, status, hypothesis, summary, metric, runs, delta, commit_sha,
       note, base_commit, agent, started, tokens_in, tokens_out, cost, duration_ms, lane)
     VALUES (?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, 10, 5, 0, 1500, 1)`,
  );
  const why = '900 vs 500 (1 run): −400, needed 0 (±0, 4 df)';
  [
    ['kept', 'Set iterations to 500', 500, -500, best, null, base],
    ['discarded', 'Set iterations to 900', 900, 400, null, why, best],
  ].forEach(([status, hypothesis, metric, delta, commit, note, on], i) =>
    attempt.run(
      task,
      i + 1,
      status,
      hypothesis,
      metric,
      `[${metric}]`,
      delta,
      commit,
      note,
      on,
      `${task.slice(0, 8)}-${i + 1}`,
      at + 1500 + i * 1700,
    ),
  );
  db.close();

  run(repo, mypi, 'daemon', 'stop');
  stopped = true;
  // The service closes the file a moment after it answers.
  for (let i = 0; i < 100 && sidecars().length; i++) await sleep(100);
  if (sidecars().length) throw new Error(`${file}${sidecars()[0]} is still there.`);

  // Read it without opening it for writing: a plain open of this file would leave files beside it.
  const check = new DatabaseSync(`file:${file}?immutable=1`, { readOnly: true });
  const count = (sql) => Object.values(check.prepare(sql).get())[0];
  const made = {
    schema: count('PRAGMA user_version'),
    notes: count('SELECT COUNT(*) FROM items'),
    runs: count('SELECT COUNT(*) FROM tasks'),
    attempts: count('SELECT COUNT(*) FROM experiments'),
    by: JSON.parse(check.prepare("SELECT value FROM meta WHERE key = 'schema_by'").get().value),
  };
  check.close();
  if (made.by.release !== `MyPi ${version}` || made.by.schema !== made.schema)
    throw new Error(`The file says it was written by ${JSON.stringify(made.by)}.`);
  if (made.notes !== 3 || made.runs !== 1 || made.attempts !== 2)
    throw new Error(`Expected 3 notes, 1 run and 2 attempts: ${JSON.stringify(made)}.`);
  // Nothing in it may name the person or the computer that made it. Run `strings` on it too.
  const bytes = readFileSync(file).toString('latin1');
  const told = [
    userInfo().username,
    hostname(),
    homedir(),
    root,
    dirname(node),
    '/home/',
    '/Users/',
  ]
    .filter((text) => text && bytes.includes(text))
    .map((text) => JSON.stringify(text));
  if (told.length) throw new Error(`The file holds ${told.join(', ')}.`);

  const out = join(here, `mypi-${version}.sqlite`);
  copyFileSync(file, out);
  chmodSync(out, 0o644);
  console.log(
    `${out}: schema ${made.schema}, ${made.notes} notes, ${made.runs} run, ${made.attempts} attempts.`,
  );
} finally {
  if (!stopped && existsSync(mypi))
    try {
      run(home, mypi, 'daemon', 'stop');
    } catch {
      /* it never started */
    }
  rmSync(home, { recursive: true, force: true });
}
