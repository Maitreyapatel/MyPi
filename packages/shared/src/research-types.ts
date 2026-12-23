// Research runs: tasks, experiments, agents, ideas and what the browser shows of them.
import type { SessionAgent } from '@mypi/protocol';

export type TaskState =
  | 'created'
  | 'preparing'
  | 'baseline'
  | 'running'
  | 'paused'
  | 'finishing'
  | 'done'
  | 'failed'
  | 'stopped';
/** States in which a research run has (or should have) a live coordinator process. */
export const ACTIVE_STATES: readonly TaskState[] = [
  'created',
  'preparing',
  'baseline',
  'running',
  'finishing',
];
export type ExperimentStatus =
  | 'running'
  | 'kept'
  | 'discarded'
  | 'crashed'
  | 'timeout'
  | 'rejected'
  | 'cancelled'
  /** The agent closed it on purpose, with a reason (v0.13); not counted toward the budget. */
  | 'withdrawn';
export type ResearchKind = 'optimize' | 'explore' | 'build';
export type Autonomy = 'ask' | 'auto' | 'full';
export const AUTONOMY: readonly Autonomy[] = ['ask', 'auto', 'full'];
export interface Focus {
  headline: string;
  narrative: string;
  next: string[];
  by: 'lead' | 'auto';
  at: number;
}
export interface CalibrationView {
  commit: string;
  runs: number[];
  mean: number;
  sd: number;
  /** Degrees of freedom of `sd`: baseline runs minus one (0.21). */
  df?: number;
  runMs: number;
  /** Runs each change gets up front. */
  repeat: number;
  /** The owner's minimum improvement as a number (0: none; the noise bar is separate since 0.21). */
  threshold: number;
  /** The true gain the keep rule finds about 4 times in 5 (0.21). */
  detectable?: number;
  applied: boolean;
  warning: string | null;
}
/** Run-to-run noise, pooled from every version that was measured more than once. */
export interface NoiseView {
  /** Pooled standard deviation of repeated runs of one version. */
  sd: number;
  /** Degrees of freedom behind it: runs minus versions. */
  df: number;
  runs: number;
  versions: number;
  calibrationSd: number;
  /** What the keep rule uses: the larger of the pooled and the calibration values. */
  used: number;
  /** Degrees of freedom behind `used` (0.21). */
  usedDf?: number;
  /** Where `used` comes from (0.21). */
  source?: 'baseline' | 'pooled' | 'tasks';
  /** Repeated runs were identical (and their per-task results too): no noise at all (0.21). */
  exact?: boolean;
}
export interface ConfirmationView {
  pairs: [number, number][];
  effect: number;
  relative: number | null;
  ci: [number, number];
  verdict: 'confirmed' | 'not confirmed' | 'worse' | 'skipped' | 'incomplete';
  note: string | null;
  line: string;
  /** Why an incomplete confirmation stopped (v0.13). */
  error?: string | null;
  /** Pairs planned; fewer were measured when incomplete (v0.13). */
  planned?: number;
  /**
   * The code that was measured (0.33): the commit of the result, and the commit it was measured
   * against, alternately. A Build's check runs on its result alone, so its `baseCommit` is null.
   * Absent on a run that ended before 0.33.
   */
  commit?: string | null;
  baseCommit?: string | null;
}
export interface ReviewItem {
  severity: 'high' | 'medium' | 'low';
  text: string;
  source: 'lint' | 'critic' | 'preflight';
}
/**
 * What a Build run's second opinion said of one change (0.31): it agrees (`pass`), it disagrees
 * (`fail`), its call failed (`error`, never agreement), or you kept the change over its objection.
 */
