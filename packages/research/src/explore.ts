import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  errorMessage,
  truncate,
  type ExperimentView,
  type FindingView,
  type IdeaView,
  promptFile,
} from '@mypi/shared';
import { agentCannotRun, type AgentResult } from './agent.js';
import { resetLane } from './lanes.js';
import { similarity } from './ideas.js';
import type { Outcome, RunContext, Work } from './lane.js';
import type { SandboxConfig } from './sandbox.js';
import type { Lane, TaskRecord } from './store.js';
import { experimentTools } from './tools.js';
import { webFetch, type WebFetchOptions } from './web-fetch.js';

type Row = Record<string, unknown>;
const toFinding = (r: Row): FindingView => ({
  id: Number(r.id),
  task: String(r.task),
  idea: r.node === null ? null : Number(r.node),
  text: String(r.text),
  sources: JSON.parse(String(r.sources)) as string[],
  confidence: (r.confidence as string | null) ?? null,
  status: r.status as FindingView['status'],
  created: Number(r.created),
});
/** Cited findings from explore agents; near-duplicates merge their sources. */
export class Findings {
  constructor(readonly db: DatabaseSync) {}
  list(task: string): FindingView[] {
    return (
      this.db.prepare('SELECT * FROM findings WHERE task = ? ORDER BY id').all(task) as Row[]
    ).map(toFinding);
  }
  /** Returns true for a new finding, false when it merged into an existing one. */
  add(f: {
    task: string;
    idea: number | null;
    agent: string;
    text: string;
    sources: string[];
    confidence?: string;
  }) {
    const text = truncate(f.text.trim(), 400);
    const same = this.list(f.task).find(
      (x) => x.status === 'active' && similarity(x.text, text) >= 0.7,
    );
    if (same) {
      const sources = [...new Set([...same.sources, ...f.sources])].slice(0, 10);
      this.db
        .prepare('UPDATE findings SET sources = ? WHERE id = ?')
        .run(JSON.stringify(sources), same.id);
      return false;
    }
    this.db
      .prepare(
        'INSERT INTO findings(task, node, agent, text, sources, confidence, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        f.task,
        f.idea,
        f.agent,
        text,
        JSON.stringify(f.sources.slice(0, 5)),
        f.confidence ?? null,
        Date.now(),
      );
    return true;
  }
}
export const exploreSystem = () => promptFile(import.meta.url, 'explore');
/** Tools for one investigation: read the repo, run commands (sandboxed), read the web, record findings. */
export function exploreTools(options: {
  sandbox: SandboxConfig;
  findings: Findings;
  task: string;
  agent: string;
  idea: IdeaView | null;
  fetch?: WebFetchOptions;
  memorySearch?: ((query: string) => Promise<string>) | undefined;
  onReport: (summary: string) => void;
  onFinding: (isNew: boolean) => void;
}): ToolDefinition[] {
  let fetches = 0;
  const reply = (text: string) => ({
    content: [{ type: 'text' as const, text }],
    details: undefined,
  });
  const base = experimentTools({
    sandbox: options.sandbox,
    readOnly: ['**'],
    onSubmit: () => {},
    memorySearch: options.memorySearch,
  }).filter((t) => t.name === 'read' || t.name === 'bash' || t.name === 'memory_search');
  const record = defineTool({
    name: 'record_finding',
    label: 'Record a finding',
    description: 'Record one durable, cited finding (a fact you verified). Call once per finding.',
    parameters: Type.Object({
      text: Type.String({ description: 'The finding in one or two sentences.' }),
      sources: Type.Array(Type.String(), {
        description: 'Repo paths (src/x.ts:42) or URLs.',
        maxItems: 5,
      }),
      confidence: Type.Optional(
        Type.Union([Type.Literal('high'), Type.Literal('medium'), Type.Literal('low')]),
      ),
    }),
    async execute(_call, params) {
      const isNew = options.findings.add({
        task: options.task,
        idea: options.idea?.id ?? null,
        agent: options.agent,
        text: params.text,
        sources: params.sources,
        ...(params.confidence ? { confidence: params.confidence } : {}),
      });
      options.onFinding(isNew);
      return reply(isNew ? 'Recorded.' : 'Already known; sources merged.');
    },
  });
  const submit = defineTool({
    name: 'submit_report',
    label: 'Submit report',
    description: 'Finish: a short Markdown summary of what you found and what stays open.',
    parameters: Type.Object({ summary: Type.String() }),
    async execute(_call, params) {
      options.onReport(params.summary.slice(0, 6000));
      return { ...reply('Report saved.'), terminate: true };
    },
  });
  const tools = [...base, record, submit] as ToolDefinition[];
  if (options.sandbox.network)
    tools.push(
      defineTool({
        name: 'web_fetch',
        label: 'Fetch web page',
        description:
          'Fetch a public https page and return its text (up to 20 pages per investigation).',
        parameters: Type.Object({ url: Type.String() }),
        async execute(_call, params) {
          if (++fetches > 20) throw new Error('Fetch limit reached (20). Report what you have.');
          const page = await webFetch(params.url, options.fetch);
          return reply(`${page.url} (${page.status})\n\n${truncate(page.text, 20_000)}`);
        },
      }) as unknown as ToolDefinition,
    );
  return tools;
}
/** The report for an explore run: synthesis, findings with sources, and each investigation. */
export function exploreReport(
  task: TaskRecord,
  experiments: ExperimentView[],
  findings: FindingView[],
  synthesis: string,
): string {
  const active = findings.filter((f) => f.status === 'active');
  return [
    `# ${task.spec?.goal.split('\n')[0] ?? task.name}`,
    '',
    synthesis ? `${synthesis.trim()}\n` : '',
    '## Findings',
    '',
    ...(active.length
      ? active.map(
          (f) =>
            `- ${f.text}${f.sources.length ? ` (${f.sources.join(', ')})` : ''}${f.confidence ? ` · ${f.confidence}` : ''}`,
        )
      : ['- Nothing was recorded.']),
    '',
    '## Investigations',
    '',
    ...experiments
      .filter((e) => e.status !== 'running' && e.status !== 'cancelled')
      .flatMap((e) => [
        `### ${e.n}. ${e.hypothesis ?? 'free exploration'}`,
        '',
        e.summary ?? e.note ?? '',
        '',
      ]),
  ].join('\n');
}

