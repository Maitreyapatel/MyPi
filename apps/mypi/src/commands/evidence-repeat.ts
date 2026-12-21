import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeRemote, type EvidencePost } from '@mypi/memory';
import {
  bwrapAvailable,
  coversHead,
  dropRef,
  fetchPull,
  git,
  measureRepeat,
  REPEAT_LIMITS,
  repeatableCheck,
  repeatBase,
  repeatRef,
  RepeatStopped,
  sandboxSupported,
  type RepeatCheck,
  type RepeatResult,
} from '@mypi/research';
import { confirmedLine, readableNumber, serverText, showHidden, UserError } from '@mypi/shared';
import type { EvidenceChoice, RepeatCard, RepeatSent } from '@mypi/team';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, flag, out, type Flags } from '../output.js';
import { COMMAND } from '../version.js';
import { addressLine, ask, offLine, terminal } from './evidence.js';

/**
 * `mypi evidence repeat PR` (0.33, STEP1 E7): measure a pull request's check on its base and its
 * head, in the sandbox, and send the result for the card. It runs code from someone else's pull
 * request, so:
 * - only a person in a terminal starts it, and the background service only reads the card and
 *   sends the result (class `never` for remote use; no MCP tool);
 * - it runs only in the sandbox, with no network: without one it refuses, and nothing overrides it;
 * - the command and the base commit come from the card's record on the server, never from the
 *   pull request; it shows them and both commits, and asks before anything runs;
 * - the person's branch, index and working tree stay as they are, also after Ctrl-C.
 */

export interface RepeatRequest {
  cwd: string;
  pr: number;
  pairs?: number | undefined;
  /** Skip the question before it runs (scripts a person wrote). */
  yes: boolean;
}
export interface RepeatDeps {
  /** A call to the background service. */
  call: <T>(route: string, body: Record<string, unknown>) => Promise<T>;
  terminal: () => boolean;
  /** The sandbox this computer has for code from a pull request: bubblewrap, or null for none. */
  sandbox: () => 'bwrap' | null;
  /** A yes or no before anything runs. */
  confirm: (question: string) => Promise<boolean>;
  /** The one-time question for the project (T14). */
  answer: () => Promise<EvidencePost | null>;
  out: (line: string) => void;
  /** MyPi's folder for copies, and the folders a copy never sees. */
  scratch: string;
  protect: string[];
  /** Ctrl-C: stops the work; the copies and the fetched ref still go. */
  signal: AbortSignal;
  /** Wait before the one retry of a failed measurement (tests make it short). */
  retryMs?: number;
}
export interface RepeatDone {
  pr: number;
  command: string;
  base: string;
  head: string;
  result: RepeatResult;
  /** What became of it: null when nothing was measured, so nothing was sent. */
  sent: RepeatSent | null;
}

/** Why there is no sandbox here, and what to do: one sentence each. */
export function noSandbox(
  platform: NodeJS.Platform = process.platform,
  installed = existsSync('/usr/bin/bwrap'),
): UserError {
  return new UserError(
    'A repeat runs code from a pull request, and this computer has no sandbox for it.',
    !sandboxSupported(platform)
      ? 'MyPi has no sandbox on macOS. Repeat it on a Linux computer with bubblewrap.'
      : installed
        ? 'bubblewrap is installed but blocked here. See docs/user/troubleshooting.md, then try again.'
        : 'Install bubblewrap (`sudo apt install bubblewrap`), then try again.',
  );
}
/** Why nothing may be sent for this project, in one sentence; null when it may. */
function offWords(choice: Pick<EvidenceChoice, 'off' | 'choice'>): string | null {
  if (choice.off === null) return null;
  if (choice.off === 'no-server')
    return 'This project does not sync to a MyPi server, so it has no cards to repeat.';
  if (choice.off === 'no-repository')
    return 'This folder has no git remote, so it has no pull requests.';
  return offLine(choice) || 'Nothing is sent for this project.';
}
/** The remote of this clone that is the card's repository. */
async function remoteFor(repo: string, key: string | null): Promise<string> {
  const names = (await git(repo, 'remote').catch(() => '')).split('\n').filter(Boolean);
  for (const name of names) {
    const url = await git(repo, 'config', '--get', `remote.${name}.url`).catch(() => '');
    if (url && key && normalizeRemote(url) === key) return name;
  }
  throw new UserError(
    `No git remote here points at ${key ?? "the card's repository"}.`,
    'Run it in a clone of that repository.',
  );
}
const short = (commit: string) => commit.slice(0, 12);
const ms = (value: number) => `${Math.round(value / 60_000)} minutes`;