export type OpinionVerdict = 'pass' | 'fail' | 'error' | 'kept';
/** One reading of a Build run's change by its checker (0.31), as `tasks.opinion` keeps it. */
export interface OpinionRound {
  at: number;
  /** The attempt whose kept change made acceptance pass; null for the reading at the end. */
  experiment: number | null;
  /** The best commit it read, from the run's base. */
  commit: string | null;
  verdict: OpinionVerdict;
  /** Why it disagrees, or what went wrong; empty when it agrees. */
  reasons: string[];
  /** The model that answered (`claude-code/default`, `openai/gpt-6.1-sol`), when one did. */
  model: string | null;
}
/**
 * How a run in a team's project stands to that team (0.35). `team`: it reads only the notes the team
 * has, and the team gets its result. `private`: it reads all your notes, and the team gets nothing.
 * `before`: it began before that held for it, so it may have read more, and the team gets nothing.
 */
export type RunRecall = 'team' | 'private' | 'before';
/** The pull request of a run (0.35, STEP3 A9), as far as this computer knows. */
export interface RunPull {
  /** Its address and number. Absent: MyPi opened none. */
  url?: string;
  number?: number;
  at?: number;
  /** For work a teammate asked for: its title, as its person read it in the plan. */
  title?: string;
  /** For work a teammate asked for: its person ticked that it opens once the work passes. */
  auto?: boolean;
  /** The asker's last words when they did. With newer ones, it is theirs to press again. */
  asked?: string;
  /** Why the last try opened none, or why MyPi did not try, and what to do. */
  problem?: { text: string; fix: string | null; at: number };
  /** The change brings no test, and the one that checked it is not in the project. */
  noTest?: boolean;
  /** The asker's thread was told of it, or is being told. */
  told?: boolean;
  /** The server did not take that: why the asker has not heard of it, and what to do. */
  unheard?: { text: string; fix: string };
}
export interface TaskView {
  id: string;
  name: string;
  kind: ResearchKind;
  goal: string;
  state: TaskState;
  repo: string;
  project: string | null;
  isolation: 'bwrap' | 'worktree';
  host: string;
  branch: string | null;
  direction: 'minimize' | 'maximize' | null;
  metricName: string | null;
  baseline: number | null;
  best: number | null;
  experiments: number;
  kept: number;
  maxExperiments: number | null;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  autonomy: Autonomy;
  agentsTarget: number;
  agentsBusy: number;
  activeMs: number;
  maxHours: number | null;
  lead: boolean;
  focus: Focus | null;
  openQuestions: number;
  calibration: CalibrationView | null;
  /** Noise measured during the run (v0.13); absent on older runs. */
  noise?: NoiseView | null;
  confirmation: ConfirmationView | null;
  review: ReviewItem[];
  stopReason: string | null;
  error: string | null;
  /**
   * A run paused by its provider's limit (0.32): when the background service resumes it. Null or
   * absent otherwise, and from a service before 0.32.
   */
  resumeAt?: number | null;
  created: number;
  started: number | null;
  ended: number | null;
  reportPath: string | null;
  /** Kept off the team (no live card, no shared result). */
  private?: boolean;
  /**
   * For a run in a team's project (0.35), what it reads of your notes. Absent in any other project,
   * and from a service before 0.35. Only `research/get`, `/snapshot`, `/list` and a start fill it.
   */
  recall?: RunRecall;
  /** The model chosen for this run (`claude-code/opus`); null: the research-model setting (0.23). */
  model?: string | null;
  /**
   * Its second opinion (0.31): `claude-code/default`, `codex/default`, `pi` (Pi's model) or a
   * model, fixed when the run was created. Null or absent: none.
   */
  checker?: string | null;
  /** What the second opinion said of a Build run's changes, oldest first (0.31). */
  opinion?: OpinionRound[];
  /** The thread with a teammate it was started for (0.35), by its id. Null or absent: for you. */
  request?: string | null;
  /** Who asked for it, by name (0.35); absent once the thread is gone. For this computer only. */
  askedBy?: string;
  /** The thread it was started for is gone (0.35): one of its two people deleted it. */
  requestGone?: boolean;
  /** Its pull request (0.35). Null or absent: nothing was tried. */
  pull?: RunPull | null;
  /** Its project by the name its page has (0.29). Only `research/list` fills it. */
  projectName?: string;
  /**
   * The coding agent that does its work (0.29): from the model its agents ran on, else the one
   * chosen for it or the research-model setting. Only `research/list` fills it.
   */
  agent?: SessionAgent;
}
/** A watch's state (0.31): measuring on schedule, got worse, could not measure, or paused. */
export type WatchState = 'watching' | 'tripped' | 'failing' | 'paused';
/**
 * A watch (0.31, ADR 0010): a run spec's result measured again on a schedule, in a clean copy of a
 * branch, on this computer only. Values are the metric's; a Build's are 1 (passes) or 0.
 */
