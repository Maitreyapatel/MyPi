// The words people read for a run's state and an attempt's result, said the same way in the
// browser, the terminal, alerts and (0.32) the report. Stored values, `--json`, results.tsv and
// everything an agent reads keep the raw words: this file only names them for people. So it does
// for numbers (0.32): three significant digits for people, every digit for the rest.
//
// Pure, with no imports: MyPi Cloud compiles a copy of this file beside the page's source. Inputs
// are typed by their shape, and every field but the first is optional. A row from an older computer
// (no stored decision) still reads, and a state this file does not know keeps its own word.

/** What a run or a session is doing, as a person reads it. */
export type StateWord = 'running' | 'needs you' | 'done' | 'stopped';
/** How an attempt ended, as a person reads it. */
export type ResultWord = 'kept' | 'no real gain' | 'worse' | 'broke';
export const STATE_WORDS: readonly StateWord[] = ['running', 'needs you', 'done', 'stopped'];
export const RESULT_WORDS: readonly ResultWord[] = ['kept', 'no real gain', 'worse', 'broke'];
/**
 * How a word is coloured: good (kept, done), warn (running, needs you), bad (worse, broke, a run
 * that failed), muted (the rest).
 */
export type Tone = 'good' | 'warn' | 'bad' | 'muted';
/** A word to show, and its colour. */
export interface Word {
  label: string;
  tone: Tone;
}
const TONE: Record<StateWord | ResultWord, Tone> = {
  running: 'warn',
  'needs you': 'warn',
  done: 'good',
  stopped: 'muted',
  kept: 'good',
  'no real gain': 'muted',
  worse: 'bad',
  broke: 'bad',
};
/** A word's own colour. A run that failed reads "stopped" in the bad colour: `runState` says so. */
export const toneOf = (word: StateWord | ResultWord): Tone => TONE[word];
const known = (label: StateWord | ResultWord, tone: Tone = TONE[label]): Word => ({ label, tone });
/** An input from a newer release: its own word, in no colour. */
const unknown = (raw: string): Word => ({ label: raw, tone: 'muted' });

/** A research run, as far as its state needs (a `TaskView`, a `HomeRun`, a team's card). */
export interface RunLike {
  state: string;
  openQuestions?: number | null;
  error?: string | null;
  stopReason?: string | null;
  /** When a run paused by its provider's limit goes on by itself (0.32); null when paused by you. */
  resumeAt?: number | null;
}
/**
 * A run that waits for its provider's limit to pass (0.32): stored `paused` with the time it goes
 * on, which the background service keeps. A run paused by the person has no such time.
 */
export const waitsForProvider = (run: Pick<RunLike, 'state' | 'resumeAt'>): boolean =>
  run.state === 'paused' && typeof run.resumeAt === 'number';
/** "8:51 AM": the time a waiting run goes on, in the person's own clock. */
const clockTime = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** "waiting for the provider until 8:51 AM": a waiting run, in a list. */
export const providerWaitWords = (resumeAt: number) =>
  `waiting for the provider until ${clockTime(resumeAt)}`;
/** Why a waiting run reads running (0.32): "Waiting for the provider until 8:51 AM; …". */
export const providerWaitLine = (resumeAt: number) =>
  `Waiting for the provider until ${clockTime(resumeAt)}; it goes on by itself.`;
const RUN: Record<string, StateWord> = {
  created: 'running',
  preparing: 'running',
  baseline: 'running',
  running: 'running',
  finishing: 'running',
  paused: 'stopped',
  done: 'done',
  failed: 'stopped',
  stopped: 'stopped',
};
/**
 * A run's state. A question that waits wins over every state: the run needs you. A run that failed
 * reads "stopped" in the bad colour. `reason` is a failed run's error, or why a stopped run stopped.
 * A run that waits for its provider (0.32) reads "running", and its reason says until when.
 */