/** What the person reads before anything runs: the record's command, and both commits. */
export function plan(pr: number, check: RepeatCheck, base: string, head: string, pairs?: number) {
  return [
    `The card of pull request ${pr} names this check, on MyPi's server:`,
    // Written out: a control character could hide what runs (review 3, F5).
    `  ${showHidden(check.command)}`,
    `  base ${short(base)}  (where the change started)`,
    `  head ${short(head)}  (the pull request now)`,
    check.kind === 'numbers'
      ? `MyPi measures ${check.metric} on both, in turns, ${pairs ? `${pairs} pairs` : `up to ${REPEAT_LIMITS.pairs} pairs`}, for at most ${ms(REPEAT_LIMITS.ms)}.`
      : 'MyPi runs it once on the head: it passes or fails.',
    'It runs in the sandbox, with no network and none of your keys.',
  ];
}
/** The result in the words a run's report uses. */
function resultLines(check: RepeatCheck, r: RepeatResult): string[] {
  if (check.kind === 'pass') return [r.line];
  if (!r.pairs.length) return [`Nothing was measured: ${r.error ?? 'no value'}.`];
  return [
    `${check.metric}: ${confirmedLine({ line: r.line, pairs: r.pairs })}`,
    ...(r.noise !== null
      ? [`Noise: ±${readableNumber(r.noise)} between identical runs (${r.pairs.length} pairs).`]
      : []),
  ];
}
/** What became of the repeat on the server, in the person's words. */
function sentLines(pr: number, sent: RepeatSent | null, key: string | null): string[] {
  if (!sent) return ['Nothing was sent.'];
  switch (sent.state) {
    case 'posted':
      return [
        `Added to the card on pull request ${pr}.`,
        ...[addressLine(sent.url, key)].filter((line) => line !== null),
      ];
    case 'refused':
      return [`Nothing was sent: ${serverText(sent.message) || 'the server gave no reason.'}`];
    case 'held':
      return sent.why === 'question'
        ? [`Nothing was sent. Run \`${COMMAND} evidence choose ask\` to answer first.`]
        : [offWords({ off: sent.why, choice: null }) ?? 'Nothing was sent.'];
  }
}

/** A question the person answers, unless they stop first (Ctrl-C). */
function unlessStopped<T>(signal: AbortSignal, asked: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new RepeatStopped());
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    asked.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * The repeat itself. Every refusal throws a `UserError` with one sentence; `null` when the
 * person said no before it ran.
 */
export async function repeatPull(
  input: RepeatRequest,
  deps: RepeatDeps,
): Promise<RepeatDone | null> {
  const { pr } = input;
  if (!deps.terminal())
    throw new UserError(
      'Only you start a repeat, in a terminal.',
      `Run \`${COMMAND} evidence repeat ${pr}\` there.`,
    );
  // Before anything else: no sandbox, nothing runs.
  if (deps.sandbox() !== 'bwrap') throw noSandbox();
  const repo = await git(input.cwd, 'rev-parse', '--show-toplevel').catch(() => {
    throw new UserError('A repeat needs a clone of the repository.', 'Run it inside one.');
  });
  let asked = await deps.call<RepeatCard>('/evidence/card', { cwd: repo, pr });
  if (asked.choice.open) {
    // The one-time question, as `mypi evidence` asks it: a repeat sends only after an answer.
    const post = await unlessStopped(deps.signal, deps.answer());
    if (!post)
      throw new UserError(
        'Nothing was run.',
        `Run \`${COMMAND} evidence repeat ${pr}\` again to answer.`,
      );
    await deps.call<EvidenceChoice>('/evidence/choose', { cwd: repo, post });
    asked = await deps.call<RepeatCard>('/evidence/card', { cwd: repo, pr });
  }
  const off = offWords(asked.choice);
  if (off) throw new UserError(off);
  const card = asked.card;
  if (!card || card.state === 'none' || !card.evidence)
    throw new UserError(`Pull request ${pr} has no MyPi card here yet.`);
  // The server refuses it too; this says so before anything is measured.
  if (card.mine)
    throw new UserError('This computer sent the card’s evidence. Repeat it on another computer.');
  const e = card.evidence;
  const check = repeatableCheck(e);
  if ('refused' in check) throw new UserError(check.refused);
  const remote = await remoteFor(repo, asked.repo ?? e.repo);

  const id = randomBytes(6).toString('hex');
  const ref = repeatRef(id);
  const dir = join(deps.scratch, `repeat-${id}`);
  try {
    deps.out(`Fetching pull request ${pr} from ${remote}…`);
    const head = await fetchPull(repo, remote, pr, ref, deps.signal);
    const older = await coversHead(repo, e, head);
    if (older) throw new UserError(older);
    const based = await repeatBase(repo, e, head);
    if ('refused' in based) throw new UserError(based.refused);
    const { base } = based;
    for (const line of plan(pr, check, base, head, input.pairs)) deps.out(line);
    if (!input.yes && !(await unlessStopped(deps.signal, deps.confirm('Run it?')))) {
      deps.out('Nothing was run.');
      return null;
    }
    const result = await measureRepeat({
      repo,
      base,
      head,
      check,
      pairs: input.pairs,
      dir,
      id,
      signal: deps.signal,
      sandbox: (copy) => ({
        isolation: 'bwrap',
        worktree: copy,
        readOnly: [],
        data: [],
        path: [],
        network: false,
        cache: join(dir, 'cache'),
        // Your keys and MyPi's own data are never visible. Unlike a run, the copy does not see
        // the repository's .git either: its config may hold a token.
        protect: deps.protect,
      }),
      onRun: (side, run) =>
        deps.out(
          `  ${side}: ${run.value === null ? (run.error ?? 'no value') : readableNumber(run.value)}`,
        ),
      onPlan: (pairs) => deps.out(`  ${pairs} pairs, by how long one takes.`),
      ...(deps.retryMs !== undefined ? { retry: { retryMs: deps.retryMs } } : {}),
    });
    for (const line of resultLines(check, result)) deps.out(line);
    // A repeat that measured nothing says nothing on the card.
    const sent =
      result.verdict === 'incomplete' && !result.pairs.length
        ? null
        : await deps.call<RepeatSent>('/evidence/repeat', {
            cwd: repo,
            pr,
            head,
            repeat: {
              base: result.base,
              head: result.head,
              noise: result.noise,
              verdict: result.verdict,
              at: Date.now(),
            },
          });
    for (const line of sentLines(pr, sent, asked.repo ?? e.repo)) deps.out(line);
    return { pr, command: check.command, base, head, result, sent };
  } catch (error) {
    if (error instanceof RepeatStopped || deps.signal.aborted)
      throw new UserError('Stopped. Nothing was sent, and the copies are gone.');
    throw error;
  } finally {
    await dropRef(repo, ref);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Run `work` with Ctrl-C turned into a stop: the work ends at its next step and cleans up after
 * itself. A second Ctrl-C while it cleans up changes nothing.
 */
export async function untilStopped<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const onStop = () => {
    if (!stop.signal.aborted) out('\nStopping, and removing the copies…');
    stop.abort();
  };
  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);
  try {
    return await work(stop.signal);
  } finally {
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
  }
}

