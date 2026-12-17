import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  Board,
  groupTried,
  Measurements,
  parseSpec,
  runCoordinator,
  TaskStore,
  triedRows,
  type AgentOptions,
  type AgentResult,
} from '@mypi/research';
import type { ExperimentView } from '@mypi/shared';
import { empty } from './research.js';
import { git, gitRepo, tempDir } from './tmp.js';

/**
 * The research bench: the real coordinator against a simulated metric whose true effects are
 * known. Each scripted change switches on one planted effect (a win, a do-nothing change or a
 * harmful one) by adding `effects/<id>.on`, so changes never conflict and stack on a newer best.
 * The metric draws its noise from a PRNG keyed by the seed, the version and how many times that
 * version was measured, so each version's runs are reproducible whatever the timing.
 */
export interface Effect {
  id: string;
  kind: 'win' | 'null' | 'harm';
  /** Normal model: added to the mean. */
  shift?: number;
  /** Bernoulli model: added to each task's pass rate. Timing model: each task's factor ('*' = all). */
  items?: Record<string, number>;
}
export type Model =
  | { kind: 'normal'; base: number; sd: number }
  | { kind: 'bernoulli'; rates: Record<string, number>; trials: number }
  | { kind: 'timing'; base: Record<string, number>; shared: number; perItem: number };
export interface Scenario {
  name: string;
  direction: 'minimize' | 'maximize';
  model: Model;
  effects: Effect[];
  /** `min improvement:` in the spec, if any. */
  minImprovement?: string;
  agents?: number;
  slots?: number;
  /** Plan as if each metric run took this long (a slow benchmark). */
  assumeRunMs?: number;
  hours?: number;
  /**
   * A slow metric's real limit is measuring time: after this many metric runs the scripted agents
   * stop changing anything (each later experiment is "no changes"). The agents keep cycling
   * through the changes until then, so a cheaper keep rule gets to try more of them.
   */
  runBudget?: number;
}
export interface SimResult {
  scenario: string;
  seed: number;
  winsPlanted: number;
  wins: number;
  nullsKept: number;
  harmKept: number;
  trueGain: number;
  reportedGain: number;
  verdict: string | null;
  confirmedEffect: number | null;
  metricRuns: number;
  experiments: number;
  wallMs: number;
  cost: number;
  notes: string[];
  calibrationRuns: number;
  /** Where the final noise estimate came from (baseline, pooled or tasks). */
  noiseSource: string | null;
}

const METRIC = `const fs = require('fs'); const path = require('path');
const sim = JSON.parse(fs.readFileSync(path.join(__dirname, 'sim.json'), 'utf8'));
const active = fs.existsSync('effects')
  ? fs.readdirSync('effects').filter((f) => f.endsWith('.on')).map((f) => f.slice(0, -3)).sort()
  : [];
let h = 2166136261;
for (const ch of sim.seed + '|' + (active.join('+') || 'base')) {
  h ^= ch.charCodeAt(0);
  h = Math.imul(h, 16777619) >>> 0;
}
const dir = path.join(sim.state, h.toString(16));
fs.mkdirSync(dir, { recursive: true });
let k = 0;
for (;; k++) { try { fs.closeSync(fs.openSync(path.join(dir, String(k)), 'wx')); break; } catch {} }
let s = (h ^ Math.imul(k + 1, 2654435761)) >>> 0;
const rand = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
const on = sim.effects.filter((e) => active.includes(e.id));
const m = sim.model;
let score;
let items = null;
if (m.kind === 'normal') score = m.base + on.reduce((a, e) => a + (e.shift || 0), 0) + m.sd * gauss();
else if (m.kind === 'bernoulli') {
  items = {};
  for (const [t, p0] of Object.entries(m.rates)) {
    const p = Math.min(1, Math.max(0, p0 + on.reduce((a, e) => a + ((e.items || {})[t] || 0), 0)));
    let n = 0;
    for (let i = 0; i < m.trials; i++) if (rand() < p) n++;
    items[t] = n;
  }
  score = Object.values(items).reduce((a, b) => a + b, 0);
} else {
  const shock = 1 + m.shared * gauss();
  items = {};
  for (const [t, b] of Object.entries(m.base)) {
    const f = on.reduce((a, e) => a * ((e.items || {})[t] ?? (e.items || {})['*'] ?? 1), 1);
    items[t] = b * f * shock * (1 + m.perItem * gauss());
  }
  score = Object.values(items).reduce((a, b) => a + b, 0);
}
console.log(JSON.stringify(items ? { score, per_task: items } : { score }));
`;

