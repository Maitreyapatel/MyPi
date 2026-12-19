import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createSample, repoRoot, type FoundGoal, type GoalReport } from '@mypi/research';
import {
  agentsSaid,
  agentsSaidLine,
  attemptResult,
  freeGoalName,
  goalLine,
  measuredAgo,
  measuringLine,
  noteWords,
  readableNumber,
  runState,
  specKeptLine,
  startToBest,
  truncate,
  UserError,
  waitsForProvider,
  type ExperimentView,
  type TaskView,
} from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { flag, out, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';

/**
 * `mypi try` (0.32, STEP6 R7): the newcomer's path in a terminal. Which agent does the work, the
 * goals MyPi can measure in this repository with their values and noise, then a small first run
 * of the one picked, followed until its first kept change.
 */
type AgentName = 'pi' | 'claude-code' | 'codex';
const AGENTS: AgentName[] = ['pi', 'claude-code', 'codex'];
export interface AgentReady {
  agent: string;
  label: string;
  ready: boolean;
  why?: string;
  /** Pi's model, as /sessions/models gives it. */
  default?: string | null;
  models?: { id: string }[];
}
export type AgentPick =
  | { ok: true; agent: AgentName; label: string; send: string | undefined }
  | { ok: false; lines: string[] };
/** The agent a model reference names: `codex/…`, `claude-code/…`, else a Pi model. */
const agentOf = (ref: string): AgentName =>
  ref.startsWith('claude-code/') ? 'claude-code' : ref.startsWith('codex/') ? 'codex' : 'pi';
/**
 * Who does the work: the model asked for (0.32), which names its agent; else the agent asked for;
 * else the research-model setting's; else the first that is ready of Claude Code, Codex and Pi
 * with a model. `send` is what the launch names: the model asked for, or Pi by its model so a
 * setting for another agent does not take over; nothing when the setting decides.
 */
export function pickAgent(
  agents: AgentReady[],
  setting: string | null | undefined,
  asked?: string,
  model?: string,
): AgentPick {
  if (asked !== undefined && !AGENTS.includes(asked as AgentName))
    throw new UserError(`"${asked}" is not an agent MyPi knows.`, 'Use pi, claude-code or codex.');
  const entry = (name: AgentName) => agents.find((a) => a.agent === name);
  const label = (name: AgentName) => entry(name)?.label ?? name;
  // Pi's default model only when it can be used here: else the first one that can.
  const piModel = () => {
    const ids = entry('pi')?.models?.map((m) => m.id) ?? [];
    const own = entry('pi')?.default;
    return own && ids.includes(own) ? own : ids[0];
  };
  const send = (name: AgentName) => (name === 'pi' ? piModel() : name);
  const notReady = (name: AgentName, because = '') => ({
    ok: false as const,
    lines: [`${label(name)} is not ready${because}: ${entry(name)?.why ?? 'it cannot run here.'}`],
  });
  if (model !== undefined) {
    // A bare agent is its own default model, as the launch takes it.
    const ref = model === 'claude-code' || model === 'codex' ? `${model}/default` : model;
    const name = agentOf(ref);
    if (asked !== undefined && asked !== name)
      throw new UserError(
        `${ref} is a model for ${label(name)}, not ${label(asked as AgentName)}.`,
        'Leave out --agent: the model names its agent.',
      );
    if (!entry(name)?.ready) return notReady(name);
    const ids = entry(name)?.models?.map((m) => m.id) ?? [];
    if (!ids.includes(ref))
      throw new UserError(
        `${label(name)} has no model ${ref} here.`,
        ids.length ? `Use one of: ${ids.slice(0, 8).join(', ')}.` : undefined,
      );
    return { ok: true, agent: name, label: label(name), send: ref };
  }
  if (asked) {
    const name = asked as AgentName;
    return entry(name)?.ready
      ? { ok: true, agent: name, label: label(name), send: send(name) }
      : notReady(name);
  }
  if (setting) {
    const name = agentOf(setting);
    return entry(name)?.ready
      ? { ok: true, agent: name, label: label(name), send: undefined }
      : notReady(name, ' (the research-model setting names it)');
  }
  const first = (['claude-code', 'codex', 'pi'] as const).find((name) => entry(name)?.ready);
  if (first) return { ok: true, agent: first, label: label(first), send: send(first) };
  return {
    ok: false,
    lines: agents.map((a) => `${a.label}: ${a.why ?? 'it cannot run here.'}`),
  };
}

/** "1,436", "0.207": three significant digits, whole from 1,000 up (0.32). */
const fmt = readableNumber;
// "1.87 s, noise ± 0.004 s, 2 s per measure": worded once, for the first-run page too (0.32).
export { goalLine };
/** The goals found, numbered, then what was dropped and any problem with its fix. */
export function reportLines(report: GoalReport): string[] {
  return [
    report.line,
    ...report.goals.flatMap((goal, i) => [
      `  ${i + 1}. ${goal.title}: ${goalLine(goal)}`,
      `     ${goal.why}`,
    ]),
    ...(report.dropped.length
      ? [
          `Left out: ${report.dropped.map((d) => `${d.title} (${d.reason.replace(/\.$/, '')})`).join('; ')}.`,
        ]
      : []),
    ...report.problems.map((p) => `Problem: ${p.message} ${p.fix}`),
  ];
}

/**
 * The name to start a goal under: its own, or with `-2`, `-3` when a spec of that name says
 * something else. A spec or a helper file is never written over (the page does the same).
 */
export function freeName(repo: string, goal: Pick<FoundGoal, 'name' | 'text' | 'files'>) {
  const differs = (path: string, content: string) =>
    existsSync(join(repo, path)) && readFileSync(join(repo, path), 'utf8') !== content;
  const free = freeGoalName(goal, differs);
  if (!free) throw new UserError(`Too many specs named ${goal.name} in this repository.`);
  return free;
}

/** Ask which goal to start; the first unless another number is typed. */
async function askGoal(count: number): Promise<number> {
  for (;;) {
    process.stdout.write('Start which goal? [1] ');
    const answer = await new Promise<string>((resolve) =>
      process.stdin.once('data', (data) => resolve(String(data))),
    );
    process.stdin.pause();
    const text = answer.trim();
    if (!text) return 1;
    const n = Number(text);
    if (Number.isInteger(n) && n >= 1 && n <= count) return n;
    out(`Pick a number from 1 to ${count}.`);
  }
}

interface Snapshot {
  task: TaskView;
  experiments: ExperimentView[];
}
/**
 * The goals, as the service measures them (0.32): each goal as it starts, and a report kept from
 * an earlier measure of the same commit at once, saying how old it is. `--fresh` measures again.
 */
async function measureGoals(
  context: Parameters<typeof call>[0],
  repo: string,
  fresh: boolean,
  say: (text: string) => void,
): Promise<GoalReport> {
  const ask = (body: Record<string, unknown>) =>
    call<GoalReport>(context, '/research/goals', { repo, wait: false, ...body }, 10 * 60_000);
  let report = await ask(fresh ? { fresh: true } : {});
  if (report.reused && report.measuredAt) {
    say(`${measuredAgo(report.measuredAt)}; \`--fresh\` measures again.`);
    return report;
  }
  say(`Measuring goals in ${repo} … (this takes a few minutes)`);
  let shown = '';
  while (report.measuring && report.job) {
    const line = report.measuring.n ? `  ${measuringLine(report.measuring)}` : '';
    if (line && line !== shown) say((shown = line));
    await new Promise((resolve) => setTimeout(resolve, 500));
    report = await ask({ job: report.job });
  }
  return report;
}
const clock = () => new Date().toLocaleTimeString();
/**
 * "test seconds 1.87 → 1.2 (-35.8%)": a run's best so far against its baseline, read side by side
 * (0.32), so a best never reads as a different start.
 */
export const gainLine = (t: Pick<TaskView, 'metricName' | 'baseline' | 'best'>) => {
  if (t.baseline === null || t.best === null) return t.metricName ?? '';
  const pct = t.baseline
    ? ` (${(((t.best - t.baseline) / Math.abs(t.baseline)) * 100).toFixed(1)}%)`
    : '';
  return `${t.metricName ?? 'metric'} ${startToBest(t.baseline, t.best)}${pct}`;
};
/** "attempt 3: no real gain 1,436 · The agent gave up: …": an attempt as people read it (0.32). */
export const attemptLine = (e: ExperimentView, direction: TaskView['direction']) =>
  `attempt ${e.n}: ${attemptResult(e, direction).label}${e.metric !== null ? ` ${fmt(e.metric)}` : ''} · ${truncate(e.hypothesis ?? noteWords(e.note ?? ''), 80)}`;
/**
 * What `mypi try` says once the run has ended: its headline, why it stopped, and where to read what
 * was tried. A run that failed (0.32) ends with its error and what to do, and `mypi try` exits 1.
 * A run that kept nothing (0.32) also says why its agents withdrew their attempts, when they did.
 */
export function endLines(t: TaskView, experiments: readonly ExperimentView[] = []): string[] {
  const state = runState(t);
  if (t.state === 'failed') return [t.error ?? `"${t.name}" failed.`];
  const headline = t.focus?.headline ?? `${state.label}: ${t.name}`;
  const said = t.kept === 0 ? agentsSaid(experiments) : null;
  return [
    headline,
    ...(said && !headline.includes(said) ? [agentsSaidLine(said)] : []),
    ...(state.reason ? [`  ${truncate(state.reason.replace(/\s+/g, ' '), 200)}`] : []),
    `What was tried: \`${COMMAND} research report ${t.name}\`.`,
  ];
}
/** Short progress lines until the first kept change or the end, then the headline. */
async function follow(context: Parameters<typeof call>[0], task: TaskView) {
  process.once('SIGINT', () => {
    out(`\nStopped watching. The run goes on: \`${COMMAND} research status ${task.name}\`.`);
    process.exit(0);
  });
  const shown = new Set<number>();
  let last = '';
  for (;;) {
    const { task: t, experiments } = await call<Snapshot>(context, '/research/snapshot', {
      task: task.id,
    });
    const state = runState(t);
    // Waiting for the provider (0.32): "running: Waiting for the provider until 8:51 AM; …".
    const said = waitsForProvider(t) ? state.reason : t.focus?.headline;
    const now = `${state.label}${said ? `: ${said}` : ''}`;
    if (now !== last) {
      out(`${clock()}  ${now}`);
      if (state.label === 'needs you')
        out(`  It asks you something: \`${COMMAND} research inbox ${t.name}\`.`);
      last = now;
    }
    for (const e of experiments.filter((x) => x.status !== 'running' && !shown.has(x.n))) {
      shown.add(e.n);
      out(`${clock()}  ${attemptLine(e, t.direction)}`);
    }
    if (t.kept > 0) {
      out(
        t.kind === 'build'
          ? 'Kept a change: the tests pass now.'
          : `Kept a change: ${gainLine(t)}.`,
      );
      if (!['done', 'failed', 'stopped'].includes(t.state))
        out(
          `The run goes on in the background. Watch it with \`${COMMAND} research status ${t.name} --follow\`.`,
        );
      return;
    }
    if (['done', 'failed', 'stopped'].includes(t.state)) {
      out(endLines(t, experiments).join('\n'));
      if (t.state === 'failed') process.exitCode = 1;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
}

export async function tryCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json', 'sample', 'no-follow', 'fresh']);
  const context = await contexts.require(flag(flags, 'context'));
  const say = (text: string) => {
    if (!flags.json) out(text);
  };
  // 1. The repository: this one, or the sample.
  let repo: string;
  if (flags.values.has('sample')) {
    const made = await createSample(join(process.env.HOME ?? homedir(), 'mypi-sample'));
    repo = made.dir;
    say(`${made.created ? 'Made' : 'Using'} the sample project in ${repo}.`);
  } else {
    try {
      repo = await repoRoot(process.cwd());
    } catch {
      throw new UserError(
        'MyPi tries goals in a git repository, and this folder is not in one.',
        `Run it in your project, or try the sample: \`${COMMAND} try --sample\`.`,
      );
    }
  }
  // 2. An agent that can do the work, before anything runs.
  const [models, settings] = await Promise.all([
    call<{ agents: AgentReady[] }>(context, '/sessions/models'),
    call<{ researchModel?: string | null }>(context, '/memory/settings'),
  ]);
  const asked = flag(flags, 'agent');
  if (flags.values.get('agent') === true)
    throw new UserError('Name the agent: --agent pi, claude-code or codex.');
  const model = flag(flags, 'model');
  if (flags.values.get('model') === true)
    throw new UserError('Name the model: --model codex/MODEL, claude-code/MODEL or a Pi model.');
  const agent = pickAgent(models.agents, settings.researchModel, asked, model);
  if (!agent.ok)
    throw new UserError(
      'No agent is ready to do the work, so nothing ran.',
      agent.lines.map((line) => `  ${line}`).join('\n'),
    );
  say(`${agent.label} will do the work.`);
  // 3. The goals, measured in a copy, or kept from the last measure of this commit.
  const report = await measureGoals(context, repo, flags.values.has('fresh'), say);
  // 4. What was found.
  if (!flags.json) out(reportLines(report).join('\n'));
  if (!report.goals.length) {
    if (flags.json) out(JSON.stringify({ report }, null, 2));
    else if (!report.problems.length)
      out(
        [
          `Describe your goal: \`${COMMAND} research setup "make the build faster"\`.`,
          ...(flags.values.has('sample')
            ? []
            : [`Or try the sample: \`${COMMAND} try --sample\`.`]),
        ].join('\n'),
      );
    process.exitCode = 1;
    return;
  }
  const pick = flag(flags, 'pick');
  let n: number;
  if (pick !== undefined) {
    n = Number(pick);
    if (!Number.isInteger(n) || n < 1 || n > report.goals.length)
      throw new UserError(
        `There is no goal ${pick}.`,
        `Pick a number from 1 to ${report.goals.length}.`,
      );
  } else if (process.stdin.isTTY && process.stdout.isTTY && !flags.json)
    n = await askGoal(report.goals.length);
  else {
    if (flags.json) out(JSON.stringify({ report }, null, 2));
    else out(`Start one with \`${COMMAND} try --pick N\`.`);
    return;
  }
  // 5. Start it, never over a spec that says something else.
  const goal = freeName(repo, report.goals[n - 1]!);
  const started = await call<{ task: TaskView; resumed: boolean }>(context, '/research/launch', {
    repo,
    name: goal.name,
    text: goal.text,
    files: goal.files,
    mode: 'auto',
    agents: 2,
    ...(agent.send ? { agent: agent.send } : {}),
  });
  const task = started.task;
  // Get started's ticks reach the server when Today is read or `mypi status` runs (0.32.1): this
  // computer now has an agent and a run, so they go for someone who stays in the terminal too.
  const ticked = call(context, '/home', {}, 15_000).catch(() => null);
  // 6. Where to see it: a link with its one-time ticket, good for 15 minutes (0.32). It used to
  // leave the ticket out, so a browser not yet signed in said "expired" at once.
  const run = `/research/${encodeURIComponent(task.id)}`;
  const page = await call<{ url: string }>(context, '/ui/open', { page: run, minutes: 15 })
    // A service from before 0.32 makes a link to Today: the run's page as before, without a ticket.
    .then(({ url }) => (url.includes(`#${run}`) ? url : `${url.split('#')[0]}#${run}`))
    .catch(() => null);
  await ticked;
  if (flags.json) {
    out(JSON.stringify({ report, task, page }, null, 2));
    return;
  }
  out(
    [
      `${started.resumed ? 'Resumed' : 'Started'} "${task.name}": ${report.goals[n - 1]!.title.toLowerCase()}, with ${agent.label}.`,
      `It tries up to ${task.maxExperiments ?? 10} changes in about 30 minutes.`,
      // MyPi leaves .mypi/ untracked (0.32): what to do with it, as What next says it.
      specKeptLine(task.name),
      ...(page
        ? [
            // "Opens once" read as a browser that would open by itself (0.32).
            `Its page: ${page} (this link signs this browser in once, within 15 minutes; later, run \`${COMMAND} ui\`).`,
          ]
        : []),
      `Watch it: \`${COMMAND} research status ${task.name} --follow\`, or in the browser with \`${COMMAND} ui\`.`,
    ].join('\n'),
  );
  // 7. Follow it to its first kept change, unless asked not to.
  if (!flags.values.has('no-follow')) await follow(context, task);
}