export function runState(run: RunLike): Word & { reason: string | null } {
  const waits = waitsForProvider(run);
  const reason = waits
    ? providerWaitLine(run.resumeAt!)
    : run.state === 'failed'
      ? (run.error ?? run.stopReason ?? null)
      : run.state === 'stopped'
        ? (run.stopReason ?? null)
        : null;
  if ((run.openQuestions ?? 0) > 0) return { ...known('needs you'), reason };
  if (waits) return { ...known('running'), reason };
  const label = RUN[run.state];
  if (!label) return { ...unknown(run.state), reason };
  return { ...known(label, run.state === 'failed' ? 'bad' : TONE[label]), reason };
}

/** A coding session, as far as its state needs (a `SessionView`). */
export interface SessionLike {
  state: string;
  /** What it waits for, when it waits for the person. */
  waiting?: unknown;
}
const SESSION: Record<string, StateWord> = {
  starting: 'running',
  thinking: 'running',
  tool: 'running',
  compacting: 'running',
  waiting: 'needs you',
  idle: 'done',
  ended: 'stopped',
  failed: 'stopped',
};
/** A session's state. One that is open and idle has done what was asked: "done". */
export function sessionState(session: SessionLike): Word {
  if (session.waiting) return known('needs you');
  const label = SESSION[session.state];
  if (!label) return unknown(session.state);
  return known(label, session.state === 'failed' ? 'bad' : TONE[label]);
}

/**
 * What a watch is doing (0.31), as a person reads it. These are not run states: the Work list's
 * state filter never offers them.
 */
export type WatchWord = 'watching' | 'got worse' | 'could not measure' | 'paused';
export const WATCH_WORDS: readonly WatchWord[] = [
  'watching',
  'got worse',
  'could not measure',
  'paused',
];
const WATCH: Record<string, Word> = {
  watching: { label: 'watching', tone: 'muted' },
  tripped: { label: 'got worse', tone: 'bad' },
  failing: { label: 'could not measure', tone: 'warn' },
  paused: { label: 'paused', tone: 'muted' },
};
/** A watch's state (a `WatchView`'s): watching and paused are quiet, the other two are not. */
export function watchState(watch: { state: string }): Word {
  const word = WATCH[watch.state];
  return word ? { ...word } : unknown(watch.state);
}

/**
 * The one word of an evidence card (0.33, STEP1 E2), as the card says it: complete is good,
 * partial waits for a look, none is quiet. A word from a newer release keeps its own.
 */
export type EvidenceWord = 'complete' | 'partial' | 'none';
export const EVIDENCE_WORDS: readonly EvidenceWord[] = ['complete', 'partial', 'none'];
const EVIDENCE: Record<string, Word> = {
  complete: { label: 'complete', tone: 'good' },
  partial: { label: 'partial', tone: 'warn' },
  none: { label: 'none', tone: 'muted' },
};
export function evidenceWord(status: string): Word {
  const word = EVIDENCE[status];
  return word ? { ...word } : unknown(status);
}
/**
 * The one question on evidence for a project (0.33, T14), as Today and a run's or a session's
 * page ask it, and as `mypi evidence` does in a terminal.
 */
export const evidenceQuestion = (name: string) => `Post evidence on pull requests for ${name}?`;
/** What the question says is sent. */
export const EVIDENCE_SENT =
  'The card shows checks, numbers and changed file paths to anyone who can see the pull request, never your code or sessions. On a private repository, it may also name team rules and teammates.';
/** What Post asks first, on Today and on a run's or a session's page. */
export const EVIDENCE_POST_CONFIRM =
  'Post this card? Anyone who can see the pull request can read it.';
/** Where the question is answered when a page may not answer it: only at the computer. */
export const EVIDENCE_AT_COMPUTER =
  'Answer it at the computer: `mypi evidence choose always`, `ask` or `never`, in the project.';
/** The question's three answers, in the order `mypi evidence` offers them. */
export function evidenceAnswers(
  name: string,
): { post: 'always' | 'ask' | 'never'; label: string; confirm: string; done: string }[] {
  return [
    {
      post: 'always',
      label: 'Always',
      confirm: `Post and update the evidence of ${name} by itself, from now on?`,
      done: `MyPi now posts the evidence of ${name} by itself.`,
    },
    {
      post: 'ask',
      label: 'Ask each time',
      confirm: `Post the evidence of ${name} only when you say so?`,
      done: `MyPi now posts the evidence of ${name} when you say so.`,
    },
    {
      post: 'never',
      label: 'Never',
      confirm: `Never post the evidence of ${name}?`,
      done: `MyPi will not post the evidence of ${name}.`,
    },
  ];
}