/** The expected score of a version with these effects on (no noise). */
export function truth(model: Model, effects: Effect[], on: string[]): number {
  const active = effects.filter((e) => on.includes(e.id));
  if (model.kind === 'normal') return model.base + active.reduce((a, e) => a + (e.shift ?? 0), 0);
  if (model.kind === 'bernoulli')
    return Object.entries(model.rates).reduce((sum, [t, p0]) => {
      const p = Math.min(1, Math.max(0, p0 + active.reduce((a, e) => a + (e.items?.[t] ?? 0), 0)));
      return sum + model.trials * p;
    }, 0);
  return Object.entries(model.base).reduce(
    (sum, [t, b]) =>
      sum + b * active.reduce((a, e) => a * (e.items?.[t] ?? e.items?.['*'] ?? 1), 1),
    0,
  );
}
/** A seeded shuffle (the order the scripted agents try the changes in). */
function shuffled<T>(items: T[], seed: number): T[] {
  let s = (seed * 2654435761) >>> 0 || 1;
  const rand = () => ((s = Math.imul(s ^ (s >>> 13), 1103515245) + 12345) >>> 0) / 4294967296;
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
/** Metric runs so far (each run claims one file in the state folder). */
async function runsSoFar(state: string): Promise<number> {
  let n = 0;
  for (const dir of await readdir(state).catch(() => [] as string[]))
    n += (await readdir(join(state, dir)).catch(() => [])).length;
  return n;
}
/**
 * Scripted agents: experiment n switches on the n-th change of a seeded order, then submits. Every
 * other one also says the score it expects (the change alone, without noise), as a real agent may.
 */
function simAgent(
  order: Effect[],
  state: string,
  runBudget: number | undefined,
  alone: (effect: Effect) => number,
) {
  return async (o: AgentOptions): Promise<AgentResult> => {
    const n = Number(/Experiment (\d+) of/.exec(o.prompt)![1]);
    const effect = order[(n - 1) % order.length]!;
    const spent = runBudget !== undefined && (await runsSoFar(state)) >= runBudget;
    await mkdir(join(o.cwd, 'effects'), { recursive: true });
    if (!spent) await writeFile(join(o.cwd, 'effects', `${effect.id}.on`), '1\n');
    const submit = o.tools.find((t) => t.name === 'submit_experiment')!;
    await submit.execute(
      'call',
      {
        hypothesis: effect.id,
        summary: '',
        next_ideas: [],
        ...(n % 2 ? { expected: alone(effect) } : {}),
      },
      undefined,
      undefined,
      undefined as never,
    );
    return { ...empty(), usage: { input: 1000, output: 200, cost: 0.1 } };
  };
}
const specText = (s: Scenario, items: boolean, experiments?: number) => `# Goal
Improve the simulated score.

# Metric
command: node sim-metric.cjs
parse: json:score
direction: ${s.direction}
${items ? 'items: json:per_task\n' : ''}${s.minImprovement ? `min improvement: ${s.minImprovement}\n` : ''}
# Scope
editable: effects/**
read-only: sim-metric.cjs, sim.json

# Budget
experiments: ${experiments ?? (s.runBudget ? s.effects.length * 3 : s.effects.length)}   agents: ${s.agents ?? 1}   metric slots: ${s.slots ?? 1}   hours: ${s.hours ?? 4}   plateau: 100
`;

/** The coordinator as the bench runs it: short ticks and retries, a stand-in model. */
const coordinate = (
  task: string,
  dir: string,
  db: { store: TaskStore; board: Board },
  agent: (o: AgentOptions) => Promise<AgentResult>,
  s: Scenario,
) =>
  runCoordinator(task, {
    store: db.store,
    board: db.board,
    artifacts: join(dir, 'research'),
    worktrees: join(dir, 'worktrees'),
    agentDir: join(dir, 'agent'),
    model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
    protect: [],
    tickMs: 10,
    retry: { retryMs: 5, waits: [5, 5] },
    agent,
    ...(s.assumeRunMs ? { assumeRunMs: s.assumeRunMs } : {}),
  });
/** One run of a scenario with one seed, scored against the truth. */
export async function runScenario(s: Scenario, seed: number): Promise<SimResult> {
  const dir = await tempDir('mypi-bench-');
  try {
    const state = join(dir.path, 'state');
    await mkdir(state, { recursive: true });
    const items = s.model.kind !== 'normal';
    const repo = await gitRepo(join(dir.path, 'sim'), {
      'sim-metric.cjs': METRIC,
      'sim.json': JSON.stringify({ seed, state, model: s.model, effects: s.effects }),
      'effects/.keep': '',
    });
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const store = new TaskStore(db);
    const board = new Board(db);
    const spec = parseSpec(specText(s, items), join(repo, '.mypi/research/sim.md'));
    const task = store.create({
      id: `bench-${s.name}-${seed}`,
      name: 'sim',
      project: null,
      repo,
      specPath: '.mypi/research/sim.md',
      specHash: 'h',
      spec,
      kind: 'optimize',
      isolation: 'worktree',
      direction: s.direction,
      agents: s.agents ?? 1,
      autonomy: 'full',
    });
    const started = Date.now();
    const final = await coordinate(
      task.id,
      dir.path,
      { store, board },
      simAgent(shuffled(s.effects, seed), state, s.runBudget, (effect) =>
        truth(s.model, s.effects, [effect.id]),
      ),
      s,
    );
    const wallMs = Date.now() - started;
    const experiments = store.experiments(task.id);
    const kind = (id: string | null) => s.effects.find((e) => e.id === id)?.kind;
    const kept = [
      ...new Set(experiments.filter((e) => e.status === 'kept').map((e) => e.hypothesis)),
    ].map(kind);
    const on = git(repo, 'ls-tree', '-r', '--name-only', final.bestCommit!, 'effects')
      .split('\n')
      .filter((f) => f.endsWith('.on'))
      .map((f) => f.slice('effects/'.length, -'.on'.length));
    const sign = s.direction === 'minimize' ? -1 : 1;
    const result: SimResult = {
      scenario: s.name,
      seed,
      winsPlanted: s.effects.filter((e) => e.kind === 'win').length,
      wins: kept.filter((k) => k === 'win').length,
      nullsKept: kept.filter((k) => k === 'null').length,
      harmKept: kept.filter((k) => k === 'harm').length,
      trueGain: sign * (truth(s.model, s.effects, on) - truth(s.model, s.effects, [])),
      reportedGain: sign * ((final.best ?? 0) - (final.baseline ?? 0)),
      verdict: final.confirmation?.verdict ?? null,
      confirmedEffect: final.confirmation?.effect ?? null,
      metricRuns: new Measurements(db).list(task.id).filter((r) => r.value !== null).length,
      experiments: experiments.length,
      wallMs,
      cost: final.cost ?? 0,
      notes: experiments.map((e) => `#${e.n} ${e.hypothesis}: ${e.status} ${e.note ?? ''}`.trim()),
      calibrationRuns: final.calibration?.runs.length ?? 0,
      noiseSource: final.noise?.source ?? null,
    };
    db.close();
    return result;
  } finally {
    await dir.cleanup();
  }
}

/**
 * What a prompt's "What was tried here" names (tried.ts): the change of each dead end and of each
 * kept change. A line is `- <change> — <numbers>`, or `- <cause>: <change> — …` with a cause.
 */
export function namedInPrompt(prompt: string) {
  const start = prompt.indexOf('# What was tried here');
  const block = start < 0 ? '' : prompt.slice(start).split('\n# ')[0]!;
  const keptAt = block.indexOf('\nKept in earlier runs');
  const changes = (text: string) =>
    new Set(
      text
        .split('\n')
        .filter((l) => l.startsWith('- '))
        .map((l) => l.slice(2).split(' — ')[0]!.split(': ').at(-1)!.trim()),
    );
  return {
    block: start >= 0,
    dead: changes(keptAt < 0 ? block : block.slice(0, keptAt)),
    kept: changes(keptAt < 0 ? '' : block.slice(keptAt)),
  };
}
/**
 * A scripted agent that reads its prompt: changes "What was tried here" names as kept come first,
 * then its own order without the dead ends it names. Otherwise it is `simAgent`.
 */
function readingAgent(order: Effect[], alone: (effect: Effect) => number) {
  return async (o: AgentOptions): Promise<AgentResult> => {
    const { dead, kept } = namedInPrompt(o.prompt);
    const plan = [
      ...order.filter((e) => kept.has(e.id)),
      ...order.filter((e) => !kept.has(e.id) && !dead.has(e.id)),
    ];
    const pick = plan.length ? plan : order;
    return simAgent(pick, '', undefined, alone)(o);
  };
}
export interface SecondRun {
  /** Its first prompt had "What was tried here". */
  sawBlock: boolean;
  /** Attempts until its best is as good as the first run's (true values); null: never. */
  toBest: number | null;
  /** Attempts at a change the first run recorded as a dead end. */
  deadEndsRetried: number;
  tried: string[];
}
export interface RepeatResult {
  seed: number;
  first: { tried: string[]; kept: string[]; deadEnds: string[]; best: number };
  withBlock: SecondRun;
  without: SecondRun;
}
/** The planted task the `repeat` scenario runs twice in one project (ADR 0009, F11). */
export const REPEAT: Scenario = {
  name: 'repeat',
  direction: 'maximize',
  model: { kind: 'normal', base: 10, sd: 0.12 },
  effects: [
    { id: 'win-small', kind: 'win', shift: 0.5 },
    { id: 'win-mid', kind: 'win', shift: 1 },
    { id: 'win-big', kind: 'win', shift: 2 },
    { id: 'harm', kind: 'harm', shift: -1 },
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `null${i + 1}`,
      kind: 'null' as const,
      shift: 0,
    })),
  ],
};
/**
 * Two runs of one planted task in one project and one memory. The first runs as the other
 * scenarios do, over half the changes; its measured attempts go into the record when they finish.
 * Then a second run whose agent reads its prompt, once in the project (the block in its prompt)
 * and once outside it (no block), each with the same order of its own.
 */
