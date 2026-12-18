// Pure helpers for evals/first-run/run.mjs: reading the repository list, a repository's usual
// install, the table of goals found, and the milestones of a first run. Tested by
// tests/repository/first-run.test.mjs; nothing here starts a process.
import { basename } from 'node:path';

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
      'python3 -m venv .venv',
      ...files
        .filter((f) => /^(dev-)?requirements[\w-]*\.txt$/.test(f))
        .sort()
        .map((f) => `${pip} -r ${f}`),
      ...(has('pyproject.toml') || has('setup.py')
        ? [`${pip} -e '.[test]' || ${pip} -e '.[dev]' || ${pip} -e .`]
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
