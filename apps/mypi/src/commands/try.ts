import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createSample, goalValue, repoRoot, type FoundGoal, type GoalReport } from '@mypi/research';
import {
  attemptResult,
  runState,
  truncate,
  UserError,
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
/**
 * Who does the work: the agent asked for, else the research-model setting's, else the first that
 * is ready of Claude Code, Codex and Pi with a model. `send` is what the launch names: Pi by its
 * model, so a setting for another agent does not take over; nothing when the setting decides.
 */
export function pickAgent(
  agents: AgentReady[],
  setting: string | null | undefined,
  asked?: string,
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
  if (asked) {
    const name = asked as AgentName;
    return entry(name)?.ready
      ? { ok: true, agent: name, label: label(name), send: send(name) }
      : notReady(name);
  }
  if (setting) {
    const name: AgentName = setting.startsWith('claude-code/')
      ? 'claude-code'
      : setting.startsWith('codex/')
        ? 'codex'
        : 'pi';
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

const fmt = (x: number) => Number(x.toPrecision(3)).toString();
/** "1.87 s, noise ± 0.004 s, 2 s per measure" or "fails now, 0.4 s per run". */
export function goalLine(goal: FoundGoal): string {
  const per = `${fmt(goal.seconds)} s per ${goal.kind === 'build' ? 'run' : 'measure'}`;
  if (goal.kind === 'build') return `fails now, ${per}`;
  const noise =
    goal.sd > 0
      ? `noise ± ${goal.unit === '%' ? `${fmt(goal.sd)}%` : goalValue(goal.sd, goal.unit === 'problems' ? '' : goal.unit)}`
      : 'no noise';
  return `${goalValue(goal.value, goal.unit)}, ${noise}, ${per}`;
}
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
 * something else. A spec or a helper file is never written over.
 */
export function freeName(repo: string, goal: Pick<FoundGoal, 'name' | 'text' | 'files'>) {
  for (let i = 1; i < 100; i++) {
    const name = i === 1 ? goal.name : `${goal.name}-${i}`;
    const renamed = renameGoal(goal, name);
    const same = (path: string, content: string) =>
      !existsSync(join(repo, path)) || readFileSync(join(repo, path), 'utf8') === content;
    if (
      same(`.mypi/research/${name}.md`, renamed.text) &&
      renamed.files.every((f) => same(f.path, f.content))
    )
      return renamed;
  }
  throw new UserError(`Too many specs named ${goal.name} in this repository.`);
}
function renameGoal(goal: Pick<FoundGoal, 'name' | 'text' | 'files'>, name: string) {
  const from = `.mypi/research/${goal.name}/`;
  const to = `.mypi/research/${name}/`;
  return {
    name,
    text: goal.text.split(from).join(to),
    files: goal.files.map((f) => ({ path: f.path.replace(from, to), content: f.content })),
  };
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
const clock = () => new Date().toLocaleTimeString();
/** "test seconds 1.87 → 1.2 (-35.8%)": a run's best so far against its baseline. */
const gain = (t: TaskView) => {
  if (t.baseline === null || t.best === null) return t.metricName ?? '';
  const pct = t.baseline
    ? ` (${(((t.best - t.baseline) / Math.abs(t.baseline)) * 100).toFixed(1)}%)`
    : '';
  return `${t.metricName ?? 'metric'} ${fmt(t.baseline)} → ${fmt(t.best)}${pct}`;
};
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
    const now = `${state.label}${t.focus?.headline ? `: ${t.focus.headline}` : ''}`;
    if (now !== last) {
      out(`${clock()}  ${now}`);
      if (state.label === 'needs you')
        out(`  It asks you something: \`${COMMAND} research inbox ${t.name}\`.`);
      last = now;
    }
    for (const e of experiments.filter((x) => x.status !== 'running' && !shown.has(x.n))) {
      shown.add(e.n);
      const value = e.metric !== null ? ` ${fmt(e.metric)}` : '';
      out(
        `${clock()}  attempt ${e.n}: ${attemptResult(e, t.direction).label}${value} · ${truncate(e.hypothesis ?? e.note ?? '', 80)}`,
      );
    }
    if (t.kept > 0) {
      out(t.kind === 'build' ? 'Kept a change: the tests pass now.' : `Kept a change: ${gain(t)}.`);
      if (!['done', 'failed', 'stopped'].includes(t.state))
        out(
          `The run goes on in the background. Watch it with \`${COMMAND} research status ${t.name} --follow\`.`,
        );
      return;
    }
    if (['done', 'failed', 'stopped'].includes(t.state)) {
      out(t.focus?.headline ?? `${state.label}: ${t.name}`);
      if (state.reason) out(`  ${truncate(state.reason.replace(/\s+/g, ' '), 200)}`);
      out(`What was tried: \`${COMMAND} research report ${t.name}\`.`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
}

export async function tryCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json', 'sample', 'no-follow']);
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
  const agent = pickAgent(models.agents, settings.researchModel, asked);
  if (!agent.ok)
    throw new UserError(
      'No agent is ready to do the work, so nothing ran.',
      agent.lines.map((line) => `  ${line}`).join('\n'),
    );
  say(`${agent.label} will do the work.`);
  // 3. The goals, measured in a copy.
  say(`Measuring goals in ${repo} … (this takes a few minutes)`);
  const report = await call<GoalReport>(context, '/research/goals', { repo }, 10 * 60_000);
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
  // 6. Where to see it.
  const page = await call<{ url: string }>(context, '/ui/open')
    .then(({ url }) => `${url.split('#')[0]}#/research/${encodeURIComponent(task.id)}`)
    .catch(() => null);
  if (flags.json) {
    out(JSON.stringify({ report, task, page }, null, 2));
    return;
  }
  out(
    [
      `${started.resumed ? 'Resumed' : 'Started'} "${task.name}": ${report.goals[n - 1]!.title.toLowerCase()}, with ${agent.label}.`,
      `It writes .mypi/research/${task.name}.md and tries up to ${task.maxExperiments ?? 10} changes in about 30 minutes.`,
      ...(page ? [`Its page: ${page} (if the browser asks, run \`${COMMAND} ui\` once).`] : []),
      `Watch it: \`${COMMAND} research status ${task.name} --follow\`, or in the browser with \`${COMMAND} ui\`.`,
    ].join('\n'),
  );
  // 7. Follow it to its first kept change, unless asked not to.
  if (!flags.values.has('no-follow')) await follow(context, task);
}
