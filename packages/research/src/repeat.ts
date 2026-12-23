import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evidence, EvidenceCheck, EvidenceRepeat } from '@mypi/shared';
import { checksIn, hidesResult } from './checks.js';
import { codeAt, commitOf, git, isAncestor } from './git.js';
import { COUNT_SCRIPT, OPS_SCRIPT, PYTEST_BENCH_SCRIPT, TIME_SCRIPT } from './goal-scripts.js';
import { writeInside } from './inside.js';
import { supportFolder } from './lanes.js';
import { measure, type MeasureOptions, type MetricRun } from './metric.js';
import { run } from './process.js';
import { confirm, confirmationPairs, incomplete, mean, pooledNoise } from './rigor.js';
import type { SandboxConfig } from './sandbox.js';
import { parseSpec, type Spec } from './spec.js';
import { closeCopy, openCopy, type WatchCopy } from './watches.js';

/**
 * A repeat on a second computer (0.33, STEP1 E7): a teammate measures a pull request's check on
 * its base and its head, in the sandbox, as the card's record names it. The command and the base
 * commit come from the record the server keeps, never from the pull request: a spec or a script
 * in the pull request changes nothing. The person's branch, index and working tree stay as they
 * are; the copies and the fetched ref go afterwards, also when the work is stopped half-way.
 */

export type RepeatVerdict = EvidenceRepeat['verdict'];
/** The check a repeat measures, as the card's record names it. */
export type RepeatCheck =
  /** A number, read by one of MyPi's own helper scripts, on the base and the head in pairs. */
  | {
      kind: 'numbers';
      command: string;
      metric: string;
      direction: 'minimize' | 'maximize';
      reader: Reader;
    }
  /** A check that passes or fails, such as a test command: run once on the head. */
  | { kind: 'pass'; command: string };
interface Reader {
  script: string;
  content: string;
}

/** Why a card's check cannot be repeated, each in one sentence. */
export const REPEAT_WORDS = {
  noCheck: 'The card has no check MyPi can repeat.',
  ownTest:
    'The card’s check is a small test that only its author’s computer has, so it cannot be repeated.',
  noReader: 'MyPi cannot tell from the card how its check reads a number, so it cannot repeat it.',
  older: 'The card covers an older commit. Ask its author to refresh it.',
  noCode: 'The card does not say which code its check saw, so MyPi cannot repeat it.',
  noBase: "MyPi cannot find the card's base commit here. Run git fetch, then try again.",
  notAncestor: "The card's base commit is not in the pull request's history.",
} as const;

/**
 * The numbers MyPi's own goals measure, by the metric's name, and the helper that reads each
 * (`goal-scripts.ts`). A card holds the command without its helper, so the name says which one.
 * Any other metric is read in a way the card does not say: it is not repeated.
 */
const READERS: Record<string, Reader> = {
  'test seconds': { script: 'time.mjs', content: TIME_SCRIPT },
  'bench seconds': { script: 'time.mjs', content: TIME_SCRIPT },
  'bench ops/sec': { script: 'ops.mjs', content: OPS_SCRIPT },
  'lint problems': { script: 'count.mjs', content: COUNT_SCRIPT },
  'bench ms': { script: 'bench.mjs', content: PYTEST_BENCH_SCRIPT },
};
const readerOf = (metric: string | null) => {
  const name = metric?.toLowerCase().replace(/[_-]+/g, ' ').trim();
  // A record's own name: `constructor` is no reader (0.33).
  return name && Object.hasOwn(READERS, name) ? READERS[name] : undefined;
};

/**
 * The check to repeat, from the card's record alone, or why there is none.
 * - A run: its own check. A number is repeated when one of MyPi's helpers reads it. A Build's
 *   acceptance command passes or fails: its end check measured no pairs, and gave a result.
 * - A session: the newest check with a known result, one that passed after the last edit first.
 *   Only its own words run (`pnpm test` of `pnpm test && git push`). A session whose checks are
 *   all unknown has nothing to repeat.
 */