/** One attempt, as far as its result needs (an `ExperimentView`). */
export interface AttemptLike {
  status: string;
  note?: string | null;
  /** The measured value minus the best one before it; its good side depends on the direction. */
  delta?: number | null;
  /** What the keep rule decided, where it is stored (0.27); `gain` is positive when better. */
  decision?: { gain?: number | null } | null;
}
/** A discarded attempt's note that says the change did nothing here, whatever it measured. */
const NO_GAIN = ['no changes', 'did not apply on top of', 'helped alone'];
const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);
/**
 * An attempt's result: kept, no real gain, worse or broke. Three statuses are states, not results:
 * one still running, one stopped before it was measured, and a win held for the person's review.
 *
 * A discarded attempt is told apart by its note, then by its gain: worse when the stored gain is
 * negative. Without a stored decision, worse when `delta` is on the wrong side of `direction`
 * (`minimize` or `maximize`, the run's); with neither, no real gain.
 */
export function attemptResult(attempt: AttemptLike, direction?: string | null): Word {
  switch (attempt.status) {
    case 'kept':
      return known('kept');
    case 'crashed':
    case 'timeout':
    case 'rejected':
      return known('broke');
    case 'cancelled':
    case 'withdrawn':
      return known('stopped');
    case 'running':
      return known('running');
    case 'discarded':
      break;
    default:
      return unknown(attempt.status);
  }
  const note = attempt.note ?? '';
  if (note.startsWith('broke the check')) return known('broke');
  if (note.startsWith('held for your review')) return known('needs you');
  if (NO_GAIN.some((start) => note.startsWith(start))) return known('no real gain');
  const stored = attempt.decision?.gain;
  const gain = finite(stored)
    ? stored
    : !finite(attempt.delta)
      ? 0
      : direction === 'minimize'
        ? -attempt.delta
        : direction === 'maximize'
          ? attempt.delta
          : 0;
  return known(gain < 0 ? 'worse' : 'no real gain');
}

/** A withdrawn attempt's note: "withdrawn: …", or "withdrawn (counted: …): …" past the cap. */
const WITHDRAWN = /^withdrawn(?: \([^)]*\))?: (\S[\s\S]*)$/;
/**
 * An attempt's note as people read it (0.32): "The agent gave up: …", not "withdrawn (counted: too
 * many withdrawals): …". Past the cap its result says "no real gain", so the note says who stopped.
 * Other notes as they are.
 */
export function noteWords(note: string): string {
  const reason = WITHDRAWN.exec(note.trim())?.[1];
  return reason === undefined ? note : `The agent gave up: ${reason}`;
}
/**
 * The results of these attempts, counted in people's words (0.32), in their order:
 * "1 kept, 4 no real gain, 1 broke". Empty when there are none.
 */
