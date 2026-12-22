// What MyPi's hook before an edit costs (0.34): the time an agent waits for it, measured the way
// Claude Code runs it (`sh -c` the command `mypi connect` installs, the event on stdin), against a
// background service of a memory made for this run, with a team rule for tests/.
//   pnpm build && node scripts/bench-hook.mjs [--runs 50]
// It prints the median and the 95th percentile in ms, for an edit that gets a rule (a new session
// each time) and one that gets none, next to Node starting and doing nothing. Nothing is kept.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const main = join(root, 'apps', 'mypi', 'dist', 'main.js');
const args = process.argv.slice(2);
const runs = Number(args[args.indexOf('--runs') + 1]) || 50;
if (!existsSync(main)) {
  console.error('Build MyPi first: pnpm build');
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), 'mypi-bench-hook-'));
const env = {
  PATH: process.env.PATH ?? '',
  HOME: join(dir, 'home'),
  MYPI_CONFIG_DIR: join(dir, 'config'),
  MYPI_DATA_DIR: join(dir, 'data'),
  XDG_RUNTIME_DIR: join(dir, 'run'),
  PI_OFFLINE: '1',
  MYPI_CLOUD_URL: '',
  MYPI_TEAM_KEYRING: 'off',
  MYPI_DESKTOP_ALERTS: 'off',
  MYPI_SYNC_TEMP: '1',
};
const repo = join(dir, 'api');
const git = (...words) =>
  execFileSync('git', ['-C', repo, ...words], {
    env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    stdio: 'ignore',
  });
const mypi = (...words) =>
  spawnSync(process.execPath, [main, ...words], { env, cwd: repo, encoding: 'utf8' });

/** Wall time of one run of a shell command with `input` on stdin, in ms. */
const timed = (command, input) =>
  new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    const child = spawn('sh', ['-c', command], { env, cwd: repo });
    let out = '';
    child.stdout.on('data', (part) => (out += String(part)));
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ ms: Number(process.hrtime.bigint() - started) / 1e6, code, out }),
    );
    child.stdin.end(input);
  });
const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
};
const line = (label, values) =>
  console.log(
    `${label.padEnd(34)} median ${quantile(values, 0.5).toFixed(1).padStart(6)} ms   p95 ${quantile(values, 0.95).toFixed(1).padStart(6)} ms   (${values.length} runs)`,
  );

try {
  mkdirSync(join(repo, 'tests'), { recursive: true });
  writeFileSync(join(repo, 'tests', 'a.test.ts'), 'x\n');
  git('init', '-q');
  git('remote', 'add', 'origin', 'git@github.com:acme/api.git');
  if (mypi('setup').status !== 0) throw new Error('mypi setup failed');
  mypi('daemon', 'stop');
  // The team Acme shares this repository, with a rule for tests/ (as sync would leave it).
  const { Memory } = await import(join(root, 'packages', 'memory', 'dist', 'index.js'));
  const { contextDirs, mypiPaths, pickContext } = await import(
    join(root, 'packages', 'shared', 'dist', 'index.js')
  );
  const paths = mypiPaths(env);
  const context = pickContext(paths);
  const memory = Memory.open({
    vault: context.vault,
    sessions: contextDirs(paths, context.id, env).sessions,
  });
  const project = memory.project(repo).id;
  memory.db
    .prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES ('p_api', ?, 'api', 'github.com/acme/api', 'member', 1, 0, 't_acme')`,
    )
    .run(project);
  memory.db.prepare("INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann')").run();
  memory.items.applyRemote(
    'n_bench_rule',
    {
      project,
      text: 'Reset the database for each test file.',
      type: 'convention',
      status: 'active',
      supersededBy: null,
      held: false,
      author: 'u_ann',
      created: Date.now(),
      paths: ['tests/'],
    },
    'bench',
  );
  memory.close();
  if (mypi('status').status !== 0) throw new Error('the background service did not start');
  // The launcher install.sh writes, and the release's own bin/mypi: two small shell scripts.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'node-mypi'), `#!/bin/sh\nexec "${process.execPath}" "${main}" "$@"\n`);
  writeFileSync(join(bin, 'mypi'), `#!/bin/sh\nexec "${join(bin, 'node-mypi')}" "$@"\n`);
  for (const name of ['node-mypi', 'mypi']) chmodSync(join(bin, name), 0o755);
  const command = `${join(bin, 'mypi')} hook claude-code`;
  const event = (session, file) =>
    JSON.stringify({
      session_id: session,
      transcript_path: join(dir, `${session}.jsonl`),
      cwd: repo,
      permission_mode: 'default',
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: join(repo, file), old_string: 'x', new_string: 'y' },
      tool_use_id: 'toolu_bench',
    });
  // Warm up the disk cache and the daemon's first look at the folder.
  for (let i = 0; i < 3; i++) await timed(command, event(`warm-${i}`, 'tests/a.test.ts'));
  const given = [];
  for (let i = 0; i < runs; i++) {
    const run = await timed(command, event(`bench-${i}`, 'tests/a.test.ts'));
    if (run.code !== 0 || !run.out.includes('Team rules for tests/a.test.ts'))
      throw new Error(`run ${i} did not add the rule (exit ${run.code})`);
    given.push(run.ms);
  }
  const none = [];
  for (let i = 0; i < runs; i++) {
    const run = await timed(command, event('bench-none', 'src/a.ts'));
    if (run.code !== 0 || run.out) throw new Error(`run ${i} added something to src/a.ts`);
    none.push(run.ms);
  }
  const bare = [];
  for (let i = 0; i < runs; i++) bare.push((await timed(`"${process.execPath}" -e 0`, '')).ms);
  console.log(`MyPi's hook before an edit, ${runs} runs each (aim: under 150 ms)`);
  line('edit with a team rule', given);
  line('edit with no rule', none);
  line('node -e 0 (for comparison)', bare);
} finally {
  mypi('daemon', 'stop');
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
