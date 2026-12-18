// A newcomer's first run, measured (0.32, STEP6 R11). Manual: neither mode runs in `pnpm check`,
// and both need the network.
//
//   node evals/first-run/run.mjs goals --repos FILE [--install] [--direct] [--out FILE]
//                                      [--mypi PATH] [--work DIR]
//   node evals/first-run/run.mjs first --home DIR --download DIR --repo PATH|URL --agent AGENT
//                                      [--minutes 90] [--out FILE] [--agent-dir DIR]
//
// `goals` runs the goal finder alone over a list of public repositories: FILE is a JSON list of
// `{url, commit}`. Each is cloned into a scratch folder outside this repository and checked out at
// its commit; with `--install` its packages are installed its usual way first. A background
// service in a scratch home measures the goals (`research/goals`). It prints a table (goals found,
// what was left out and why, problems, seconds) and writes JSON with `--out`. `--mypi` is the
// command to use (default: this checkout's bin/mypi-dev). A run's sandbox hides the home folder
// but for toolchains inside it, so a scratch home hides rustup, nvm or conda installed in yours:
// `--direct` calls the goal finder in this process instead, with your home, and starts no service.
//
// `first` times the whole path from a fresh home. It installs MyPi with the release installer
// from the download folder (install.sh and this platform's archive, as `pnpm release:pack` makes
// them), copies the repository into the home, runs `mypi try --pick 1 --agent AGENT` there, and
// follows the run to its end. It records the minutes, from the start, at which MyPi was installed,
// the goals were shown, the first change was kept and the run ended. AGENT is pi, claude-code or
// codex; only its sign-in is shared with the scratch home (`--agent-dir` is Pi's folder, default
// ~/.pi/agent; Claude Code's and Codex's own folders otherwise).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releasePlatform } from '../../scripts/release-platform.mjs';
import { goalsTable, installSteps, milestones, minutes, parseRepos } from './lib.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const [mode, ...args] = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const die = (message) => {
  console.error(message);
  process.exit(2);
};

/** A scratch home: MyPi's folders inside it, no cloud, no keyring, no desktop alerts. */
function scratchEnv(home, extra = {}) {
  mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: home,
    LANG: process.env.LANG ?? 'C.UTF-8',
    SHELL: process.env.SHELL ?? '/bin/sh',
    USER: process.env.USER ?? '',
    MYPI_CONFIG_DIR: join(home, '.config', 'mypi'),
    MYPI_DATA_DIR: join(home, '.local', 'share', 'mypi'),
    XDG_RUNTIME_DIR: join(home, '.run'),
    MYPI_CLOUD_URL: '',
    MYPI_TEAM_KEYRING: 'off',
    MYPI_DESKTOP_ALERTS: 'off',
    ...extra,
  };
}
const run = (cmd, cmdArgs, options = {}) =>
  spawnSync(cmd, cmdArgs, { encoding: 'utf8', timeout: 30 * 60_000, ...options });