export interface WatchView {
  id: string;
  /** The spec's name (`.mypi/research/<name>.md`). */
  name: string;
  repo: string;
  project: string | null;
  /** Its project by the name its page has. */
  projectName?: string;
  branch: string;
  kind: 'optimize' | 'build';
  /** The spec's metric name and direction, as last measured. */
  metric: string | null;
  direction: 'minimize' | 'maximize' | null;
  /** Every this many milliseconds, or once a day at this minute of the local day: one is set. */
  everyMs: number | null;
  atMinute: number | null;
  /** When it measures next. */
  nextAt: number;
  state: WatchState;
  /** The commit whose value it compares with, the noise and threshold from calibration. */
  goodCommit: string | null;
  goodValue: number | null;
  noiseSd: number | null;
  noiseDf: number | null;
  threshold: number | null;
  /** Runs per measurement of the branch head. */
  repeat: number | null;
  lastCommit: string | null;
  lastValue: number | null;
  lastAt: number | null;
  lastError: string | null;
  /** The first commit of the current or last trip, its value and when. */
  trippedCommit: string | null;
  trippedValue: number | null;
  trippedAt: number | null;
  /** What the last measurement decided, in a sentence. */
  reason: string | null;
  /** The trip or the spell of "could not measure" was alerted. */
  alerted: boolean;
  /** The Investigate run that "Investigate it" started. */
  investigation: string | null;
  /** A worker is measuring it now. */
  measuring: boolean;
  created: number;
}
/** One run a watch measured (0.31): its value, or why there is none. A Build's is 1 or 0. */
export interface WatchMeasurement {
  at: number;
  commit: string | null;
  value: number | null;
  error: string | null;
}
/** A commit on a watched branch, by its full hash and the first line of its message. */
export interface WatchCommit {
  sha: string;
  subject: string;
}
/**
 * What `research/watches` answers. With `id` (0.31, the watch's page) `watches` holds that watch
 * alone, or none, and two fields come with it: its measurements, newest last (at most 300), and
 * the commits after its good one, newest first (at most 20), then the good one.
 */
export interface WatchesView {
  watches: WatchView[];
  /** The most watches a computer keeps. */
  max: number;
  history?: WatchMeasurement[];
  commits?: WatchCommit[];
}
export interface ExperimentView {
  task: string;
  n: number;
  status: ExperimentStatus;
  lane: number;
  idea: number | null;
  agent: string | null;
  hypothesis: string | null;
  summary: string | null;
  metric: number | null;
  /** Every metric run behind `metric` (v0.13). */
  runs?: number[];
  delta: number | null;
  commit: string | null;
  patchPath: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  cost: number | null;
  started: number;
  durationMs: number | null;
  note: string | null;
  /** What the agent thought held the metric back, said when it submitted (0.27). */
  cause?: string | null;
  /** The metric value the agent expected, said before MyPi measured (0.27). */
  expected?: number | null;
  /**
   * What the keep rule decided, for an attempt that was measured (0.27). It is the rule's own
   * word: an attempt it would keep can still end discarded (its check broke, or it did not apply
   * on a newer best). An attempt measured again on a newer best holds that second decision.
   */
  decision?: ExperimentDecision | null;
}
/**
 * What the keep rule decided about a measured attempt, as stored with it (0.27). A number that is
 * not finite is stored as null: `bar` when no gain could have been kept.
 */