/** One investigation in one lane: an agent records cited findings and submits a short report. */
export async function runExploration(ctx: RunContext, lane: Lane, work: Work): Promise<Outcome> {
  const { store, board, spec } = ctx;
  const task = store.get(ctx.id)!;
  const base = task.bestCommit!;
  const idea = work.idea;
  const n = store.startExperiment(ctx.id, { lane: lane.k, idea: idea?.id ?? null, base });
  const agentId = `${ctx.id.slice(0, 8)}-${n}`;
  store.setExperimentAgent(ctx.id, n, agentId);
  board.startAgent({
    id: agentId,
    task: ctx.id,
    role: 'explore',
    lane: lane.k,
    idea: idea?.id ?? null,
    experiment: n,
    model: `${ctx.model.provider}/${ctx.model.model}`,
  });
  ctx.emit('research.experiment', {
    n,
    lane: lane.k,
    idea: idea?.id ?? null,
    agent: agentId,
    state: 'started',
  });
  const started = Date.now();
  const outcome: Outcome = {
    n,
    status: 'crashed',
    limit: null,
    softLimits: 0,
    nextIdeas: [],
    infraError: false,
  };
  let report: string | null = null;
  let fresh = 0;
  /** The agent is being called: a throw now is the agent's, not MyPi's. */
  let asking = false;
  let result: Partial<AgentResult> = {};
  try {
    await resetLane(lane.path, base, ctx.dir, spec.name);
    const known = ctx.findings.list(ctx.id).filter((f) => f.status === 'active');
    const prompt = [
      `# Question\n${spec.goal}`,
      board.directions(ctx.id).length
        ? `# Owner directions (these override everything below)\n${board
            .directions(ctx.id)
            .map((d) => `- ${d}`)
            .join('\n')}`
        : '',
      idea ? `# Your assignment\nIdea #${idea.id}: ${idea.title}\n${idea.brief}`.trim() : '',
      ctx.others(lane.k).length
        ? `# Other agents right now\n${ctx
            .others(lane.k)
            .map((o) => `- ${o}`)
            .join('\n')}`
        : '',
      known.length
        ? `# Findings so far (do not repeat)\n${known
            .slice(-40)
            .map((f) => `- ${f.text}`)
            .join('\n')}`
        : '',
      ctx.extraPrompt?.(agentId, idea) ?? '',
      `Investigation ${n} of ${task.maxExperiments ?? spec.budget.experiments}. Record findings, then submit_report.`,
    ]
      .filter(Boolean)
      .join('\n\n');
    let lastWrite = 0;
    asking = true;
    result = await ctx.agent({
      agentDir: ctx.agentDir,
      scratch: join(ctx.dir, 'agent', `l${lane.k}`),
      sessionDir: join(ctx.dir, 'sessions'),
      model: ctx.model,
      cwd: lane.path,
      system: exploreSystem(),
      prompt,
      nudge: 'Please call submit_report now with what you found.',
      done: () => report !== null,
      tools: [
        ...exploreTools({
          sandbox: { ...ctx.sandbox(lane.path), network: spec.scope.network },
          findings: ctx.findings,
          task: ctx.id,
          agent: agentId,
          idea,
          memorySearch: ctx.memorySearch,
          onReport: (summary) => (report = summary),
          onFinding: (isNew) => {
            if (isNew) {
              fresh++;
              ctx.emit('research.finding', { n, agent: agentId });
            }
          },
        }),
        ...(ctx.extraTools?.(agentId, idea) ?? []),
      ],
      timeoutMs: spec.budget.experimentTimeoutMs,
      quietMs: Math.min(10 * 60_000, Math.max(60_000, spec.budget.experimentTimeoutMs / 2)),
      signal: ctx.signal,
      onStart: (handle) => {
        ctx.live.set(agentId, handle);
        if (handle.sessionFile) board.setSession(agentId, handle.sessionFile);
      },
      onActivity: (a) => {
        if (a.kind !== 'tool' && Date.now() - lastWrite < 1000) return;
        lastWrite = Date.now();
        board.activity(agentId, a.text, a.kind === 'tool' ? 'running' : 'thinking');
      },
    });
    asking = false;
    store.addUsage(ctx.id, result.usage ?? { input: 0, output: 0, cost: 0 });
    outcome.softLimits = result.softLimits ?? 0;
    if (result.rateLimited) {
      outcome.limit = result.limit ?? null;
      outcome.status = 'cancelled';
    } else if (ctx.stopped.has(agentId) || ctx.signal.aborted) outcome.status = 'cancelled';
    else if (fresh > 0) outcome.status = 'kept';
    else if (report) outcome.status = 'discarded';
    else outcome.status = result.timedOut ? 'timeout' : 'crashed';
    // Its sign-in or its model failed (0.32): the run ends at once.
    if (outcome.status === 'crashed' && result.error)
      outcome.cannotRun = agentCannotRun(result.error);
  } catch (error) {
    result.error = String(error);
    if (asking && !ctx.signal.aborted) outcome.cannotRun = agentCannotRun(errorMessage(error));
    outcome.infraError = !ctx.signal.aborted && !outcome.cannotRun;
  } finally {
    ctx.live.delete(agentId);
    await resetLane(lane.path, base, ctx.dir, spec.name).catch(() => {});
  }
  const text = (report as string | null) ?? '';
  store.finishExperiment(ctx.id, n, {
    status: outcome.status,
    hypothesis:
      idea?.title ??
      truncate(
        (text.split('\n').find((l) => l.trim()) ?? 'free exploration').replace(/^#+\s*/, ''),
        200,
      ),
    summary: text || null,
    metric: fresh,
    note:
      outcome.status === 'discarded'
        ? 'no new findings'
        : outcome.status === 'cancelled'
          ? 'stopped or paused'
          : outcome.status === 'kept'
            ? null
            : (result.error ?? 'no report'),
    tokensIn: result.usage?.input ?? null,
    tokensOut: result.usage?.output ?? null,
    cost: result.usage?.cost ?? null,
    durationMs: Date.now() - started,
  });
  if (outcome.status === 'kept') store.update(ctx.id, { kept: store.get(ctx.id)!.kept + 1 });
  board.finishAgent(agentId, outcome.status, result.usage);
  ctx.emit('research.experiment', {
    n,
    lane: lane.k,
    idea: idea?.id ?? null,
    agent: agentId,
    state: outcome.status,
    metric: fresh,
    hypothesis: idea?.title ?? null,
  });
  return outcome;
}