export function repeatableCheck(e: Evidence): RepeatCheck | { refused: string } {
  if (e.source === 'run') {
    const check = e.checks[0];
    const m = e.measure;
    if (!check || !m) return { refused: REPEAT_WORDS.noCheck };
    // A teammate's request (0.35): its own test is in no commit, so here it would fail for being absent.
    if (/^request-[0-9a-f]{6}$/.test(e.ref) && check.command.includes(`${supportFolder(e.ref)}/`))
      return { refused: REPEAT_WORDS.ownTest };
    const reader = readerOf(m.metric);
    if (reader && m.direction && m.metric)
      return {
        kind: 'numbers',
        command: check.command,
        metric: m.metric,
        direction: m.direction,
        reader,
      };
    if (!m.pairs && check.result !== 'unknown') return { kind: 'pass', command: check.command };
    return { refused: REPEAT_WORDS.noReader };
  }
  // A session's check is its whole line (0.33): only the check's own words run again, never what
  // stood around it (`git push` in `pnpm test && git push`).
  const known = e.checks.filter((c) => c.result !== 'unknown');
  const order = [
    ...known.filter((c) => c.afterLastEdit && c.result === 'passed'),
    ...known.filter((c) => c.afterLastEdit),
    ...known,
  ];
  for (const check of order) {
    const command = ownWords(check);
    if (command) return { kind: 'pass', command };
  }
  return { refused: REPEAT_WORDS.noCheck };
}
/**
 * A check's own words in its line, read again; null when the line says nothing of it (it may not
 * have run, or ran elsewhere). A repository's own command (`./tools/verify`) is known only by
 * its goals: it counts when it is alone on its line.
 */
function ownWords(c: EvidenceCheck): string | null {
  const found = checksIn(c.command);
  const mine = found.filter((one) => one.kind === c.kind).at(-1);
  if (mine) return mine.tells === 'nothing' ? null : mine.command;
  const alone = !/[;&|\n]/.test(c.command) && !hidesResult(c.command);
  return alone && found.every((one) => one.tells === 'both') ? c.command.trim() : null;
}

/**
 * Whether the fetched head is the code the card covers: its commit, or for a card with no commit
 * (work not committed when the check ran) the same changed files with the same content.
 * Null when it is; else the sentence that says why not.
 */
export async function coversHead(repo: string, e: Evidence, head: string): Promise<string | null> {
  const covered = e.covers.commit?.toLowerCase();
  if (covered) return covered === head.toLowerCase() ? null : REPEAT_WORDS.older;
  if (!e.base || e.covers.total > e.covers.files.length) return REPEAT_WORDS.noCode;
  const base = await commitOf(repo, e.base);
  if (!base) return REPEAT_WORDS.noBase;
  const now = await codeAt(repo, head, base, e.covers.files.length + 1);
  const key = (files: { path: string; id: string }[]) =>
    JSON.stringify([...files].sort((a, b) => a.path.localeCompare(b.path)));
  return now.total === e.covers.total && key(now.files) === key(e.covers.files)
    ? null
    : REPEAT_WORDS.older;
}
/** The record's base commit, here and in the head's history; else the sentence that says why not. */
export async function repeatBase(
  repo: string,
  e: Evidence,
  head: string,
): Promise<{ base: string } | { refused: string }> {
  const base = e.base ? await commitOf(repo, e.base) : null;
  if (!base) return { refused: REPEAT_WORDS.noBase };
  if (!(await isAncestor(repo, base, head))) return { refused: REPEAT_WORDS.notAncestor };
  return { base };
}

// ─── Fetching ───────────────────────────────────────────────────────────────────────────────────

/** MyPi's own ref for one repeat: never a branch, and gone afterwards. */
export const repeatRef = (id: string) => `refs/mypi/repeat/${id}`;
/**
 * Fetch pull request `pr` from `remote` into `ref`, with the person's own git access: their
 * credentials and their SSH agent, here and never in the sandbox. It moves no branch, and leaves
 * `FETCH_HEAD` as it was. Throws a sentence when git cannot.
 */
export async function fetchPull(
  repo: string,
  remote: string,
  pr: number,
  ref: string,
  signal: AbortSignal,
): Promise<string> {
  const fetchHead = await git(repo, 'rev-parse', '--git-path', 'FETCH_HEAD');
  const path = fetchHead.startsWith('/') ? fetchHead : join(repo, fetchHead);
  const before = existsSync(path) ? await readFile(path) : null;
  try {
    const fetched = await run(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'gc.auto=0',
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-recurse-submodules',
        remote,
        `+refs/pull/${pr}/head:${ref}`,
      ],
      {
        cwd: repo,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        timeout: 10 * 60_000,
        signal,
      },
    );
    if (signal.aborted) throw new RepeatStopped();
    if (fetched.code !== 0) {
      const said = (fetched.stderr || fetched.stdout).trim().split('\n').at(-1) ?? '';
      throw new Error(
        `MyPi could not fetch pull request ${pr} from ${remote}${said ? `: ${said}` : '.'}`,
      );
    }
  } finally {
    if (before) await writeFile(path, before);
    else await rm(path, { force: true });
  }
  const head = await commitOf(repo, ref);
  if (!head) throw new Error(`MyPi could not fetch pull request ${pr} from ${remote}.`);
  return head;
}
/** Take MyPi's ref away again. */
export async function dropRef(repo: string, ref: string) {
  await git(repo, 'update-ref', '-d', ref).catch(() => undefined);
}