export interface ExperimentDecision {
  step: 'keep' | 'discard';
  /** The gain in the good direction: positive when the attempt measured better. */
  gain: number;
  /** The smallest gain that would have been kept with these runs. */
  bar: number | null;
  /** The attempt's mean minus the mean of the version it was compared with. */
  delta: number | null;
  /** How many runs of the attempt the decision used. */
  runs: number;
  /** How many runs of the version it was compared with. */
  baseRuns: number;
}
export type AgentRole = 'lead' | 'experiment' | 'explore' | 'build' | 'critic';
export interface AgentView {
  id: string;
  task: string;
  role: AgentRole;
  lane: number | null;
  idea: number | null;
  experiment: number | null;
  host: string;
  state: string;
  activity: string | null;
  tokensIn: number;
  tokensOut: number;
  started: number;
  updated: number;
  ended: number | null;
  /** Its model (`claude-code/opus`, `openai/gpt-6.1-sol`): which agent did the work (0.23). */
  model?: string | null;
}
export interface NoteView {
  id: number;
  task: string;
  /** 'task' (every agent and the lead), 'lead', 'idea:N' or 'agent:ID'. */
  target: string;
  text: string;
  author: 'owner' | 'lead';
  sticky: boolean;
  delivered: number | null;
  retired: number | null;
  created: number;
}
export type QuestionStatus = 'open' | 'answered' | 'expired' | 'cancelled';
export interface QuestionView {
  id: number;
  task: string;
  taskName?: string;
  agent: string | null;
  idea: number | null;
  askedBy: 'worker' | 'lead' | 'system';
  kind: string;
  text: string;
  options: string[];
  defaultAnswer: string | null;
  blocking: boolean;
  deadline: number | null;
  status: QuestionStatus;
  answer: string | null;
  answeredBy: 'owner' | 'lead' | 'default' | null;
  answeredVia: string | null;
  created: number;
  answeredAt: number | null;
}
export type IdeaStatus =
  | 'proposed'
  | 'queued'
  | 'running'
  | 'blocked'
  | 'paused'
  | 'positive'
  | 'negative'
  | 'abandoned';
export interface IdeaView {
  id: number;
  task: string;
  parent: number | null;
  kind: 'optimize' | 'explore' | 'build';
  title: string;
  brief: string;
  status: IdeaStatus;
  priority: number;
  maxAgents: number;
  createdBy: string;
  experiments: number;
  kept: number;
  bestDelta: number | null;
  failures: number;
  summary: string | null;
  created: number;
  updated: number;
}
export interface FindingView {
  id: number;
  task: string;
  idea: number | null;
  text: string;
  sources: string[];
  confidence: string | null;
  status: 'active' | 'merged' | 'rejected';
  created: number;
}
/** How a measured attempt ended, as the record of what was tried keeps it (0.30, ADR 0009). */
export type TriedResult = 'kept' | 'discarded' | 'rejected';
/**
 * One measured attempt in a project's record of what was tried (0.30, ADR 0009). It outlives its
 * run. `origin` is '' for this computer, else the run record it came from.
 */
export interface TriedRow {
  id: number;
  project: string;
  task: string;
  n: number;
  runName: string | null;
  metric: string | null;
  direction: 'minimize' | 'maximize' | null;
  cause: string | null;
  change: string;
  expected: number | null;
  measured: number | null;
  /** The run's baseline when the attempt finished. */
  base: number | null;
  noise: number | null;
  runs: number | null;
  result: TriedResult;
  /** The gain in the good direction, as the keep rule computed it. */
  gain: number | null;
  /** Who did the work: pi, claude-code or codex. */
  agent: string | null;
  model: string | null;
  at: number;
  origin: string;
  /** The title of the idea the attempt was assigned (0.30); null for a free choice. */
  idea?: string | null;
  /**
   * Who ran an attempt from another computer (0.30, from `research/tried`): you on another of your
   * computers, or a teammate, by name where this computer knows it. Absent for this computer's.
   */
  by?: { mine: boolean; name: string | null };
}
/**
 * What an attempt was measured against: the version it was built on, worked out from its gain,
 * else the run's baseline (0.30). The keep rule compares with the former, so its result word does.
 */
