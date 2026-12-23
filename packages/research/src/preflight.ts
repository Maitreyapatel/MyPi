import { existsSync, lstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, relative, resolve } from 'node:path';
import type { ReviewItem } from '@mypi/shared';
import { git, removeWorktree, trackedFiles } from './git.js';
import { removeFolder, topText, writeInside } from './inside.js';
import { copySupport, freshWorktree, runSetup, SetupFailure, tail } from './lanes.js';
import { measure } from './metric.js';
import { behindLink, runIsolated, topLinks, type SandboxConfig } from './sandbox.js';
import { globMatcher, type Spec } from './spec.js';

/**
 * Checks before a run spends anything: are the files its commands need in the run's copies, and
 * does setup, the metric and the check work there? Failures come back as a plain cause and a fix.
 */
export type Cause =
  | 'setup-refused'
  | 'no-number'
  | 'missing-file'
  | 'missing-tool'
  | 'old-tool'
  | 'timeout'
  | 'network-off'
  | 'busy'
  | 'read-only'
  | 'exit';
export interface Problem {
  step: 'setup' | 'metric' | 'check';
  cause: Cause;
  message: string;
  fix: string;
  /** The last lines of what the command printed. */
  tail: string;
}
const what = { setup: 'setup command', metric: 'metric command', check: 'check command' };
const minutes = (ms: number) =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`;
/** A path as the person wrote it in the repository, not inside MyPi's copy. */
const inRepo = (file: string) => file.replace(/^.*\/worktrees\/[^/]+\/l\d+\//, '');

/** Why a setup, metric or check command failed, in plain words, with what to change. */
export function classifyFailure(
  step: Problem['step'],
  result: { code?: number | null; output: string; timedOut?: boolean; error?: string | null },
  spec: Spec,
  /** The repository or a copy of it, to name the command that builds a missing build output. */
  repo?: string,
): Problem {
  const out = result.output;
  const base = { step, tail: tail(out) };
  const problem = (cause: Cause, message: string, fix: string): Problem => ({
    ...base,
    cause,
    message,
    fix,
  });
  if (result.timedOut || /timed out/.test(result.error ?? ''))
    return problem(
      'timeout',
      `The ${what[step]} took longer than its time limit.`,
      step === 'setup'
        ? 'Setup gets 30 minutes in each copy: make it faster, or prepare the slow part once.'
        : 'Raise `metric timeout:` under # Budget, or make it faster.',
    );
  if (result.code === 75 || /unavailable \(exit 75\)/.test(result.error ?? ''))
    return problem(
      'busy',
      'The metric said “try later” every time (exit 75).',
      'Check the service it calls, then resume the run.',
    );
  const tool =
    /(?:^|\n)(?:[\w/.-]+: )?(?:line \d+: )?([\w./+-]+): (?:command )?not found/.exec(out)?.[1] ??
    /spawn ([\w./+-]+) ENOENT/.exec(out)?.[1];
  if (result.code === 127 || tool)
    return problem(
      'missing-tool',
      `\`${tool ?? 'A program'}\` was not found inside the run's sandbox.`,
      'Add the folder it lives in under `path:` in # Scope, or install it in the setup command.',
    );
  const file =
    /Cannot find module '([^']+)'/.exec(out)?.[1] ??
    /can't open file '([^']+)'/.exec(out)?.[1] ??
    /No such file or directory: '([^']+)'/.exec(out)?.[1] ??
    /ENOENT: no such file or directory, \w+ '([^']+)'/.exec(out)?.[1];
  // A script that is fine in your shell but a syntax error here: the sandbox found an older
  // interpreter (it hides the home folder, where version managers keep theirs).
  const command =
    step === 'setup' ? spec.setup : step === 'check' ? spec.check : spec.metric.command;
  const program = /^\s*(?:\w+=\S+\s+)*([\w./-]+)/
    .exec(command ?? '')?.[1]
    ?.split('/')
    .pop();
  if (
    program &&
    /^(node|python3?|ruby|deno|bun|perl)$/.test(program) &&
    /SyntaxError|Cannot use import statement|requires Node|Unsupported engine/.test(out)
  )
    return problem(
      'old-tool',
      `\`${program}\` in the run's sandbox could not run the script; it may be older than the one in your shell.`,
      `List the folder of the right \`${program}\` under \`path:\` in # Scope (the sandbox hides your home folder).`,
    );
  // Relative to the copy it ran in (a run's lane, or the setup chat's check copy).
  const shown = file && repo && file.startsWith(`${repo}/`) ? file.slice(repo.length + 1) : file;
  if (shown)
    return problem(
      'missing-file',
      `\`${inRepo(shown)}\` is missing in the run's copy of the repository.`,
      buildFix(inRepo(shown), spec, repo) ??
        `Commit it, or keep it in \`.mypi/research/${spec.name}/\` (copied into every copy). Files git ignores are not copied.`,
    );
  if (
    !spec.scope.network &&
    /ENOTFOUND|EAI_AGAIN|getaddrinfo|Could not resolve host|name resolution|[Nn]etwork is unreachable/.test(
      out,
    )
  )
    return problem(
      'network-off',
      'It needs the network, which is off for this run.',
      'Set `network: on` under # Scope, or download what it needs in the setup command.',
    );
  if (/Read-only file system|EROFS/.test(out))
    return problem(
      'read-only',
      'It tried to write to a read-only place.',
      'Write outputs inside the copy; read-only files and `data:` folders cannot change.',
    );
  if (step === 'setup' && /\bremotes?\b|\borigin\b/i.test(out))
    return problem(
      'setup-refused',
      "The setup command refused to run in the run's copy. Run copies are git worktrees of your repository: they share its remotes and git config.",
      'Change the setup so it works in a worktree, for example without needing a separate clone.',
    );
  if (step === 'metric' && /could not find the metric/.test(result.error ?? ''))
    return problem(
      'no-number',
      `The metric printed no number (it reads \`${parseLabel(spec)}\`).`,
      'It must print its number on every run. If the service it calls is busy, exit with code 75: MyPi waits and tries again.',
    );
  const code = result.code ?? /exited (\d+)/.exec(result.error ?? '')?.[1];
  return problem(
    'exit',
    `The ${what[step]} exited with code ${code ?? '?'}.`,
    'The last lines it printed are below; fix the cause, then try again.',
  );
}
/** Folders that usually hold build output: git ignores them, so run copies start without them. */
const BUILT = /(?:^|\/)(?:dist|build|out|target|\.next|\.nuxt|\.svelte-kit|_build)\//;
const readPackage = (repo: string): { scripts?: Record<string, unknown> } | null => {
  try {
    return JSON.parse(topText(repo, 'package.json')) as { scripts?: Record<string, unknown> };
  } catch {
    return null;
  }
};
export type NodeRunner = 'pnpm' | 'yarn' | 'bun' | 'npm';
/** The package manager a Node repository uses, from its lockfile: npm when it has none. */
export function nodeRunner(repo: string): NodeRunner {
  const has = (name: string) => existsSync(join(repo, name));
  if (has('pnpm-lock.yaml')) return 'pnpm';
  if (has('yarn.lock')) return 'yarn';
  if (has('bun.lock') || has('bun.lockb')) return 'bun';
  return 'npm';
}
/** The command that runs a package.json script: `pnpm build`, `bun run build`, `npm test`. */
export const runScript = (runner: NodeRunner, script: string) =>
  runner === 'npm'
    ? script === 'test'
      ? 'npm test'
      : `npm run ${script}`
    : runner === 'bun'
      ? `bun run ${script}`
      : `${runner} ${script}`;