export async function runRepeat(seed: number, s: Scenario = REPEAT): Promise<RepeatResult> {
  const dir = await tempDir('mypi-bench-repeat-');
  try {
    const state = join(dir.path, 'state');
    await mkdir(state, { recursive: true });
    const repo = await gitRepo(join(dir.path, 'sim'), {
      'sim-metric.cjs': METRIC,
      'sim.json': JSON.stringify({ seed, state, model: s.model, effects: s.effects }),
      'effects/.keep': '',
    });
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const runs = { store: new TaskStore(db), board: new Board(db) };
    const alone = (effect: Effect) => truth(s.model, s.effects, [effect.id]);
    const sign = s.direction === 'minimize' ? -1 : 1;
    const start = (id: string, project: string | null, experiments: number) =>
      runs.store.create({
        id,
        name: id.split('-')[0]!,
        project,
        repo,
        specPath: '.mypi/research/sim.md',
        specHash: 'h',
        spec: parseSpec(specText(s, false, experiments), join(repo, '.mypi/research/sim.md')),
        kind: 'optimize',
        isolation: 'worktree',
        direction: s.direction,
        autonomy: 'full',
      });
    const effectsAt = (commit: string) =>
      git(repo, 'ls-tree', '-r', '--name-only', commit, 'effects')
        .split('\n')
        .filter((f) => f.endsWith('.on'))
        .map((f) => f.slice('effects/'.length, -'.on'.length));
    const project = 'bench-project';
    // The first run: half the changes, in its own order, without reading its prompt.
    const first = start(`first-${seed}`, project, s.effects.length / 2);
    const done = await coordinate(
      first.id,
      dir.path,
      runs,
      simAgent(shuffled(s.effects, seed), state, undefined, alone),
      s,
    );
    const best = truth(s.model, s.effects, effectsAt(done.bestCommit!));
    // Its dead ends, as the real record and grouping say.
    const findings = groupTried(triedRows(db, project).filter((r) => r.task === first.id));
    const deadEnds = findings.filter((f) => f.deadEnd).map((f) => f.rows[0]!.change);
    const second = async (id: string, inProject: boolean): Promise<SecondRun> => {
      const prompts: string[] = [];
      const reader = readingAgent(shuffled(s.effects, seed + 1000), alone);
      const task = start(id, inProject ? project : null, s.effects.length);
      const agent = (o: AgentOptions) => {
        prompts.push(o.prompt);
        return reader(o);
      };
      await coordinate(task.id, dir.path, runs, agent, s);
      const attempts = runs.store.experiments(task.id);
      return {
        sawBlock: namedInPrompt(prompts[0] ?? '').block,
        toBest: reach(attempts, (on) => sign * (truth(s.model, s.effects, on) - best) >= -1e-9),
        deadEndsRetried: attempts.filter((e) => deadEnds.includes(e.hypothesis ?? '')).length,
        tried: attempts.map((e) => `#${e.n} ${e.hypothesis}: ${e.status}`),
      };
    };
    const result: RepeatResult = {
      seed,
      first: {
        tried: runs.store.experiments(first.id).map((e) => `#${e.n} ${e.hypothesis}: ${e.status}`),
        kept: findings.filter((f) => f.kept).map((f) => f.cause),
        deadEnds,
        best,
      },
      withBlock: await second(`second-${seed}`, true),
      without: await second(`alone-${seed}`, false),
    };
    db.close();
    return result;
  } finally {
    await dir.cleanup();
  }
}
/** The first attempt after which the kept changes so far are good enough (0: before any). */
function reach(attempts: ExperimentView[], good: (on: string[]) => boolean): number | null {
  const on: string[] = [];
  if (good(on)) return 0;
  for (const e of attempts) {
    if (e.status === 'kept' && e.hypothesis) on.push(e.hypothesis);
    if (good(on)) return e.n;
  }
  return null;
}

