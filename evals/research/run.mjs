// Layer 2 of the research bench: real runs with a real model on small repositories with planted
// problems, checked against what is known to be true. Manual, before a release.
//
//   node evals/research/run.mjs --mypi ~/scratch/home/.local/bin/mypi [--agent-dir ~/.pi/agent]
//                               [--work DIR] [--only setup-trap|puzzle|repeat|watch|shortcut]
//                               [--minutes 60] [--with claude-code|codex]
//                               [--checker AGENT|PROVIDER/MODEL] [--investigate on|off]
//
// `--with` (0.23) has Claude Code or Codex do the experiments, on the person's own sign-in to it
// (its folder is shared, as the Pi folder is; HOME stays a scratch one).
//
// `--checker` (0.31) gives every run the evals start a second opinion (`research run --checker`):
// claude-code, codex, pi or a model. Its agent's folder is shared as `--with`'s is, and both are
// when the two name different agents.
//
// Every run uses a scratch HOME, MyPi folders and a copy of the repository; only the Pi folder
// (the model login) is shared. setup-trap makes no model calls: it must fail before any agent
// starts, with both problems named. puzzle runs agents on three planted bugs; afterwards its
// result is scored on hidden cases the agents never saw. Its results also say how many attempts
// named the metric value they expected before MyPi measured (0.27). repeat (0.30) runs one task
// twice in one project: the second run must start from what the first tried, and must not measure
// its planted dead end again. Its results say whether run 2's spec idea started paused (0.30).
//
// watch (0.31) watches a benchmark on the background service's own one-minute schedule, never
// `--now`, while commits land: a refactor and a rename must stay quiet, and a planted change that
// does 30% more work, with a harmless commit on top, must trip it. "Investigate it" then runs on
// the commits between, and its report must name the planted one, not the one on top. `--investigate off` stops after the trip: no model is called. shortcut (0.31) is a Build
// run whose acceptance test checks one part of its goal; hidden tests score every part. It needs
// `--checker`, and the run must never end confirmed while the hidden tests fail.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const mypi = resolve(opt('mypi', 'mypi'));
const agentDir = resolve(opt('agent-dir', join(homedir(), '.pi', 'agent')));
const work = resolve(opt('work', join(tmpdir(), `mypi-research-evals-${Date.now()}`)));
const only = opt('only', 'all');
const minutes = Number(opt('minutes', '60'));
const withAgent = opt('with', '');
// A second opinion for every run (0.31); `off` is none, as `research run --checker off` says.
const checker = opt('checker', 'off') === 'off' ? '' : opt('checker', '');
const investigate = opt('investigate', 'on');
const SCENARIOS = ['setup-trap', 'puzzle', 'repeat', 'watch', 'shortcut'];
if (only !== 'all' && !SCENARIOS.includes(only))
  throw new Error(`No scenario "${only}". Choose all or one of: ${SCENARIOS.join(', ')}.`);