/** The command that builds this repository, read from its own files, or null. */
export function buildCommand(repo: string, file = ''): string | null {
  const has = (name: string) => existsSync(join(repo, name));
  if (readPackage(repo)?.scripts?.build) return runScript(nodeRunner(repo), 'build');
  if (has('Cargo.toml'))
    return /(?:^|\/)target\/debug\//.test(file) ? 'cargo build' : 'cargo build --release';
  return /^build:/m.test(topText(repo, 'Makefile')) ? 'make build' : null;
}
/** What to do about a missing file that looks like a build output, or null for any other file. */
function buildFix(file: string, spec: Spec, repo?: string): string | null {
  if (!BUILT.test(file) || file.startsWith('.mypi/')) return null;
  const command = repo ? buildCommand(repo, file) : null;
  if (spec.setup)
    return command
      ? `It looks like a build output that setup did not make. Add the build to the setup command, for example \`&& ${command}\`.`
      : 'It looks like a build output that setup did not make. Add the build to the setup command.';
  return command
    ? `It looks like a build output. Add \`command: ${command}\` under # Setup to build it in each copy.`
    : 'It looks like a build output. Add a setup command under # Setup that builds it in each copy.';
}
function parseLabel(spec: Spec): string {
  const p = spec.metric.parse;
  return p.kind === 'json' ? `json:${p.path}` : p.kind === 'regex' ? `regex:${p.pattern}` : p.kind;
}
/** Nothing the agents may edit exists: every change would be rejected. */
export const noEditable = (spec: Spec): Problem => ({
  step: 'setup',
  cause: 'exit',
  message: `No committed file matches \`editable: ${spec.scope.editable.join(', ')}\`, so every change would be rejected.`,
  fix: 'Fix the pattern under # Scope (paths relative to the repository root, `**` for any folders).',
  tail: '',
});
/** One problem as a sentence block for a failed run's error, the setup agent and the report. */
export const describeProblem = (p: Problem) =>
  `${p.message} ${p.fix}${p.tail ? `\nIt printed:\n${p.tail}` : ''}`;