const nulls = (n: number, extra: Partial<Effect> = {}): Effect[] =>
  Array.from({ length: n }, (_, i) => ({ id: `null${i + 1}`, kind: 'null' as const, ...extra }));
const tasks = (rates: number[]) =>
  Object.fromEntries(rates.map((p, i) => [`t${String(i + 1).padStart(2, '0')}`, p]));
/** Per-task pass rates like a real agent benchmark: most tasks never change, a few flip. */
const BENCH_RATES = [0.72, 0.03, 0.9, 0, 0.03, 0.16, 1, 1, 1, 0, 1, 0.94];
export const SCENARIOS = {
  clean: {
    name: 'clean',
    direction: 'maximize',
    model: { kind: 'normal', base: 10, sd: 0.12 },
    effects: [
      { id: 'win-small', kind: 'win', shift: 0.5 },
      { id: 'win-mid', kind: 'win', shift: 1 },
      { id: 'win-big', kind: 'win', shift: 2 },
      { id: 'harm', kind: 'harm', shift: -1 },
      ...nulls(6, { shift: 0 }),
    ],
  },
  noisy: {
    name: 'noisy',
    direction: 'maximize',
    model: { kind: 'normal', base: 100, sd: 1 },
    effects: [
      { id: 'win-1sd', kind: 'win', shift: 1 },
      { id: 'win-2sd', kind: 'win', shift: 2 },
      { id: 'win-3sd', kind: 'win', shift: 3 },
      { id: 'harm', kind: 'harm', shift: -2 },
      ...nulls(9, { shift: 0 }),
    ],
    agents: 2,
    slots: 2,
    assumeRunMs: 600_000,
    runBudget: 24,
  },
  tasks: {
    name: 'tasks',
    direction: 'maximize',
    model: { kind: 'bernoulli', rates: tasks(BENCH_RATES), trials: 2 },
    effects: [
      { id: 'fix-unsolved', kind: 'win', items: { t10: 0.9 } },
      { id: 'win-small', kind: 'win', items: { t06: 0.15 } },
      { id: 'harm', kind: 'harm', items: { t08: -0.5 } },
      ...nulls(9),
    ],
    assumeRunMs: 600_000,
    runBudget: 24,
  },
  tasksMargin: {
    name: 'tasks-margin3',
    direction: 'maximize',
    model: { kind: 'bernoulli', rates: tasks(BENCH_RATES), trials: 2 },
    effects: [
      { id: 'fix-unsolved', kind: 'win', items: { t10: 0.9 } },
      { id: 'win-small', kind: 'win', items: { t06: 0.15 } },
      { id: 'harm', kind: 'harm', items: { t08: -0.5 } },
      ...nulls(9),
    ],
    minImprovement: '3',
    assumeRunMs: 600_000,
    runBudget: 24,
  },
  timing: {
    name: 'timing',
    direction: 'minimize',
    model: {
      kind: 'timing',
      base: tasks(Array.from({ length: 10 }, () => 100)),
      shared: 0.03,
      perItem: 0.01,
    },
    effects: [
      { id: 'win-all', kind: 'win', items: { '*': 0.96 } },
      {
        id: 'win-half',
        kind: 'win',
        items: { t01: 0.92, t02: 0.92, t03: 0.92, t04: 0.92, t05: 0.92 },
      },
      { id: 'harm', kind: 'harm', items: { '*': 1.04 } },
      ...nulls(7),
    ],
  },
} satisfies Record<string, Scenario>;

/** Seeds to run: 2 in `pnpm check`, more with MYPI_BENCH_SEEDS (pnpm bench:research). */
export const benchSeeds = (): number[] =>
  Array.from({ length: Number(process.env.MYPI_BENCH_SEEDS ?? 2) }, (_, i) => i + 1);
/** With MYPI_BENCH_OUT set, save the results for the bench table. */
export async function saveBench(name: string, results: SimResult[] | RepeatResult[]) {
  const out = process.env.MYPI_BENCH_OUT;
  if (!out) return;
  await mkdir(out, { recursive: true });
  await writeFile(join(out, `${name}.json`), JSON.stringify(results, null, 2));
}