// ─── Measuring ──────────────────────────────────────────────────────────────────────────────────

/** The person stopped the repeat (Ctrl-C): nothing is sent. */
export class RepeatStopped extends Error {
  constructor() {
    super('The repeat was stopped.');
    this.name = 'RepeatStopped';
  }
}
/**
 * A run's own limits, from a spec's defaults: each command's time, and the hours that decide how
 * many pairs a run's end check measures (`confirmationPairs`, 3 to 8, in at most 2 hours).
 */
const DEFAULTS = parseSpec(
  '# Goal\nRepeat a check.\n\n# Metric\ncommand: true\ndirection: minimize\n\n# Scope\neditable: src/**\n',
);
/** The most pairs, and the most time all pairs may take, as a run's end check. */
export const REPEAT_LIMITS = {
  pairs: confirmationPairs(DEFAULTS.budget.hours, 1),
  ms: 7_200_000,
  commandMs: DEFAULTS.budget.metricTimeoutMs,
};
const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;
/**
 * The spec a repeat measures with: the record's command, and for a number MyPi's own helper,
 * with no setup, no network and nothing read from the pull request.
 */
function repeatSpec(check: RepeatCheck, helper: string | null): Spec {
  const numbers = check.kind === 'numbers';
  return {
    ...DEFAULTS,
    name: 'repeat',
    kind: numbers ? 'optimize' : 'build',
    goal: 'Repeat the check of a pull request.',
    metric: {
      ...DEFAULTS.metric,
      // The helper gets the whole command as one word, as a goal's spec quotes it.
      command: numbers && helper ? `node ${helper} -- ${quote(check.command)}` : check.command,
      parse: numbers ? { kind: 'last-number' } : { kind: 'exit-code' },
      name: numbers ? check.metric : 'passes',
      direction: numbers ? check.direction : 'maximize',
      repeat: 1,
      minImprovement: { value: 0, percent: false },
    },
    check: null,
    scope: { editable: [], readOnly: [], data: [], path: [], network: false },
    setup: null,
    budget: { ...DEFAULTS.budget, metricTimeoutMs: REPEAT_LIMITS.commandMs },
  };
}
/** Where a helper goes in a copy: a folder made fresh there, so no file of the pull request is used. */
async function placeHelper(copy: WatchCopy, reader: Reader, id: string): Promise<string> {
  const folder = `.mypi-repeat-${id}`;
  // Not recursive: it fails if the pull request holds anything of that name.
  await mkdir(join(copy.path, folder));
  await writeInside(copy.path, join(folder, reader.script), reader.content, {
    whose: 'copy',
    mode: 0o444,
  });
  copy.sandbox.readOnly.push(join(copy.path, folder, reader.script));
  return `${folder}/${reader.script}`;
}

export interface RepeatOptions {
  /** The person's repository. */
  repo: string;
  base: string;
  head: string;
  check: RepeatCheck;
  /** Pairs for a number: the end check's count unless given; at most `REPEAT_LIMITS.pairs`. */
  pairs?: number | undefined;
  /** MyPi's folder for this repeat: its copies and their cache. */
  dir: string;
  /** A name for this repeat's copies and helper. */
  id: string;
  /** The sandbox of a copy. The caller decides it; a repeat runs only in one. */
  sandbox: (copy: string) => SandboxConfig;
  signal: AbortSignal;
  /** Each measurement as it ends: base or head, and its value. */
  onRun?: (side: 'base' | 'head', run: MetricRun) => void;
  /** When the pairs are known (a number, after the first pair). */
  onPlan?: (pairs: number) => void;
  retry?: Pick<MeasureOptions, 'waits' | 'retryMs'>;
  /** The most time the pairs may take. */
  limitMs?: number;
  now?: () => number;
}
export interface RepeatResult {
  verdict: RepeatVerdict;
  /** The means on the base and the head, and the spread of one measurement. */
  base: number | null;
  head: number | null;
  noise: number | null;
  pairs: [number, number][];
  /** The result in the words a run's report uses. */
  line: string;
  /** What stopped it early, when it did. */
  error: string | null;
}
/**
 * The spread of one measurement: the base's and the head's runs around their own means, pooled
 * as a run pools its baseline runs. Null with fewer than two pairs.
 */
export const repeatNoise = (pairs: [number, number][]): number | null =>
  pairs.length < 2 ? null : pooledNoise([pairs.map((p) => p[0]), pairs.map((p) => p[1])]).sd;