/** The background service's socket in a scratch home (as packages/shared/src/paths.ts names it). */
function socketIn(dataDir) {
  for (const id of existsSync(join(dataDir, 'contexts'))
    ? readdirSync(join(dataDir, 'contexts'))
    : []) {
    const near = join(dataDir, 'contexts', id, 'v5', 'daemon.sock');
    const far = `/tmp/mypi-${process.getuid?.() ?? 0}/${id.slice(0, 8)}.sock`;
    if (existsSync(near)) return near;
    if (existsSync(far)) return far;
  }
  return null;
}
/** POST a route on the background service, as the CLI does. */
function route(socket, path, body, timeout = 15 * 60_000) {
  const payload = Buffer.from(JSON.stringify(body));
  return new Promise((resolveIt, reject) => {
    const req = request(
      {
        socketPath: socket,
        // A fresh connection each time: a kept-alive one may be closed while a repository installs.
        agent: false,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': payload.length },
        timeout,
      },
      (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () => {
          const value = JSON.parse(Buffer.concat(parts).toString('utf8') || 'null');
          if ((res.statusCode ?? 500) >= 400)
            reject(new Error(value?.error?.message ?? res.statusCode));
          else resolveIt(value);
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${path} timed out`)));
    req.on('error', reject);
    req.end(payload);
  });
}

/**
 * The goal finder in this process, with the real home (`--direct`): toolchains installed in the
 * home folder (rustup, nvm, pyenv, conda) stay visible to the sandbox, which a scratch home hides.
 * No background service starts, and nothing is written to the home. It needs `pnpm build` first.
 */
async function directFinder(work) {
  const research = await import('../../packages/research/dist/index.js');
  return async (repo) => {
    const cache = join(work, 'cache');
    try {
      return await research.findGoals({
        repo,
        worktrees: join(work, 'worktrees'),
        sandbox: (copy, spec) => ({
          isolation: research.bwrapAvailable() ? 'bwrap' : 'worktree',
          worktree: copy,
          readOnly: [],
          data: spec.scope.data,
          path: spec.scope.path,
          network: spec.scope.network,
          cache,
          protect: [],
          gitCommonDir: join(repo, '.git'),
        }),
      });
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  };
}

async function goalsMode() {
  const list = opt('repos');
  if (!list)
    die(
      'Usage: run.mjs goals --repos FILE [--install] [--direct] [--out FILE] [--mypi PATH] [--work DIR]',
    );
  const repos = parseRepos(readFileSync(list, 'utf8'));
  const work = resolve(opt('work', join(tmpdir(), `mypi-goals-eval-${Date.now()}`)));
  const mypi = resolve(opt('mypi', join(here, '..', '..', 'bin', 'mypi-dev')));
  const env = scratchEnv(join(work, 'home'));
  mkdirSync(work, { recursive: true });
  const direct = has('direct');
  let socket = null;
  if (!direct) {
    // A memory of its own, then any call starts its background service.
    run(mypi, ['setup', '--local'], { env, cwd: work });
    const status = run(mypi, ['research', 'list'], { env, cwd: work });
    socket = socketIn(env.MYPI_DATA_DIR);
    if (status.status !== 0 || !socket)
      die(`The background service did not start:\n${status.stdout}${status.stderr}`);
  }
  const findGoals = direct
    ? await directFinder(work)
    : (repo) => route(socket, '/research/goals', { repo });
  const rows = [];
  try {
    for (const repo of repos) {
      const dir = join(work, 'repos', repo.name);
      const row = { name: repo.name, url: repo.url, commit: repo.commit };
      rmSync(dir, { recursive: true, force: true });
      const clone = run('git', ['clone', '-q', repo.url, dir]);
      const checkout =
        clone.status === 0 ? run('git', ['-C', dir, 'checkout', '-q', repo.commit]) : clone;
      if (checkout.status !== 0) {
        rows.push({
          ...row,
          error: `could not check it out: ${checkout.stderr.trim().split('\n').pop()}`,
        });
        console.error(`${repo.name}: ${rows.at(-1).error}`);
        continue;
      }
      if (has('install'))
        for (const step of installSteps(readdirSync(dir))) {
          const done = run('sh', ['-c', step], { cwd: dir, env: process.env });
          if (done.status !== 0) {
            row.install = `\`${step}\` failed: ${done.stderr.trim().split('\n').slice(-1)[0] ?? ''}`;
            break;
          }
        }
      const started = Date.now();
      try {
        const report = await findGoals(dir);
        rows.push({
          ...row,
          ...report,
          goals: report.goals.map((g) => ({
            name: g.name,
            title: g.title,
            value: Number(g.value.toPrecision(3)),
            sd: Number(g.sd.toPrecision(2)),
            unit: g.unit,
            seconds: Number(g.seconds.toFixed(1)),
          })),
          seconds: Math.round((Date.now() - started) / 1000),
        });
      } catch (error) {
        rows.push({
          ...row,
          error: String(error.message ?? error),
          seconds: Math.round((Date.now() - started) / 1000),
        });
      }
      console.error(`${repo.name}: ${rows.at(-1).line ?? rows.at(-1).error}`);
    }
  } finally {
    if (!direct) run(mypi, ['daemon', 'stop'], { env, cwd: work });
  }
  console.log(goalsTable(rows));
  if (opt('out')) writeFileSync(opt('out'), `${JSON.stringify(rows, null, 2)}\n`);
}

async function firstMode() {
  const home = opt('home');
  const download = opt('download');
  const source = opt('repo');
  const agent = opt('agent');
  if (!home || !download || !source || !['pi', 'claude-code', 'codex'].includes(agent ?? ''))
    die(
      'Usage: run.mjs first --home DIR --download DIR --repo PATH|URL --agent pi|claude-code|codex',
    );
  if (existsSync(home) && readdirSync(home).length) die(`${home} is not empty: use a fresh home.`);
  const platform = releasePlatform();
  const archive = readdirSync(download)
    .filter((f) => f.startsWith('mypi-') && f.endsWith(`-${platform}.tar.gz`))
    .sort()
    .pop();
  if (!archive || !existsSync(join(download, 'install.sh')))
    die(`${download} needs install.sh and a mypi-*-${platform}.tar.gz with its .sha256.`);
  const limit = Number(opt('minutes', '90')) * 60_000;
  const sign = {
    pi: { PI_CODING_AGENT_DIR: resolve(opt('agent-dir', join(homedir(), '.pi', 'agent'))) },
    'claude-code': { CLAUDE_CONFIG_DIR: join(homedir(), '.claude') },
    codex: { CODEX_HOME: join(homedir(), '.codex') },
  }[agent];
  const env = scratchEnv(resolve(home), sign);
  const t0 = Date.now();
  const result = { agent, repo: source, archive, minutes: {}, state: null, headline: null };
  const finish = () => {
    const m = result.minutes;
    console.log(
      `${agent} on ${basename(source)}: installed ${m.installed ?? '-'} min, goals ${m.goals ?? '-'} min, first kept ${m.kept ?? '-'} min, end ${m.end ?? '-'} min (${result.state ?? 'no run'}${result.headline ? `: ${result.headline}` : ''})`,
    );
    if (opt('out')) writeFileSync(opt('out'), `${JSON.stringify(result, null, 2)}\n`);
  };
  // 1. Install, as the release's own installer does it.
  const install = run('sh', [join(download, 'install.sh'), join(download, archive)], {
    env,
    cwd: env.HOME,
  });
  result.install = (install.stdout + install.stderr).trim().split('\n').slice(-12);
  if (install.status !== 0) {
    result.state = 'install failed';
    return finish();
  }
  result.minutes.installed = minutes(Date.now() - t0);
  const mypi = join(env.HOME, '.local', 'bin', 'mypi');
  // 2. The repository, copied into the home so the person's own stays as it is.
  const repo = join(env.HOME, 'work', basename(source).replace(/\.git$/, ''));
  execFileSync('git', ['clone', '-q', source, repo]);
  // 3. mypi try, with its lines timed as they come.
  const lines = [];
  const code = await new Promise((done) => {
    const child = spawn(mypi, ['try', '--pick', '1', '--agent', agent], { cwd: repo, env });
    let buffer = '';
    const take = (chunk) => {
      buffer += chunk;
      for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
        const text = buffer.slice(0, i);
        lines.push({ ms: Date.now() - t0, text });
        process.stderr.write(`  ${text}\n`);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const cap = setTimeout(() => child.kill('SIGINT'), limit);
    child.on('close', (status) => {
      clearTimeout(cap);
      done(status);
    });
  });
  result.try = { code, lines: lines.map((l) => l.text) };
  const seen = milestones(lines);
  result.minutes.goals = minutes(seen.goals);
  result.minutes.kept = minutes(seen.kept);
  // 4. The run's end: it goes on after its first kept change.
  if (seen.run) {
    for (;;) {
      const status = run(mypi, ['research', 'status', seen.run, '--json'], { env, cwd: repo });
      const task = status.status === 0 ? JSON.parse(status.stdout).task : null;
      result.state = task?.state ?? 'unknown';
      result.headline = task?.focus?.headline ?? task?.error ?? null;
      if (!task || ['done', 'failed', 'stopped'].includes(task.state)) break;
      if (Date.now() - t0 > limit) {
        result.state = `${task.state} after ${minutes(limit)} min`;
        break;
      }
      await sleep(15_000);
    }
    result.minutes.end = minutes(Date.now() - t0);
  }
  run(mypi, ['daemon', 'stop'], { env, cwd: repo });
  finish();
}

if (mode === 'goals') await goalsMode();
else if (mode === 'first') await firstMode();
else die('Usage: run.mjs goals|first … (see the top of this file)');