export function triedComparedWith(
  r: Pick<TriedRow, 'gain' | 'measured' | 'direction' | 'base'>,
): number | null {
  if (r.gain === null || r.measured === null || !r.direction) return r.base;
  return r.direction === 'minimize' ? r.measured + r.gain : r.measured - r.gain;
}
/**
 * A finding: the attempts of a project with the same cause, or the same change when they name no
 * cause (0.30, ADR 0009). Computed when read; the rows stay whole.
 */
export interface TriedFinding {
  /** The cause, or the change when the attempts name none (from the newest attempt). */
  cause: string;
  /** Newest first. */
  rows: TriedRow[];
  kept: number;
  bestGain: number | null;
  /** Measured, and never kept: a dead end. */
  deadEnd: boolean;
  /** When its newest attempt finished. */
  at: number;
}
export type PlaybookSection = 'worked' | 'failed' | 'avoid' | 'env' | 'note';
export interface PlaybookEntry {
  id: number;
  task: string;
  section: PlaybookSection;
  text: string;
  source: 'auto' | 'lead' | 'owner' | 'memory' | 'team';
  refs: number[];
  created: number;
  updated: number;
}
export interface TranscriptEntry {
  at: number;
  role: 'user' | 'assistant' | 'tool' | 'error';
  text: string;
  tool?: string;
}
export interface TimelineItem {
  seq: number;
  at: number;
  type: string;
  text: string;
}
/** One item of a metric that reports per-item results (a test, a task, a case). */
export interface ItemRow {
  name: string;
  /** Mean on the unchanged code (calibration runs). */
  baseline: number | null;
  /** Mean on the current best version. */
  best: number | null;
  /** The most recent value measured. */
  latest: number | null;
  min: number;
  max: number;
  runs: number;
  /** The same value in every run: this item tells the metric nothing. */
  constant: boolean;
}
export interface ResearchSnapshot {
  task: TaskView;
  experiments: ExperimentView[];
  agents: AgentView[];
  notes: NoteView[];
  questions: QuestionView[];
  ideas: IdeaView[];
  findings: FindingView[];
  timeline: TimelineItem[];
  playbook: PlaybookEntry[];
  /** Per-item results, when the metric reports them (v0.13). */
  items?: ItemRow[];
  /** Recent notes from the metric (v0.13). */
  metricNotes?: { at: number; experiment: number | null; text: string }[];
  /** The most the run may spend, in dollars, when its spec sets a cost limit (0.29). */
  maxCost?: number;
  /** Shared model-provider pacing: how many agents may run, and any wait. */
  pace: { limit: number; cooldownUntil: number };
  seq: number;
}

// Goals MyPi can measure in a repository (0.32, STEP6 R2 to R7): what `research/goals` answers, as
// `mypi try` and the first-run page show it. Pure, so the page in MyPi Cloud says it the same way.