const SCRIPT = /\.(?:c?m?js|tsx?|py|sh|bash|rb|pl|r|jl|lua|php|json|ya?ml|toml|csv|txt)$/i;
/** Words in a command that name files (scripts, data, folders), not flags or programs on PATH. */
export function commandFiles(command: string): string[] {
  const words = command
    .split(/[\s;&|()<>`"'=]+/)
    .filter((w) => w && !w.startsWith('-') && !w.startsWith('$') && !w.includes('://'));
  return [
    ...new Set(words.filter((w) => /^[\w.~/@+-]+$/.test(w) && (w.includes('/') || SCRIPT.test(w)))),
  ];
}
/**
 * Files the commands name that the run's copies won't have: not committed, ignored by git, or in
 * the home folder the sandbox hides. MyPi's copies hold committed files, node_modules folders and
 * top-level links, plus `.mypi/research/<name>/`.
 */
export async function staticChecks(
  repo: string,
  spec: Spec,
  /**
   * `commit` (0.35): the run starts from that one, whatever is checked out. `inputs`: where the run
   * has its helper files, when they are no longer (or never were) in the repository. `foreign`: a
   * teammate's request, which has no spec of the person's to change.
   */
  options: {
    sandboxed: boolean;
    commit?: string | null;
    inputs?: string;
    foreign?: boolean;
  } = { sandboxed: true },
): Promise<ReviewItem[]> {
  const items: ReviewItem[] = [];
  const add = (severity: ReviewItem['severity'], text: string) =>
    items.push({ severity, text, source: 'preflight' });
  // A file git ignores may come from setup (a build); one that is merely not committed rarely does.
  const unlessSetup = spec.setup ? ', unless setup makes it' : '';
  const allowed = [...spec.scope.data, ...spec.scope.path].map((p) => resolve(repo, p));
  const commands = [spec.setup, spec.metric.command, spec.check].filter(
    (c): c is string => typeof c === 'string' && c.length > 0,
  );
  const home = homedir();
  for (const glob of await unmatchedEditable(repo, spec, options.commit))
    add(
      'high',
      `No committed file matches \`editable: ${glob}\`, so agents can only add new files there.`,
    );
  for (const word of new Set(commands.flatMap(commandFiles))) {
    const full = word.startsWith('~/') ? join(home, word.slice(2)) : resolve(repo, word);
    const rel = relative(repo, full);
    if (isAbsolute(rel) || rel.startsWith('..')) {
      if (
        options.sandboxed &&
        full.startsWith(`${home}/`) &&
        !allowed.some((a) => full.startsWith(a))
      )
        add(
          'medium',
          `\`${word}\` is in your home folder, which the run's sandbox hides. Add its folder under \`data:\` in # Scope.`,
        );
      else if (!existsSync(full)) add('low', `\`${word}\` does not exist.`);
      continue;
    }
    const path = normalize(rel);
    const top = path.split('/')[0]!;
    if (path.startsWith(`.mypi/research/${spec.name}/`)) {
      const kept = options.inputs && join(options.inputs, path);
      if (!existsSync(full) && !(kept && existsSync(kept)))
        add('medium', `\`${path}\` does not exist.`);
      continue;
    }
    if (top === 'node_modules' || path.split('/').includes('node_modules')) continue;
    if (existsSync(join(repo, top)) && lstatSync(join(repo, top)).isSymbolicLink()) continue;
    const tracked = await (
      options.commit
        ? git(repo, 'ls-tree', '--name-only', options.commit, '--', path)
        : git(repo, 'ls-files', '--', path)
    ).catch(() => '');
    if (tracked) continue;
    if (!existsSync(full)) {
      if (!spec.setup) add('low', `\`${path}\` does not exist in the repository.`);
      continue;
    }
    const ignored = await git(repo, 'check-ignore', '-q', '--', path)
      .then(() => true)
      .catch(() => false);
    const built = ignored && !spec.setup ? buildFix(path, spec, repo) : null;
    add(
      ignored && spec.setup ? 'low' : 'medium',
      `\`${path}\` is ${ignored ? 'ignored by git' : 'not committed'}, so the run's copies won't have it${ignored ? unlessSetup : ''}. ${built ?? `Commit it, or keep it in \`.mypi/research/${spec.name}/\`.`}`,
    );
  }
  for (const entry of spec.scope.path)
    if (!isAbsolute(entry) && !existsSync(join(repo, entry)) && !spec.setup)
      add('low', `\`path: ${entry}\` does not exist in the repository.`);
    else if (isAbsolute(entry) && !existsSync(entry))
      add('low', `\`path: ${entry}\` does not exist.`);
  if (options.sandboxed)
    for (const name of topLinks(repo).tracked) {
      const target = behindLink(repo, name);
      if (target && !allowed.some((folder) => `${target}/`.startsWith(`${folder}/`)))
        add(
          'medium',
          `\`${name}\` is a link in the project, so the run does not open it.${options.foreign ? '' : ' Name the folder under `data:`.'}`,
        );
    }
  return items;
}

/** Editable patterns that match no committed file (a typo, or nothing agents could change). */
export async function unmatchedEditable(
  repo: string,
  spec: Pick<Spec, 'scope'>,
  commit?: string | null,
): Promise<string[]> {
  const tracked = commit
    ? await trackedFiles(repo, commit).catch(() => [])
    : (await git(repo, 'ls-files').catch(() => '')).split('\n').filter(Boolean);
  return spec.scope.editable.filter((glob) => !tracked.some(globMatcher([glob])));
}
export interface CopyCheck {
  ok: boolean;
  problems: Problem[];
  /** Files the commands need that the copies won't have (from staticChecks). */
  notes: ReviewItem[];
  /** The metric's value on the unchanged code, if it ran here. */
  value: number | null;
  /** One line for the person: "Checked: setup 41 s, metric 12 (9 s), check passed." */
  line: string;
}
/**
 * Make a copy of the repository the way a run does, then run setup, the metric once and the check
 * once in the run's sandbox. A metric slower than `capMs` is left for the run's own start.
 */
export async function checkCopy(options: {
  repo: string;
  spec: Spec;
  path: string;
  sandbox: (copy: string) => SandboxConfig;
  logDir: string;
  signal?: AbortSignal;
  /** Longest metric or check run to wait for here (the setup chat's turn is limited). */
  capMs?: number;
  /** Longest setup to wait for here. */
  setupCapMs?: number;
  /** Files not in the repository yet (the setup chat attaches them), written into the copy. */
  files?: { path: string; content: string }[];
}): Promise<CopyCheck> {
  const { repo, spec, path } = options;
  const signal = options.signal ?? new AbortController().signal;
  const cap = Math.min(options.capMs ?? 5 * 60_000, spec.budget.metricTimeoutMs);
  const notes = await staticChecks(repo, spec, {
    sandboxed: options.sandbox(path).isolation === 'bwrap',
  });
  const problems: Problem[] = [];
  const editable = spec.scope.editable;
  if (
    spec.kind !== 'explore' &&
    editable.length &&
    (await unmatchedEditable(repo, spec)).length === editable.length
  )
    problems.push(noEditable(spec));
  const said: string[] = [];
  let value: number | null = null;
  try {
    const head = await git(repo, 'rev-parse', 'HEAD');
    await freshWorktree(repo, path, head);
    await copySupport(repo, path, spec.name);
    for (const file of options.files ?? []) {
      const target = relative(path, resolve(path, file.path));
      if (!target || target.startsWith('..')) continue;
      await writeInside(path, target, file.content, { whose: 'copy' });
    }
    const sandbox = options.sandbox(path);
    const ro = globMatcher(spec.scope.readOnly);
    const tracked = (await git(path, 'ls-files')).split('\n').filter(Boolean);
    sandbox.readOnly = tracked.filter((f) => ro(f)).map((f) => join(path, f));
    if (spec.setup) {
      const started = Date.now();
      const setupCap = options.setupCapMs ?? 30 * 60_000;
      try {
        await mkdir(options.logDir, { recursive: true });
        await runSetup(
          spec,
          sandbox,
          join(options.logDir, 'check-setup.log'),
          signal,
          'a copy',
          setupCap,
        );
        said.push(`setup ${minutes(Date.now() - started)}`);
      } catch (error) {
        if (!(error instanceof SetupFailure)) throw error;
        if (error.result.timedOut && setupCap < 30 * 60_000)
          return {
            ok: true,
            problems,
            notes,
            value,
            line: `Checked in a copy: setup still running after ${minutes(setupCap)} (checked when the run starts).`,
          };
        problems.push(
          classifyFailure(
            'setup',
            {
              code: error.result.code,
              output: `${error.result.stdout}\n${error.result.stderr}`,
              timedOut: error.result.timedOut,
            },
            spec,
            path,
          ),
        );
        return { ok: false, problems, notes, value, line: 'Checked: setup failed.' };
      }
    }
    const once = {
      ...spec,
      metric: { ...spec.metric, repeat: 1 },
      budget: { ...spec.budget, metricTimeoutMs: cap },
    };
    const started = Date.now();
    const m = await measure(once, sandbox, signal, { waits: [] });
    if (m.ok) {
      value = m.mean;
      said.push(
        `metric ${Number((m.mean ?? 0).toPrecision(4))} (${minutes(Date.now() - started)})`,
      );
    } else if (m.timedOut && cap < spec.budget.metricTimeoutMs)
      said.push(`metric still running after ${minutes(cap)} (checked when the run starts)`);
    else
      problems.push(
        classifyFailure(
          'metric',
          { output: m.output, timedOut: m.timedOut, error: m.error },
          spec,
          path,
        ),
      );
    if (spec.check && !problems.length) {
      const check = await runIsolated(sandbox, spec.check, { timeout: cap, signal });
      if (check.code === 0) said.push('check passed');
      else if (check.timedOut && cap < spec.budget.metricTimeoutMs)
        said.push(`check still running after ${minutes(cap)}`);
      else
        problems.push(
          classifyFailure(
            'check',
            {
              code: check.code,
              output: `${check.stdout}\n${check.stderr}`,
              timedOut: check.timedOut,
            },
            spec,
            path,
          ),
        );
    }
  } finally {
    await removeWorktree(repo, path);
    await removeFolder(path);
  }
  const ok = problems.length === 0;
  return {
    ok,
    problems,
    notes,
    value,
    line: ok
      ? `Checked in a copy: ${said.join(', ') || 'nothing to run'}.`
      : `Checked in a copy: ${problems.map((p) => p.message).join(' ')}`,
  };
}
