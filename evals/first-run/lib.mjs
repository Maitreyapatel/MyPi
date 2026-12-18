// Pure helpers for evals/first-run/run.mjs: reading the repository list, a repository's usual
// install, the table of goals found, and the milestones of a first run. Tested by
// tests/repository/first-run.test.mjs; nothing here starts a process.
import { basename } from 'node:path';

/** A mode's options: `--name value`, and flags with no value. */
export function options(args) {
  return {
    opt: (name, fallback) => {
      const i = args.indexOf(`--${name}`);
      return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
    },
    has: (name) => args.includes(`--${name}`),
  };
}

export const FIRST_USAGE =
  'Usage: run.mjs first --home DIR --download DIR (--repo PATH|URL | --sample) (--agent pi|claude-code|codex | --model REF) [--install] [--minutes 90] [--out FILE] [--agent-dir DIR]';
/** The agent a model reference names, as `mypi try --model` reads it: Codex's, Claude Code's or Pi's. */
export const agentOfModel = (ref) => /^(claude-code|codex)(\/|$)/.exec(ref)?.[1] ?? 'pi';
/** The `first` mode's options; it throws the usage line when they do not fit. */
export function firstOptions(args) {
  const { opt, has } = options(args);
  // A model (0.32) names its agent; --agent, if given too, must agree.
  const model = opt('model', null);
  const o = {
    home: opt('home', null),
    download: opt('download', null),
    repo: opt('repo', null),
    sample: has('sample'),
    agent: opt('agent', null) ?? (model ? agentOfModel(model) : null),
    model,
    install: has('install'),
    minutes: Number(opt('minutes', '90')),
    out: opt('out', null),
    agentDir: opt('agent-dir', null),
  };
  // One repository: a path or URL, or MyPi's sample.
  if (
    !o.home ||
    !o.download ||
    Boolean(o.repo) === o.sample ||
    !['pi', 'claude-code', 'codex'].includes(o.agent ?? '') ||
    (o.model !== null && agentOfModel(o.model) !== o.agent) ||
    !(o.minutes > 0)
  )
    throw new Error(FIRST_USAGE);
  return o;
}
/** What the `first` mode records, before it starts: filled in as each step ends. */
export function firstResult(o, archive) {
  return {
    agent: o.agent,
    model: o.model,
    repo: o.sample ? 'sample' : o.repo,
    archive,
    // Minutes from the start at which each step ended; packages only with --install.
    // goalsAgain and fix: only when the fix `mypi try` printed was followed (0.32).
    minutes: { installed: null, packages: null, goals: null, kept: null, end: null },
    packages: null,
    goalsShown: [],
    fixFollowed: null,
    state: null,
    headline: null,
  };
}
/** Commands that change the computer, not the repository: a fix that names one is not followed. */
const OUTSIDE = /^(?:sudo|corepack|rustup|brew|apt(?:-get)?|xcode-select)\b|\s(?:-g|--global)\b/;
/**
 * The fix a newcomer would follow once (0.32): when `mypi try` found no goal yet, the first
 * `Problem:` line's fix, its last sentence, names exactly one command in backticks. Null when there
 * is none to follow: no such line, no command or several, one that only shows why, or one that
 * changes the computer (a global install, corepack, rustup).
 */