/**
 * Measure the card's check: a number on the base and the head in pairs, base and head taking
 * turns first, then `confirm` for the verdict; a check that passes or fails once on the head.
 * The copies are removed when it ends, also when it fails or is stopped. Throws `RepeatStopped`
 * when the signal stops it.
 */
export async function measureRepeat(o: RepeatOptions): Promise<RepeatResult> {
  const now = o.now ?? Date.now;
  const cache = join(o.dir, 'cache');
  const opened: string[] = [];
  const open = async (side: 'base' | 'head', spec: Spec) => {
    const path = join(o.dir, side);
    opened.push(path);
    return openCopy({
      repo: o.repo,
      name: 'repeat',
      commit: side === 'base' ? o.base : o.head,
      path,
      spec,
      // A pull request's commit: no link of it followed, and no network.
      foreign: true,
      sandbox: (copy) => ({
        ...o.sandbox(copy),
        cache,
        network: false,
        links: false,
        foreign: true,
      }),
      logDir: join(o.dir, 'logs'),
      signal: o.signal,
    });
  };
  const options = (side: 'base' | 'head'): MeasureOptions => ({
    ...o.retry,
    // As a run's end check: a failed measurement is tried once more (it gives no more access).
    trusted: true,
    onRun: (r) => o.onRun?.(side, r),
  });
  const stopped = () => {
    if (o.signal.aborted) throw new RepeatStopped();
  };
  try {
    const { check } = o;
    if (check.kind === 'pass') {
      const spec = repeatSpec(check, null);
      const copy = await open('head', spec);
      stopped();
      const m = await measure(spec, copy.sandbox, o.signal, options('head'));
      stopped();
      if (!m.ok)
        return {
          verdict: 'incomplete',
          base: null,
          head: null,
          noise: null,
          pairs: [],
          line: `The check did not finish: ${m.error ?? 'no result'}.`,
          error: m.error ?? 'no result',
        };
      return m.passed
        ? { ...empty, verdict: 'passed', line: 'The check passed on the head.' }
        : { ...empty, verdict: 'failed', line: 'The check failed on the head.' };
    }
    const placeholder = repeatSpec(check, null);
    const copies = {
      base: await open('base', placeholder),
      head: await open('head', placeholder),
    };
    stopped();
    const helper = await placeHelper(copies.base, check.reader, o.id);
    await placeHelper(copies.head, check.reader, o.id);
    const spec = repeatSpec(check, helper);
    const started = now();
    const limit = o.limitMs ?? REPEAT_LIMITS.ms;
    const pairs: [number, number][] = [];
    let planned = Math.min(o.pairs ?? REPEAT_LIMITS.pairs, REPEAT_LIMITS.pairs);
    const runMs: number[] = [];
    const stopEarly = (error: string) => {
      const c = incomplete(pairs, planned, error, check.direction, 0);
      return { ...result(pairs, 'incomplete'), line: c.line, error };
    };
    for (let i = 0; i < planned; i++) {
      if (i > 0 && now() - started > limit)
        return stopEarly(`the pairs took longer than ${Math.round(limit / 60_000)} minutes`);
      const order: ('base' | 'head')[] = i % 2 ? ['head', 'base'] : ['base', 'head'];
      const values: Partial<Record<'base' | 'head', number>> = {};
      for (const side of order) {
        const at = now();
        const m = await measure(spec, copies[side].sandbox, o.signal, options(side));
        stopped();
        if (!m.ok || m.mean === null)
          return stopEarly(`the check failed: ${m.error ?? 'no value'}`);
        values[side] = m.mean;
        runMs.push(now() - at);
      }
      pairs.push([values.base!, values.head!]);
      // As a run's end check: as many pairs as fit, by how long one takes.
      if (i === 0 && o.pairs === undefined) {
        planned = confirmationPairs(DEFAULTS.budget.hours, mean(runMs));
        o.onPlan?.(planned);
      }
    }
    const c = confirm(pairs, check.direction, 0);
    return { ...result(pairs, c.verdict as RepeatVerdict), line: c.line, error: null };
  } finally {
    for (const path of opened) await closeCopy(o.repo, path);
    await git(o.repo, 'worktree', 'prune').catch(() => undefined);
    await rm(o.dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
const empty = { base: null, head: null, noise: null, pairs: [], error: null };
function result(pairs: [number, number][], verdict: RepeatVerdict) {
  return {
    verdict,
    base: pairs.length ? mean(pairs.map((p) => p[0])) : null,
    head: pairs.length ? mean(pairs.map((p) => p[1])) : null,
    noise: repeatNoise(pairs),
    pairs,
  };
}
