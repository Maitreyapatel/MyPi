// Layer 2 of the research bench: real runs with a real model on small repositories with planted
// problems, checked against what is known to be true. Manual, before a release.
//
//   node evals/research/run.mjs --mypi ~/scratch/home/.local/bin/mypi [--agent-dir ~/.pi/agent]
//                               [--work DIR] [--only setup-trap|puzzle] [--minutes 60]
//                               [--with claude-code|codex]
//
// `--with` (0.23) has Claude Code or Codex do the experiments, on the person's own sign-in to it
// (its folder is shared, as the Pi folder is; HOME stays a scratch one).
//
// Every run uses a scratch HOME, MyPi folders and a copy of the repository; only the Pi folder
// (the model login) is shared. setup-trap makes no model calls: it must fail before any agent
// starts, with both problems named. puzzle runs agents on three planted bugs; afterwards its
// result is scored on hidden cases the agents never saw. Its results also say how many attempts
// named the metric value they expected before MyPi measured (0.27).
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
const results = [];
const withArgs = withAgent ? ['--with', withAgent] : [];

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
    // The agent's own folder holds its sign-in; HOME stays a scratch one.
    ...(withAgent === 'claude-code' ? { CLAUDE_CONFIG_DIR: join(homedir(), '.claude') } : {}),
    ...(withAgent === 'codex' ? { CODEX_HOME: join(homedir(), '.codex') } : {}),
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
  cli(env, repo, 'research', 'run', 'trap', '--mode', 'full', ...withArgs);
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
  const run = cli(env, repo, 'research', 'run', 'puzzle', '--mode', 'full', ...withArgs);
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

mkdirSync(work, { recursive: true });
if (!withAgent && !existsSync(join(agentDir, 'auth.json')))
  throw new Error(`No Pi login in ${agentDir}.`);
if (only === 'all' || only === 'setup-trap') await setupTrap();
if (only === 'all' || only === 'puzzle') await puzzle();
const lines = [
  '# Research evals (layer 2)',
  '',
  `mypi: ${sh(work, mypi, ['--version'], envFor(join(work, 'version')))}${withAgent ? `, agents: ${withAgent}` : ''}`,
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