export function printedFix(lines) {
  const texts = lines.map((l) => (typeof l === 'string' ? l : l.text));
  if (!texts.some((t) => /^Found no goal yet\b/.test(t))) return null;
  const problem = texts.find((t) => t.startsWith('Problem: '));
  if (!problem) return null;
  // The message comes first, the fix last: the last sentence, split outside backticks.
  let quoted = false;
  let from = 0;
  for (let i = 0; i < problem.length; i++) {
    if (problem[i] === '`') quoted = !quoted;
    else if (
      !quoted &&
      /[.!?]/.test(problem[i]) &&
      problem[i + 1] === ' ' &&
      i + 2 < problem.length
    )
      from = i + 2;
  }
  const fix = problem.slice(from);
  const commands = [...fix.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  if (commands.length !== 1 || /\bto see why\b/.test(fix) || OUTSIDE.test(commands[0])) return null;
  return { command: commands[0], fix };
}
/** The goals `mypi try` showed: its numbered lines. */
export const goalsShown = (lines) =>
  lines
    .map((l) => (typeof l === 'string' ? l : l.text))
    .filter((t) => /^\s+\d+\. \S/.test(t))
    .map((t) => t.trim());
/** The `first` mode's one line. */
export function firstLine(r) {
  const m = r.minutes;
  const at = (v) => (v === null || v === undefined ? '-' : v);
  return [
    `${r.model ?? r.agent} on ${r.repo === 'sample' ? 'the sample' : basename(String(r.repo)).replace(/\.git$/, '')}: installed ${at(m.installed)} min`,
    ...(r.packages ? [`packages ${at(m.packages)} min`] : []),
    ...(r.fixFollowed
      ? [
          `goals ${at(m.goals)} min (0 shown)`,
          `followed \`${r.fixFollowed.command}\` (${r.fixFollowed.ok ? 'ok' : 'failed'}) ${at(m.fix)} min`,
          `goals again ${at(m.goalsAgain)} min (${r.goalsShown.length} shown)`,
        ]
      : [`goals ${at(m.goals)} min (${r.goalsShown.length} shown)`]),
    `first kept ${at(m.kept)} min`,
    `end ${at(m.end)} min (${r.state ?? 'no run'}${r.headline ? `: ${r.headline}` : ''})`,
  ].join(', ');
}

/** The repositories to try: a JSON list of `{url, commit}`, each named after its URL. */
export function parseRepos(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error('The repository list must be a JSON array.');
  return list.map((entry, i) => {
    if (!entry || typeof entry.url !== 'string' || typeof entry.commit !== 'string')
      throw new Error(`Entry ${i + 1} needs a "url" and a "commit".`);
    const name =
      typeof entry.name === 'string' && entry.name
        ? entry.name
        : basename(entry.url.replace(/\/+$/, '')).replace(/\.git$/, '');
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Entry ${i + 1}: "${name}" is not a folder name.`);
    return { url: entry.url, commit: entry.commit, name };
  });
}

/** The shell commands that install a repository's packages its usual way, from its top files. */
export function installSteps(files) {
  const has = (name) => files.includes(name);
  if (has('package.json')) {
    if (has('pnpm-lock.yaml')) return ['pnpm install --frozen-lockfile'];
    if (has('yarn.lock')) return ['yarn install --frozen-lockfile'];
    if (has('bun.lock') || has('bun.lockb')) return ['bun install'];
    if (has('package-lock.json')) return ['npm ci'];
    return ['npm install'];
  }
  if (has('pyproject.toml') || has('setup.py') || has('requirements.txt')) {
    const pip = '.venv/bin/python -m pip install -q';
    return [
      // From the interpreter's real file: a venv links to the python3 it was made with, and a
      // link on PATH outside the home and system folders is not in a run's sandbox.
      `"$(python3 -c 'import os, sys; print(os.path.realpath(sys.executable))')" -m venv .venv`,
      ...files
        .filter((f) => /^(dev-)?requirements[\w-]*\.txt$/.test(f))
        .sort()
        .map((f) => `${pip} -r ${f}`),
      ...(has('pyproject.toml') || has('setup.py')
        ? // pip only warns about an extra the project lacks: name the usual ones at once.
          [`${pip} -e '.[test,tests,testing,dev]' || ${pip} -e .`]
        : []),
      `${pip} pytest`,
    ];
  }
  // A run's sandbox reads ~/.cargo and ~/go but cannot write them: fetch the packages first.
  if (has('Cargo.toml')) return ['cargo fetch'];
  if (has('go.mod')) return ['go mod download'];
  return [];
}

const cell = (text, width) => {
  const s = String(text);
  return s.length > width ? `${s.slice(0, width - 1)}…` : s.padEnd(width);
};
/** The goals found in each repository, as a plain text table. */
export function goalsTable(rows) {
  const columns = [
    ['Repository', 22, (r) => r.name],
    [
      'Goals',
      48,
      (r) =>
        r.error
          ? `error: ${r.error}`
          : r.goals.map((g) => `${g.title} (${g.value} ${g.unit})`.replace(' )', ')')).join('; ') ||
            '-',
    ],
    [
      'Left out',
      40,
      (r) => (r.dropped ?? []).map((d) => `${d.title}: ${d.reason}`).join('; ') || '-',
    ],
    ['Problems', 30, (r) => (r.problems ?? []).map((p) => p.message).join('; ') || '-'],
    [
      'Seconds',
      7,
      (r) => (r.seconds === null || r.seconds === undefined ? '-' : String(r.seconds)),
    ],
  ];
  const line = (values) =>
    values
      .map((v, i) => cell(v, columns[i][1]))
      .join('  ')
      .trimEnd();
  return [
    line(columns.map((c) => c[0])),
    line(columns.map((c) => '-'.repeat(c[1]))),
    ...rows.map((r) => line(columns.map((c) => c[2](r)))),
  ].join('\n');
}

/**
 * The milestones of `mypi try` from its output lines, each `{ms, text}` (ms since the start):
 * when it began measuring, when the goals were shown, the run's name, and the first kept change.
 */
export function milestones(lines) {
  const at = (pattern) => lines.find((l) => pattern.test(l.text))?.ms ?? null;
  const started = lines.map((l) => /^(?:Started|Resumed) "([^"]+)"/.exec(l.text)).find(Boolean);
  return {
    measuring: at(/^Measuring goals/),
    goals: at(/^Found (\d+ goals?|no goal)/),
    run: started ? started[1] : null,
    kept: at(/^Kept a change/),
  };
}

/** Minutes with one decimal, or null. */
export const minutes = (ms) =>
  ms === null || ms === undefined ? null : Math.round(ms / 6000) / 10;