/** `mypi evidence repeat PR [--pairs N] [--yes] [--json]`. */
export async function repeatCommand(contexts: Contexts, flags: Flags) {
  const usage = `Usage: ${COMMAND} evidence repeat PR [--pairs N] [--yes] [--json]`;
  const [, raw, ...more] = flags.positionals;
  const pr = Number(raw);
  if (!raw || more.length || !Number.isInteger(pr) || pr <= 0 || pr > 2_000_000_000)
    throw new UserError(usage);
  const given = flag(flags, 'pairs');
  const pairs = given === undefined ? undefined : Number(given);
  if (
    flags.values.get('pairs') === true ||
    (pairs !== undefined && (!Number.isInteger(pairs) || pairs < 2 || pairs > REPEAT_LIMITS.pairs))
  )
    throw new UserError(`--pairs is a whole number from 2 to ${REPEAT_LIMITS.pairs}.`, usage);
  const context = await contexts.require(flag(flags, 'context'));
  // With --json, what the person reads before it runs goes to stderr: they still see it.
  const say = flags.json ? (line: string) => void process.stderr.write(`${line}\n`) : out;
  let stopped = false;
  const done = await untilStopped((signal) => {
    signal.addEventListener('abort', () => (stopped = true), { once: true });
    return repeatPull(
      { cwd: process.cwd(), pr, pairs, yes: flags.values.has('yes') },
      {
        call: (route, body) => call(context, route, body, 60_000),
        terminal,
        sandbox: () => (bwrapAvailable() ? 'bwrap' : null),
        confirm: (question) => confirm(question, false),
        answer: ask,
        out: say,
        scratch: context.dirs.worktrees,
        protect: [context.vault, context.paths.config, context.paths.data, context.dirs.agent],
        signal,
      },
    );
  }).catch((error: unknown) => {
    // Stopped, and cleaned up: say so and end, even with a question still open on the terminal.
    if (!stopped) throw error;
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(130);
  });
  if (flags.json && done)
    out(
      JSON.stringify(
        {
          pr: done.pr,
          command: done.command,
          base: done.base,
          head: done.head,
          verdict: done.result.verdict,
          before: done.result.base,
          after: done.result.head,
          noise: done.result.noise,
          pairs: done.result.pairs,
          sent: done.sent,
        },
        null,
        2,
      ),
    );
  if (done?.sent?.state === 'refused' || (done && !done.sent)) process.exitCode = 1;
}