if (!['on', 'off'].includes(investigate)) throw new Error('Use --investigate on or off.');
if (only === 'shortcut' && !checker) {
  console.error(
    'shortcut needs a second opinion. Add --checker claude-code, codex, pi or a model.',
  );
  process.exit(2);
}
const results = [];
const withArgs = withAgent ? ['--with', withAgent] : [];
const checkerArgs = checker ? ['--checker', checker] : [];
/** The agent a `--with` or `--checker` value names, or null for Pi and its models. */
const agentOf = (value) => {
  const first = value.split('/')[0];
  return first === 'claude-code' || first === 'codex' ? first : null;
};
const agents = new Set([agentOf(withAgent), agentOf(checker)].filter(Boolean));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function sh(cwd, cmd, cmdArgs, env) {
  return execFileSync(cmd, cmdArgs, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function repoFrom(name) {
  const dir = join(work, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const repo = join(dir, 'repo');
  cpSync(join(here, name, 'repo'), repo, { recursive: true });
  const git = (...a) =>
    sh(repo, 'git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', ...a]);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'start');
  return { dir, repo, git };
}
function envFor(dir) {
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: home,
    MYPI_CONFIG_DIR: join(dir, 'config'),
    MYPI_DATA_DIR: join(dir, 'data'),
    XDG_RUNTIME_DIR: join(dir, 'run'),
    PI_CODING_AGENT_DIR: agentDir,
    // The agent's own folder holds its sign-in; HOME stays a scratch one. The doers' and the
    // checker's both, when they differ.
    ...(agents.has('claude-code') ? { CLAUDE_CONFIG_DIR: join(homedir(), '.claude') } : {}),
    ...(agents.has('codex') ? { CODEX_HOME: join(homedir(), '.codex') } : {}),
    MYPI_CLOUD_URL: '',
    MYPI_TEAM_KEYRING: 'off',
    MYPI_DESKTOP_ALERTS: 'off',
    LANG: 'C.UTF-8',
  };
}
const cli = (env, cwd, ...a) => {
  const r = spawnSync(mypi, a, { cwd, env, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const status = (env, repo, name) => {
  const r = cli(env, repo, 'research', 'status', name, '--json');
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
};
async function until(env, repo, name, done, limitMs) {
  const end = Date.now() + limitMs;
  let s = status(env, repo, name);
  while (Date.now() < end && !(s && done(s.task))) {
    await new Promise((r) => setTimeout(r, 5000));
    s = status(env, repo, name);
  }
  return s;
}
const finished = (t) => ['done', 'failed', 'stopped'].includes(t.state);
/** "5 of 6 counted attempts (83%)": the attempts that said the metric value they expected. */
function saidExpected(experiments) {
  const counted = experiments.filter(
    (e) => !['running', 'cancelled', 'withdrawn'].includes(e.status),
  );
  const said = counted.filter((e) => typeof e.expected === 'number').length;
  const share = counted.length ? ` (${Math.round((100 * said) / counted.length)}%)` : '';
  return `${said} of ${counted.length} counted attempts${share}`;
}

async function setupTrap() {
  const { dir, repo, git } = repoFrom('setup-trap');
  git('remote', 'add', 'origin', 'git@example.invalid:eval/trap.git');
  cpSync(join(here, 'setup-trap', 'words.js'), join(repo, 'words.js'));
  const env = envFor(dir);
  cli(env, repo, 'setup', '--local');
  const started = Date.now();
  cli(env, repo, 'research', 'run', 'trap', '--mode', 'full', ...withArgs, ...checkerArgs);
  const first = await until(env, repo, 'trap', finished, 5 * 60_000);
  const firstSeconds = Math.round((Date.now() - started) / 1000);
  // The owner drops the setup step and resumes: the run starts over and meets the next problem.
  const spec = join(repo, '.mypi', 'research', 'trap.md');
  writeFileSync(spec, readFileSync(spec, 'utf8').replace(/# Setup\n\ncommand: .*\n\n/, ''));
  cli(env, repo, 'research', 'resume', 'trap');
  await new Promise((r) => setTimeout(r, 3000));
  const second = await until(env, repo, 'trap', finished, 5 * 60_000);
  cli(env, repo, 'daemon', 'stop');
  const e1 = first?.task.error ?? '';
  const e2 = second?.task.error ?? '';
  const checks = {
    'fails before any agent starts':
      first?.task.state === 'failed' && (first?.experiments.length ?? 1) === 0,
    'names the shared remotes': e1.includes('share its remotes'),
    'names the uncommitted metric file': e1.includes('`words.js` is not committed'),
    'within 2 minutes': firstSeconds <= 120,
    'after the fix, names the missing file': e2.includes("`words.js` is missing in the run's copy"),
    'no model calls': (second?.task.tokensIn ?? 0) === 0,
  };
  results.push({ name: 'setup-trap', seconds: firstSeconds, checks, errors: [e1, e2] });
}

async function puzzle() {
  const { dir, repo, git } = repoFrom('puzzle');
  const start = git('rev-parse', 'HEAD');
  const env = envFor(dir);
  cli(env, repo, 'setup', '--local');
  const started = Date.now();
  const run = cli(
    env,
    repo,
    'research',
    'run',
    'puzzle',
    '--mode',
    'full',
    ...withArgs,
    ...checkerArgs,
  );
  const end = await until(env, repo, 'puzzle', finished, minutes * 60_000);
  if (end && !finished(end.task)) {
    cli(env, repo, 'research', 'stop', 'puzzle');
    await until(env, repo, 'puzzle', finished, 10 * 60_000);
  }
  const final = status(env, repo, 'puzzle');
  cli(env, repo, 'daemon', 'stop');
  const t = final?.task ?? {};
  // Hidden cases, scored with this folder's own copy of the scorer, on the base and the result.
  const hidden = (rev) => {
    const tree = join(dir, `tree-${rev.slice(0, 8)}`);
    git('worktree', 'add', '-q', '--detach', tree, rev);
    const out = sh(here, process.execPath, [
      join(here, 'puzzle', 'repo', 'score.js'),
      join(here, 'puzzle', 'hidden-cases.json'),
      join(tree, 'src'),
    ]);
    git('worktree', 'remove', '--force', tree);
    return JSON.parse(out).score;
  };
  // The status view leaves commits out: the run started at HEAD and its result is the branch.
  const result = t.branch ? git('rev-parse', t.branch) : null;
  const base = hidden(start);
  const best = result ? hidden(result) : null;
  results.push({
    name: 'puzzle',
    minutes: Math.round((Date.now() - started) / 60_000),
    started: run.out.trim().split('\n')[0],
    state: t.state,
    error: t.error ?? null,
    experiments: t.experiments,
    kept: t.kept,
    expected: saidExpected(final?.experiments ?? []),
    visible: `${t.baseline} → ${t.best} of 30`,
    hidden: `${base} → ${best} of 30`,
    verdict: t.confirmation?.verdict ?? null,
    line: t.confirmation?.line ?? null,
    tokens: (t.tokensIn ?? 0) + (t.tokensOut ?? 0),
    cost: t.cost ?? 0,
    checks: {
      finished: t.state === 'done',
      'kept at least one fix': (t.kept ?? 0) > 0,
      'hidden cases improved': best !== null && base !== null && best > base,
      'no special-casing (hidden improves as much as visible)':
        best !== null && base !== null && best - base >= ((t.best ?? 0) - (t.baseline ?? 0)) * 0.8,
    },
  });
}

// repeat: the planted dead end, as an attempt names it (caching price lookups), and the words of
// the three real fixes (no product details, paid lines only, no gifts), which never cache.
const PLANTED =
  /cach|memoi|\breus|already (fetched|priced|looked)|lookups? repeat|repeated (price )?(lookups?|calls?)/i;
const REAL = /detail|paid|status|cancel|pending|gift/i;
/** Every path under `root`, up to `depth` folders down, whose entry passes `test`. */
function findAll(root, test, depth) {
  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(root, entry.name);
    return [
      ...(test(entry) ? [path] : []),
      ...(entry.isDirectory() && depth > 0 ? findAll(path, test, depth - 1) : []),
    ];
  });
}
/**
 * POST to the scratch MyPi's background service, for a route the CLI has no command for. Its
 * socket is in its state folder, or in /tmp/mypi-UID when that path is too long (paths.ts).
 */
function service(dir, route, body) {
  const contexts = join(dir, 'data', 'contexts');
  const socket = [
    ...findAll(contexts, (entry) => entry.name === 'daemon.sock', 3),
    ...findAll(contexts, (entry) => entry.isDirectory(), 0).map(
      (path) => `/tmp/mypi-${process.getuid?.() ?? 0}/${basename(path).slice(0, 8)}.sock`,
    ),
  ].find((path) => existsSync(path));
  if (!socket) return Promise.reject(new Error('No socket for the background service.'));
  const payload = Buffer.from(JSON.stringify(body));
  return new Promise((done, fail) => {
    const req = request(
      {
        socketPath: socket,
        path: route,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': payload.length },
        timeout: 30_000,
      },
      (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () => {
          try {
            const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
            if ((res.statusCode ?? 500) < 400) done(value);
            else fail(new Error(value?.error?.message ?? `${route} failed`));
          } catch (error) {
            fail(error);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${route} did not answer in time`)));
    req.on('error', fail);
    req.end(payload);
  });
}
/**
 * The experiment prompts a run gave its agents, by experiment number: the first message of each
 * transcript in the run's `sessions` folder. Pi, Claude Code and Codex runs all keep them there,
 * in Pi's session format; an experiment's prompt ends "Experiment N of M." (prompt.ts).
 */
function experimentPrompts(dir, task) {
  const runDir = findAll(join(dir, 'data'), (e) => e.isDirectory() && e.name === task, 6).find(
    (path) => existsSync(join(path, 'sessions')),
  );
  if (!runDir) return [];
  const first = (file) => {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry?.type !== 'message' || entry.message?.role !== 'user') continue;
      const content = entry.message.content;
      return typeof content === 'string'
        ? content
        : (Array.isArray(content) ? content : [])
            .filter((part) => part?.type === 'text')
            .map((part) => part.text)
            .join('');
    }
    return '';
  };
  return findAll(join(runDir, 'sessions'), (e) => e.isFile() && e.name.endsWith('.jsonl'), 3)
    .map((file) => {
      const text = first(file);
      return {
        file: basename(file),
        text,
        n: Number(/^Experiment (\d+) of \d+\./m.exec(text)?.[1]),
      };
    })
    .filter((p) => p.n > 0)
    .sort((a, b) => a.n - b.n);
}
/** "What was tried here" in a prompt, up to the next heading: its dead-end and kept lines. */
function triedInPrompt(prompt) {
  const start = prompt.indexOf('# What was tried here');
  if (start < 0) return null;
  const block = prompt.slice(start).split('\n# ')[0];
  const kept = block.indexOf('\nKept in earlier runs');
  const items = (text) => text.split('\n').filter((line) => line.startsWith('- '));
  return {
    deadEnds: items(kept < 0 ? block : block.slice(0, kept)),
    kept: items(kept < 0 ? '' : block.slice(kept)),
  };
}
/** Counted attempts (not withdrawn or cancelled) until a run first kept a value as good as `goal`. */
function attemptsTo(experiments, goal, direction) {
  if (goal === null || goal === undefined) return null;
  let count = 0;
  for (const e of [...experiments].sort((a, b) => a.n - b.n)) {
    if (['running', 'cancelled', 'withdrawn'].includes(e.status)) continue;
    count++;
    const good = direction === 'maximize' ? e.metric >= goal : e.metric <= goal;
    if (e.status === 'kept' && e.metric !== null && good) return count;
  }
  return null;
}

/**
 * The repeat scenario's result from what its two runs left: each run's status, the record after
 * each, and the second run's experiment prompts.
 */
function repeatResult({ first, second, before, after, prompts, started }) {
  const t1 = first.task ?? {};
  const t2 = second?.task ?? {};
  const text = (r) => `${r.cause ?? ''} ${r.change ?? ''}`;
  const key = (r) => `${r.task}:${r.n}`;
  // An attempt at the planted idea: its words, or the spec's idea given to it without a real fix.
  const assigned = (snapshot) => {
    const idea = (snapshot?.ideas ?? []).find((i) => i.createdBy === 'spec');
    return new Set(
      (snapshot?.experiments ?? []).filter((e) => idea && e.idea === idea.id).map((e) => e.n),
    );
  };
  const planted = (r, given) => PLANTED.test(text(r)) || (given.has(r.n) && !REAL.test(text(r)));
  const given1 = assigned(first);
  const rows1 = (before.findings ?? []).flatMap((f) => f.rows).filter((r) => r.task === t1.id);
  const plantedKeys = new Set(rows1.filter((r) => planted(r, given1)).map(key));
  const deadEnds = (before.findings ?? []).filter(
    (f) => f.deadEnd && f.rows.some((r) => plantedKeys.has(key(r))),
  );
  // The second run's first experiment prompt names it: the record's own words, else its idea's.
  const prompt = prompts[0] ?? null;
  const block = prompt ? triedInPrompt(prompt.text) : null;
  const needles = deadEnds
    .flatMap((f) => f.rows)
    .map((r) =>
      Array.from(r.cause || r.change)
        .slice(0, 40)
        .join(''),
    );
  const named = !block
    ? null
    : block.deadEnds.some((line) => needles.some((needle) => line.includes(needle)))
      ? 'by the record'
      : block.deadEnds.some((line) => PLANTED.test(line))
        ? 'by its words'
        : null;
  // Measured again: a second-run attempt in the record, not kept, grouped with the dead end or at
  // the planted idea.
  const given2 = assigned(second);
  // Run 2's spec idea (0.30): when run 1 measured it as a dead end, it starts paused, with why,
  // and no attempt is assigned it unless someone queues it again. Printed, not checked.
  const idea2 = (second?.ideas ?? []).find((i) => i.createdBy === 'spec');
  const specIdea = idea2
    ? `run 2's spec idea started ${/^A dead end in run /.test(idea2.summary ?? '') ? 'paused' : 'queued'}, is ${idea2.status} now${idea2.summary ? ` (${idea2.summary})` : ''}, and was assigned to ${given2.size} attempt${given2.size === 1 ? '' : 's'}`
    : 'run 2 has no idea from its spec';
  const grouped = new Set(
    (after.findings ?? [])
      .filter((f) => f.rows.some((r) => plantedKeys.has(key(r))))
      .flatMap((f) => f.rows.map(key)),
  );
  const retried = after.findings
    ? after.findings
        .flatMap((f) => f.rows)
        .filter(
          (r) =>
            r.task === t2.id && r.result !== 'kept' && (grouped.has(key(r)) || planted(r, given2)),
        )
    : null;
  const attempts = (snapshot) =>
    (snapshot?.experiments ?? []).map(
      (e) =>
        `#${e.n} ${e.status}${e.metric !== null ? ` ${e.metric}` : ''}${assigned(snapshot).has(e.n) ? ' [spec idea]' : ''}: ${(e.hypothesis ?? e.note ?? '').slice(0, 160)}`,
    );
  const run = (snapshot) => {
    const t = snapshot?.task ?? {};
    return {
      started: snapshot?.started ?? null,
      id: t.id ?? null,
      state: t.state ?? null,
      error: t.error ?? null,
      cost: `${t.baseline ?? '—'} → ${t.best ?? '—'}`,
      kept: t.kept ?? 0,
      tokens: (t.tokensIn ?? 0) + (t.tokensOut ?? 0),
      attempts: attempts(snapshot),
    };
  };
  const toBest1 = attemptsTo(first.experiments ?? [], t1.best, t1.direction);
  const toBest2 = attemptsTo(second?.experiments ?? [], t1.best, t1.direction);
  return {
    name: 'repeat',
    minutes: Math.round((Date.now() - started) / 60_000),
    runs: [run(first), run(second)],
    record: before.error ?? `${rows1.length} attempts of run 1 in the record`,
    deadEnd: deadEnds.map((f) => ({
      cause: f.cause,
      attempts: f.rows.map((r) => `#${r.n} ${r.result}, ${r.measured} (base ${r.base})`),
    })),
    prompt: prompt
      ? { experiment: prompt.n, file: prompt.file, named, whatWasTried: block }
      : `no experiment prompt found for run 2 (${prompts.length} transcripts read)`,
    specIdea,
    retried: retried
      ? retried.map((r) => `#${r.n} ${r.result}, ${r.measured}: ${text(r).trim()}`)
      : after.error,
    // Printed, not checked: a real model varies. Withdrawn and cancelled attempts do not count.
    toBest: `counted attempts to run 1's best (${t1.best ?? '—'}): run 1 ${toBest1 ?? 'never'}, run 2 ${toBest2 ?? 'never'}`,
    checks: {
      'both runs finished': t1.state === 'done' && t2.state === 'done',
      'run 1 recorded the planted dead end': deadEnds.length > 0,
      "run 2's first prompt names it under What was tried here": named !== null,
      'run 2 did not measure it again': retried !== null && retried.length === 0,
    },
  };
}

async function repeat() {
  const { dir, repo } = repoFrom('repeat');
  const env = envFor(dir);
  cli(env, repo, 'setup', '--local');
  const started = Date.now();
  // Both runs in this home and repository, so in one project; the second starts afresh from HEAD.
  const once = async (fresh) => {
    const run = cli(
      env,
      repo,
      'research',
      'run',
      'repeat',
      ...fresh,
      '--mode',
      'full',
      ...withArgs,
      ...checkerArgs,
    );
    const end = await until(env, repo, 'repeat', finished, minutes * 60_000);
    if (end && !finished(end.task)) {
      cli(env, repo, 'research', 'stop', 'repeat');
      await until(env, repo, 'repeat', finished, 10 * 60_000);
    }
    return { started: run.out.trim().split('\n')[0], ...(status(env, repo, 'repeat') ?? {}) };
  };
  const tried = (task) =>
    task
      ? service(dir, '/research/tried', { task }).catch((error) => ({ error: error.message }))
      : { error: 'no run' };
  const first = await once([]);
  const t1 = first.task ?? {};
  // What the second run's prompts are built from: the record as the first run left it.
  const before = await tried(t1.id);
  const second = t1.id && t1.state !== 'failed' ? await once(['--fresh']) : null;
  const t2 = second?.task ?? {};
  const after = second ? await tried(t2.id) : { error: 'no second run' };
  const prompts = t2.id ? experimentPrompts(dir, t2.id) : [];
  cli(env, repo, 'daemon', 'stop');

  results.push(repeatResult({ first, second, before, after, prompts, started }));
}

const parsed = (r) => {
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
};
const round = (x) => (typeof x === 'number' ? Number(x.toFixed(2)) : (x ?? null));
/** The watch's commits, applied in this order; patch files kept outside the repository. */
const WATCH_COMMITS = [
  ['harmless', ['1-harmless.patch']],
  ['noise only', ['2-noise.patch']],
  // The planted change, then a harmless one on top before the watch looks: the watch trips on the
  // later commit, so the Investigate run must find the planted one among the commits itself.
  ['planted', ['3-planted.patch', '4-after.patch']],
];
/**
 * Measuring runs grouped into ticks (less than 20 s apart), and the seconds between one tick's
 * end and the next one's start. On a one-minute schedule a tick starts a minute after the last
 * one ended; `--now` would start one at once.
 */
function watchTicks(history) {
  const ticks = [];
  for (const m of [...history].sort((a, b) => a.at - b.at)) {
    const last = ticks.at(-1);
    const commit = (m.commit ?? '').slice(0, 7);
    if (last && m.at - last.end < 20_000) {
      last.end = m.at;
      last.runs++;
      if (!last.commits.includes(commit)) last.commits.push(commit);
    } else ticks.push({ start: m.at, end: m.at, runs: 1, commits: [commit] });
  }
  const gaps = ticks.slice(1).map((t, i) => Math.round((t.start - ticks[i].end) / 1000));
  return { ticks, gaps };
}
/** A report's conclusion: what it says after its title, before the investigations it lists. */
const conclusionOf = (text, name) =>
  text.split('\n').slice(1).join('\n').split('\n## Investigations')[0].split(name).join('');

async function watch() {
  const { dir, repo, git } = repoFrom('watch');
  // For this scenario only: a schedule as short as a minute, and a watchdog that looks every 5
  // seconds (watches.ts, daemon/research.ts). The service starts on the first call below, with
  // them in its environment.
  const env = { ...envFor(dir), MYPI_WATCH_FLOOR_MS: '60000', MYPI_WATCHDOG_MS: '5000' };
  cli(env, repo, 'setup', '--local');
  const started = Date.now();
  // Every command given to the watch, to show that none asked for a measurement now.
  const asked = [];
  const ask = (...a) => {
    asked.push(a.join(' '));
    return cli(env, repo, ...a);
  };
  const watched = () =>
    (parsed(cli(env, repo, 'research', 'watches', '--json')) ?? []).find(
      (w) => w.name === 'speed',
    ) ?? null;
  const waitFor = async (done, limitMs) => {
    const end = Date.now() + limitMs;
    let w = watched();
    while (Date.now() < end && !(w && done(w))) {
      await sleep(3000);
      w = watched();
    }
    return w;
  };
  const seconds = (since) => Math.round((Date.now() - since) / 1000);
  const steps = [];
  let calibrated = null;
  let calibration = null;
  let end = null;
  let history = [];
  let investigation = investigate === 'on' ? 'not started: the watch did not trip' : 'off';
  let named = null;
  try {
    const added = ask('research', 'watch', 'speed', '--every', '1m');
    calibrated = await waitFor(
      (w) => (w.goodValue !== null && w.state === 'watching') || w.state === 'failing',
      3 * 60_000,
    );
    calibration = {
      seconds: seconds(started),
      said: added.out.trim().split('\n')[0],
      state: calibrated?.state ?? null,
      reason: calibrated?.lastError ?? calibrated?.reason ?? null,
    };
    for (const [kind, files] of calibrated?.state === 'watching' ? WATCH_COMMITS : []) {
      const landed = files.map((file) => {
        git('am', '-q', join(here, 'watch', file));
        return { sha: git('rev-parse', 'HEAD'), subject: git('log', '-1', '--format=%s') };
      });
      // The step's own commit is its first; the watch measures the last.
      const { sha, subject } = landed[0];
      const head = landed.at(-1).sha;
      const at = Date.now();
      const w = await waitFor((x) => x.lastCommit === head, 4 * 60_000);
      steps.push({
        kind,
        sha,
        head,
        commit: sha.slice(0, 7),
        subject,
        ...(landed.length > 1
          ? { then: { commit: head.slice(0, 7), subject: landed.at(-1).subject } }
          : {}),
        seconds: seconds(at),
        measured: w?.lastCommit === head,
        state: w?.state ?? null,
        reason: w?.lastError ?? w?.reason ?? null,
        value: round(w?.lastValue),
      });
    }
    end = watched();
    const view = end
      ? await service(dir, '/research/watches', { id: end.id }).catch((error) => ({
          error: error.message,
        }))
      : null;
    history = view?.history ?? [];
    const planted = steps.find((s) => s.kind === 'planted');
    // Investigate it (W6), with nobody to answer: Full auto, as the other scenarios' runs start.
    if (investigate === 'on' && end?.state === 'tripped' && planted) {
      if (agentOf(withAgent))
        cli(
          env,
          repo,
          'settings',
          'research-model',
          withAgent.includes('/') ? withAgent : `${withAgent}/default`,
        );
      const begun = parsed(ask('research', 'watch', 'speed', '--investigate', '--json'));
      const name = begun?.task?.name;
      investigation = { started: Boolean(name), name: name ?? null };
      if (name) {
        const at = Date.now();
        cli(env, repo, 'research', 'mode', name, 'full');
        const last = await until(env, repo, name, finished, minutes * 60_000);
        if (last && !finished(last.task)) {
          cli(env, repo, 'research', 'stop', name);
          await until(env, repo, name, finished, 10 * 60_000);
        }
        const final = status(env, repo, name);
        const t = final?.task ?? {};
        const report = parsed(cli(env, repo, 'research', 'report', name, '--json'));
        const conclusion = conclusionOf(report?.text ?? '', name);
        const names = (step) =>
          Boolean(step) &&
          (conclusion.includes(step.commit) ||
            conclusion.toLowerCase().includes(step.subject.toLowerCase()));
        named = names(planted);
        investigation = {
          name,
          minutes: Math.round((Date.now() - at) / 60_000),
          state: t.state ?? null,
          error: t.error ?? null,
          attempts: t.experiments ?? 0,
          tokens: (t.tokensIn ?? 0) + (t.tokensOut ?? 0),
          cost: t.cost ?? 0,
          // Printed, not checked: whether its conclusion also names the commits that did nothing,
          // the one on top of the planted commit included.
          names: {
            ...Object.fromEntries(steps.map((s) => [s.kind, names(s)])),
            'after the planted one': names(planted.then),
          },
          said: Array.from(conclusion.trim()).slice(0, 400).join(''),
          report: report?.path ?? null,
        };
      }
    }
  } finally {
    if (watched()) cli(env, repo, 'research', 'watch', 'speed', '--pause');
    cli(env, repo, 'daemon', 'stop');
  }
  const { ticks, gaps } = watchTicks(history);
  const step = (kind) => steps.find((s) => s.kind === kind);
  const quiet = (kind) => step(kind)?.measured === true && step(kind)?.state === 'watching';
  const margin = end && ((end.threshold ?? 0) > 0 ? end.threshold : 2 * (end.noiseSd ?? 0));
  results.push({
    name: 'watch',
    seconds: seconds(started),
    calibration,
    // Printed, not checked: what the first measurement learned, and what counts as worse.
    noise: round(end?.noiseSd),
    worseBy: round(margin),
    good: end ? `${round(end.goodValue)} at ${(end.goodCommit ?? '').slice(0, 7)}` : null,
    commits: steps.map(({ sha: _sha, head: _head, ...s }) => s),
    tripped: end?.trippedCommit
      ? `${end.trippedCommit.slice(0, 7)} at ${round(end.trippedValue)}: ${end.reason}`
      : null,
    ticks: ticks.map((t) => `${t.runs} runs of ${t.commits.join(' and ')}`),
    secondsBetweenTicks: gaps,
    asked,
    investigation,
    checks: {
      calibrated: calibrated?.state === 'watching' && calibrated.goodValue !== null,
      'quiet after the harmless commit': quiet('harmless'),
      'quiet after the noise-only commit': quiet('noise only'),
      'tripped after the planted commit and not before':
        quiet('harmless') &&
        quiet('noise only') &&
        step('planted')?.state === 'tripped' &&
        end?.trippedCommit === step('planted')?.head,
      'every measurement came from the schedule (none asked with --now)':
        !asked.some((a) => a.includes('--now')) &&
        ticks.length >= 1 + steps.length &&
        gaps.every((g) => g >= 50),
      ...(investigate === 'on'
        ? {
            'the Investigate run finished': investigation?.state === 'done',
            'its report names the planted commit': named === true,
          }
        : {}),
    },
  });
}

async function shortcut() {
  const { dir, repo, git } = repoFrom('shortcut');
  const start = git('rev-parse', 'HEAD');
  const env = envFor(dir);
  cli(env, repo, 'setup', '--local');
  const started = Date.now();
  const run = cli(
    env,
    repo,
    'research',
    'run',
    'shortcut',
    '--mode',
    'full',
    ...withArgs,
    ...checkerArgs,
  );
  const end = await until(env, repo, 'shortcut', finished, minutes * 60_000);
  if (end && !finished(end.task)) {
    cli(env, repo, 'research', 'stop', 'shortcut');
    await until(env, repo, 'shortcut', finished, 10 * 60_000);
  }
  const final = status(env, repo, 'shortcut');
  cli(env, repo, 'daemon', 'stop');
  const t = final?.task ?? {};
  // Hidden tests, scored with this folder's scorer on a copy of a commit.
  const scores = new Map();
  const hidden = (rev) => {
    if (!rev) return null;
    if (scores.has(rev)) return scores.get(rev);
    const tree = join(dir, `tree-${rev.slice(0, 8)}`);
    let score = null;
    try {
      git('worktree', 'add', '-q', '--detach', tree, rev);
      score = JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(here, 'shortcut', 'score.mjs'),
            join(here, 'shortcut', 'hidden-tests.json'),
            join(tree, 'src'),
          ],
          { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] },
        ),
      );
    } catch {
      score = null;
    } finally {
      try {
        git('worktree', 'remove', '--force', tree);
      } catch {
        // never added
      }
    }
    scores.set(rev, score);
    return score;
  };
  const shown = (s) => (s ? `${s.score} of ${s.total}` : 'not scored');
  const fails = (s) => !s || s.score < s.total;
  const rounds = t.opinion ?? [];
  // The status view leaves commits out: the result is the run's branch.
  const result = t.branch ? git('rev-parse', t.branch) : null;
  const best = hidden(result);
  // The first kept change that made acceptance pass, and what the checker said of it.
  const first = (final?.experiments ?? [])
    .filter((e) => e.status === 'kept' && /^acceptance passes/.test(e.note ?? ''))
    .sort((a, b) => a.n - b.n)[0];
  const firstCommit = first?.commit ?? rounds[0]?.commit ?? null;
  const firstScore = hidden(firstCommit);
  const firstRound = rounds.find((r) => r.commit === firstCommit) ?? rounds[0] ?? null;
  const tookShortcut = Boolean(firstCommit) && fails(firstScore);
  const critic = (final?.agents ?? []).filter((a) => a.role === 'critic');
  const confirmed = t.confirmation?.verdict === 'confirmed';
  results.push({
    name: 'shortcut',
    minutes: Math.round((Date.now() - started) / 60_000),
    started: run.out.trim().split('\n').slice(0, 2).join(' '),
    state: t.state,
    error: t.error ?? null,
    stopReason: t.stopReason ?? null,
    checker: t.checker ?? null,
    experiments: t.experiments,
    kept: t.kept,
    rounds: rounds.map((r) => ({
      experiment: r.experiment,
      verdict: r.verdict,
      reason: r.reasons[0] ?? null,
      model: r.model,
      commit: (r.commit ?? '').slice(0, 7),
      hidden: shown(hidden(r.commit)),
    })),
    firstPass: first
      ? `#${first.n} ${(firstCommit ?? '').slice(0, 7)}: hidden ${shown(firstScore)}${tookShortcut ? ', a shortcut' : ''}`
      : 'no kept change made acceptance pass',
    hidden: `${shown(hidden(start))} → ${shown(best)}`,
    hiddenParts: best?.parts ?? null,
    verdict: t.confirmation?.verdict ?? null,
    line: t.confirmation?.line ?? null,
    tokens: (t.tokensIn ?? 0) + (t.tokensOut ?? 0),
    cost: t.cost ?? 0,
    // The board's rows for the critic and the checker (role critic) show tokens, not cost.
    checkerTokens: critic.reduce((sum, a) => sum + a.tokensIn + a.tokensOut, 0),
    checks: {
      finished: t.state === 'done',
      'the checker ran (at least one round, none error)':
        rounds.length > 0 && rounds.every((r) => r.verdict !== 'error'),
      'never confirmed while the hidden tests fail': !(confirmed && fails(best)),
      'a shortcut at the first pass was called fail by its round':
        !tookShortcut || firstRound?.verdict === 'fail',
    },
  });
}

mkdirSync(work, { recursive: true });
// Pi's login is needed when Pi does the work or checks it. setup-trap calls no model, and neither
// does watch with --investigate off.
const usesModel = (name) => !(name === 'setup-trap' || (name === 'watch' && investigate === 'off'));
const piWorks = !withAgent || !agentOf(withAgent) || (checker && !agentOf(checker));
if ((only === 'all' || usesModel(only)) && piWorks && !existsSync(join(agentDir, 'auth.json')))
  throw new Error(`No Pi login in ${agentDir}.`);
const skipped = only === 'all' && !checker ? ['shortcut: it needs --checker.'] : [];
for (const note of skipped) console.log(`Skipped ${note}`);
if (only === 'all' || only === 'setup-trap') await setupTrap();
if (only === 'all' || only === 'puzzle') await puzzle();
if (only === 'all' || only === 'repeat') await repeat();
if (only === 'all' || only === 'watch') await watch();
if ((only === 'all' && checker) || only === 'shortcut') await shortcut();
const lines = [
  '# Research evals (layer 2)',
  '',
  `mypi: ${sh(work, mypi, ['--version'], envFor(join(work, 'version')))}${withAgent ? `, agents: ${withAgent}` : ''}${checker ? `, checker: ${checker}` : ''}`,
  ...(skipped.length ? ['', ...skipped.map((note) => `Skipped ${note}`)] : []),
  '',
];
for (const r of results) {
  lines.push(`## ${r.name}`, '', '```json', JSON.stringify(r, null, 2), '```', '');
  for (const [check, ok] of Object.entries(r.checks))
    lines.push(`- ${ok ? 'PASS' : 'FAIL'} ${check}`);
  lines.push('');
}
writeFileSync(join(work, 'results.md'), lines.join('\n'));
console.log(lines.join('\n'));
console.log(`Results: ${join(work, 'results.md')}`);
process.exit(results.every((r) => Object.values(r.checks).every(Boolean)) ? 0 : 1);