export function resultCounts(attempts: readonly AttemptLike[], direction?: string | null): string {
  const counts = new Map<string, number>();
  for (const attempt of attempts) {
    const label = attemptResult(attempt, direction).label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const known: string[] = RESULT_WORDS.filter((w) => counts.has(w));
  return [...known, ...[...counts.keys()].filter((w) => !known.includes(w))]
    .map((w) => `${counts.get(w)} ${w}`)
    .join(', ');
}
/** A reason's first sentence, without its full stop, cut at a word when it is long. */
function firstSentence(text: string, max = 100): string {
  const first =
    text
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(?<=[.!?])\s/)[0] ?? '';
  const said = first.replace(/[.!?\s]+$/, '');
  if (said.length <= max) return said;
  const cut = said.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).replace(/[\s,;:]+$/, '')}…`;
}
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** How alike two reasons are: the words they share, over all their words. */
function alike(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  const all = a.size + b.size - shared;
  return all ? shared / all : 1;
}
/**
 * What the agents said when they withdrew their attempts (0.32), short: the reason most like the
 * others, which for reasons said the same way is the most common one; the first on a tie. Null
 * when no attempt was withdrawn with a reason.
 */
export function agentsSaid(attempts: readonly Pick<AttemptLike, 'note'>[]): string | null {
  const reasons = attempts
    .map((a) => WITHDRAWN.exec(a.note?.trim() ?? '')?.[1])
    .filter((reason): reason is string => !!reason)
    .map((reason) => firstSentence(reason))
    .filter(Boolean);
  if (!reasons.length) return null;
  const words = reasons.map(wordsOf);
  let best = 0;
  let most = -1;
  words.forEach((mine, i) => {
    const score = words.reduce((sum, theirs) => sum + alike(mine, theirs), 0);
    if (score > most) [best, most] = [i, score];
  });
  return reasons[best]!;
}
/**
 * Whether the agents said the number cannot move within the spec's scope (0.32): they withdrew
 * most of the attempts, as cookie's agents did when only read-only files could move `npm test`.
 * A withdrawal past the run's cap is stored as discarded with a "withdrawn (counted: …)" note.
 * Running longer would meet the same wall.
 */
export function mostlyWithdrawn(
  attempts: readonly Pick<AttemptLike, 'status' | 'note'>[],
): boolean {
  const ended = attempts.filter((a) => a.status !== 'running' && a.status !== 'cancelled');
  const withdrawn = ended.filter(
    (a) => a.status === 'withdrawn' || WITHDRAWN.test(a.note?.trim() ?? ''),
  ).length;
  return withdrawn * 2 > ended.length;
}
/** "Agents said: the metric cannot respond to faster code." */
export const agentsSaidLine = (reason: string) =>
  `Agents said: ${reason}${/[.!?…]$/.test(reason) ? '' : '.'}`;

/** The agents' names, as a run's error names the one that could not run (AGENT_LABEL's). */
const AGENT_NAMES = ['Pi', 'Claude Code', 'Codex'];
/**
 * A run that failed because its agent could not run (0.32): its sign-in or its model, as its error
 * says ("Codex could not run: …"). Resuming it would meet the same error: it is run again instead.
 */
export function agentCouldNotRun(run: { state: string; error?: string | null }): boolean {
  return (
    run.state === 'failed' &&
    AGENT_NAMES.some((name) => (run.error ?? '').startsWith(`${name} could not run: `))
  );
}

/**
 * A number as people read it (0.32): three significant digits, and from 1,000 up a whole number
 * with its thousands marked. "±0.207", not "±0.207271"; "1,436", not "1436.08". A whole number keeps
 * all its digits. Numbers read side by side take readableNumbers, so close ones never read the same.
 */
export function readableNumber(value: number): string {
  return readableAt(value, 3);
}
/**
 * Numbers people compare by eye (0.32), such as a baseline and a best: each as readableNumber says
 * it, with more digits only where two different ones would read the same. 1.1968 and 1.1971 read
 * "1.1968" and "1.1971", not "1.2" twice. A missing one stays null.
 */
export function readableNumbers(values: readonly (number | null | undefined)[]): (string | null)[] {
  const known = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return values.map((value) => {
    if (value === null || value === undefined) return null;
    const alike = (digits: number) =>
      known.some(
        (other) => other !== value && readableAt(other, digits) === readableAt(value, digits),
      );
    let digits = 3;
    while (digits < 17 && alike(digits)) digits++;
    return readableAt(value, digits);
  });
}
/**
 * A run's start and its best, read side by side (0.32): "1.1968 → 1.1966", never "1.2 → 1.2". A
 * missing one reads "—".
 */
export function startToBest(
  start: number | null | undefined,
  best: number | null | undefined,
): string {
  const [from, to] = readableNumbers([start, best]);
  return `${from ?? '—'} → ${to ?? '—'}`;
}
const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });
/**
 * A chart's value axis as people read it (0.32): "18M", not "18000000", where values are large, as
 * the axis is narrow; else as readableNumbers says them. Ticks are read together, so two never read
 * the same.
 */
export function axisNumbers(values: readonly number[]): string[] {
  if (values.some((v) => Math.abs(v) >= 100_000)) {
    const short = values.map((v) => COMPACT.format(v));
    if (new Set(short).size === short.length) return short;
  }
  return readableNumbers(values).map((text) => text ?? '');
}
/**
 * A confirmation's line as people read it (0.32). The stored line keeps 4 digits for the lead and
 * the journal; its start and best are said again from the measured pairs, as startToBest says them.
 * Beside a badge (`badge`), the line drops the verdict the badge already says. A Build run's check
 * has no pairs, so its line reads as stored.
 */
export function confirmedLine(
  conf: { line: string; pairs?: readonly (readonly [number, number])[] | null },
  badge = false,
): string {
  const line = badge
    ? conf.line
        .replace(/: (confirmed|not confirmed|worse|flaky)\.?$/, '')
        .replace(': incomplete, ', ': ')
    : conf.line;
  // A Build run's check has no pairs, only its line.
  const pairs = conf.pairs ?? [];
  if (!pairs.length) return line;
  const mean = (i: 0 | 1) => pairs.reduce((sum, p) => sum + p[i], 0) / pairs.length;
  return line.replace(/^\S+ → [^\s:]+/, startToBest(mean(0), mean(1)));
}
/** A number at this many significant digits, but never fewer than its whole part has. */
function readableAt(value: number, digits: number): string {
  if (!Number.isFinite(value)) return String(value);
  const whole = Math.abs(value) >= 1000 ? Math.floor(Math.log10(Math.abs(value))) + 1 : 0;
  const rounded = !whole
    ? Number(value.toPrecision(digits))
    : digits > whole
      ? Number(value.toFixed(digits - whole))
      : Math.round(value);
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 20 });
}
/**
 * How far a value moved, and which way, as people read it (0.32): "10,237 lower" or "3.2 higher".
 * `gain` is positive when better, as a run's check again measures it; `direction` is the run's.
 */
export function movedWords(gain: number, direction?: string | null): string {
  if (gain === 0) return 'no change';
  const better = direction === 'maximize' ? 'higher' : 'lower';
  const worse = better === 'lower' ? 'higher' : 'lower';
  return `${readableNumber(Math.abs(gain))} ${gain > 0 ? better : worse}`;
}

/** For whom a run is, when a teammate asked for the work (0.35); null for one of your own. */
export const askedForBy = (run: {
  request?: string | null;
  askedBy?: string | null;
  requestGone?: boolean;
}): string | null =>
  !run.request
    ? null
    : run.requestGone
      ? 'The request was deleted.'
      : `Asked for by ${run.askedBy ?? 'a teammate'}`;
/** The most characters of a pull request's title, and of its commit's first line. */
export const TITLE_MAX = 100;
/** A title that is too long ends at a word, with no code left open. */
export function cutTitle(text: string): string {
  const end = (part: string) => part.replace(/[\s.,;:]+$/, '');
  const line = end(text.replace(/\s+/g, ' ').trim());
  if (line.length <= TITLE_MAX) return line;
  let part = line.slice(0, TITLE_MAX - 1);
  if (line[TITLE_MAX - 1] !== ' ' && part.includes(' '))
    part = part.slice(0, part.lastIndexOf(' '));
  if ((part.match(/`/g)?.length ?? 0) % 2) part = part.slice(0, part.lastIndexOf('`'));
  return `${end(part.replace(/[\uD800-\uDBFF]$/, ''))}…`;
}
/** The first sentence of a text: "e.g." ends none, nor does the point in `sum.js`. */
function sentenceOf(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  for (const { index } of line.matchAll(/[.!?](?=\s+(?:["“'(]?[\p{Lu}\p{N}]|`)|$)/gu)) {
    const sentence = line.slice(0, index + 1);
    if (!/(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|ca)\.$/i.test(sentence)) return sentence;
  }
  return line;
}
/**
 * The title of work a teammate asked for (0.35), from what works when it is done: its first sentence. The plan
 * shows it as it will be, and its person may give another one.
 */
export const workTitle = (goal: string): string => cutTitle(sentenceOf(goal));
/**
 * The address of a pull request in what a MyPi wrote about work, fit to link to, or null: the one
 * `https://HOST/OWNER/REPO/pull/N` there (and what other code hosts call it), with nothing hidden in it.
 */
export function pullRequestUrl(
  text: string,
): { url: string; number: number; place: string } | null {
  const found = text.match(/https?:\/\/\S+/g) ?? [];
  const match =
    /^https:\/\/([\w.-]+(?::\d+)?(?:\/[\w.~-]+){2,6})\/(?:-\/)?(?:pull|pulls|pull-requests|merge_requests)\/([1-9]\d{0,9})$/.exec(
      found.length === 1 ? found[0].replace(/[.,;:!?)\]]+$/, '') : '',
    );
  // A browser would read `..` as another place than the one that is shown.
  return match && !/\/\.{1,2}\//.test(match[0])
    ? { url: match[0], number: Number(match[2]), place: match[1]!.replace(/\/-$/, '') }
    : null;
}
/**
 * What a run in a team's project reads of your notes, and how to let it read more (0.35); null for a run
 * no team has a part in. `how` is what to do: the terminal and the page say it in their own way.
 */
export function recallLine(
  run: { recall?: 'team' | 'private' | 'before'; request?: string | null },
  how: string,
): string | null {
  if (run.recall === 'team')
    return run.request
      ? 'It reads only the notes your team has.'
      : `It reads only the notes your team has, since the team gets its result. ${how}`;
  if (run.recall === 'private')
    return 'It is private: it may read all your notes, and your team gets nothing of it.';
  return run.recall === 'before'
    ? 'It may have read notes you keep from the team, so the team gets nothing of it.'
    : null;
}
/** A thread with a teammate, as far as its words need (0.35, a `ThreadLine`). */
export interface ThreadLike {
  kind: string;
  state: string;
  /** You asked. False: you were asked. */
  mine: boolean;
  /** The teammate's name. */
  name: string;
  /** When it last changed. */
  updated: number;
  /** It waits for you to answer or decide. */
  needsYou?: boolean;
}
/** How long a teammate's computer may take before the thread says that it waits for it. */
export const SILENT_MS = 60_000;
/** Whether nobody has taken the question up: their computer is off, or cannot answer now. */
export const waitsForComputer = (t: ThreadLike, now = Date.now()): boolean =>
  t.mine && t.state === 'waiting' && now - t.updated >= SILENT_MS;
/** Your MyPi answered this by itself, and a second look found that you may want to add something. */
export const hasLook = (t: { state: string; sending: boolean; draft?: string | null }): boolean =>
  t.state === 'answered' && !t.sending && t.draft === 'ready';
/**
 * Where a thread is, in a line. The words for a question that was passed on are always the same: they
 * say neither why nor whether there is a draft.
 */
export function threadWords(t: ThreadLike, now = Date.now()): string {
  const { mine, name } = t;
  switch (t.state) {
    case 'waiting':
      if (!mine) return t.needsYou ? 'Waiting for you.' : 'Your MyPi is looking at it.';
      return waitsForComputer(t, now)
        ? `Waiting for ${name}'s computer.`
        : `Asking ${name}'s MyPi.`;
    case 'passed':
      return mine ? `I've passed this to ${name}.` : 'Waiting for you.';
    case 'answered':
      return 'Answered.';
    case 'working':
      return mine ? `${name}'s MyPi is working on it.` : 'Your MyPi is working on it.';
    case 'checked':
      return mine ? `The work is done. ${name} looks at it now.` : 'The work passed its check.';
    case 'proposed':
      return mine ? `${name}'s MyPi opened a pull request for you.` : 'The pull request is open.';
    case 'declined':
      return mine ? `${name} said: not now.` : 'You said: not now.';
    case 'failed':
      return 'The work did not pass its check.';
    case 'closed':
      return 'Closed.';
    default:
      return t.state;
  }
}