/** One goal the finder measured: a ready spec and its helper files, with its value and noise. */
export interface GoalView {
  name: string;
  kind: 'optimize' | 'build';
  /** A short goal: "Make the tests faster". */
  title: string;
  /** One line on why it is worth doing. */
  why: string;
  text: string;
  files: { path: string; content: string }[];
  /** The mean of the measured runs (a Build: 0, it fails now). */
  value: number;
  sd: number;
  /** Seconds per measure. */
  seconds: number;
  runs: number[];
  unit: string;
  direction: 'minimize' | 'maximize';
}
/** The goal the finder measures now (0.32): "Make the tests faster", the 2nd of 4. */
export interface GoalProgressView {
  title: string;
  /** 1 for the first goal; 0 while it still reads the repository. */
  n: number;
  of: number;
}
export interface GoalReportView {
  repo: string;
  /** At most three, best first. */
  goals: GoalView[];
  dropped: { title: string; reason: string }[];
  /** Why the repository cannot be measured as it is, each with a fix. */
  problems: { message: string; fix: string }[];
  /** One sentence: "Found 2 goals in 3 min 10 s." */
  line: string;
  ms: number;
  /**
   * Still measuring (0.32, asked with `wait: false`): the goal it measures now, and `line` says
   * so. Ask again with `job` for the next step, or the report.
   */
  measuring?: GoalProgressView;
  /** The measurement to ask about again (0.32). */
  job?: string;
  /** When it was measured (0.32). */
  measuredAt?: number;
  /** Kept from an earlier measure of the same commit, with no change since (0.32). */
  reused?: boolean;
}
/** "Measuring "Make the tests faster" (2 of 4)…": what the goal finder measures now (0.32). */
export function measuringLine(p: GoalProgressView): string {
  return p.n ? `Measuring "${p.title}" (${p.n} of ${p.of})…` : 'Reading the repository…';
}
/** "Measured 12 min ago": a report kept from an earlier measure (0.32). */
export function measuredAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? 'Measured under a minute ago' : `Measured ${minutes} min ago`;
}
const goalNumber = (x: number) => Number(x.toPrecision(3)).toString();
/** A value with its unit, as the goal's why says it: "12.3 s", "71%", "42 problems". */
export function goalValue(value: number, unit: string): string {
  if (unit === '%') return `${goalNumber(value)}%`;
  if (unit === 'problems')
    return `${Math.round(value)} problem${Math.round(value) === 1 ? '' : 's'}`;
  // A benchmark's throughput (0.32): "14,100,000 ops/sec".
  if (unit === 'ops/sec') return `${Number(value.toPrecision(3)).toLocaleString('en-US')} ops/sec`;
  return unit ? `${goalNumber(value)} ${unit}` : goalNumber(value);
}
/**
 * "1.87 s, noise ± 0.004 s over 3 runs, 2 s per measure" or "fails now, 0.4 s per run". The noise
 * names its runs (0.32): a run measures its own over more, so the two can be compared.
 */
export function goalLine(
  goal: Pick<GoalView, 'kind' | 'value' | 'sd' | 'seconds' | 'unit'> & { runs?: number[] },
) {
  const per = `${goalNumber(goal.seconds)} s per ${goal.kind === 'build' ? 'run' : 'measure'}`;
  if (goal.kind === 'build') return `fails now, ${per}`;
  const over = goal.runs && goal.runs.length > 1 ? ` over ${goal.runs.length} runs` : '';
  const noise =
    goal.sd > 0
      ? `noise ± ${goal.unit === '%' ? `${goalNumber(goal.sd)}%` : goalValue(goal.sd, goal.unit === 'problems' ? '' : goal.unit)}${over}`
      : 'no noise';
  return `${goalValue(goal.value, goal.unit)}, ${noise}, ${per}`;
}
/**
 * Where a run's spec stays, and what to do with it (0.32): MyPi leaves `.mypi/` in the repository,
 * untracked. Said by `mypi try` when a run starts, and by What next when it has finished.
 */
export const specKeptLine = (name: string) =>
  `MyPi keeps this run's spec in \`.mypi/research/${name}.md\`. Commit \`.mypi/\` to run it again later, or add \`.mypi/\` to .gitignore.`;
type Goal = Pick<GoalView, 'name' | 'text' | 'files'>;
/** The goal under another name: its spec and its helper files move to that name's folder. */
function renameGoal(goal: Goal, name: string): Goal {
  const from = `.mypi/research/${goal.name}/`;
  const to = `.mypi/research/${name}/`;
  return {
    name,
    text: goal.text.split(from).join(to),
    files: goal.files.map((f) => ({ path: f.path.replace(from, to), content: f.content })),
  };
}
/**
 * The name to start a goal under: its own, or with `-2`, `-3` when a file it would write already
 * says something else (`differs`). A spec or a helper file is never written over. Null: no free
 * name in 99 tries.
 */
export function freeGoalName(
  goal: Goal,
  differs: (path: string, content: string) => boolean,
): Goal | null {
  for (let i = 1; i < 100; i++) {
    const renamed = renameGoal(goal, i === 1 ? goal.name : `${goal.name}-${i}`);
    if (
      !differs(`.mypi/research/${renamed.name}.md`, renamed.text) &&
      renamed.files.every((f) => !differs(f.path, f.content))
    )
      return renamed;
  }
  return null;
}
