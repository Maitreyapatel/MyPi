import { basename } from 'node:path';
import { UserError, promptFile } from '@mypi/shared';
import { bwrapAvailable } from './sandbox.js';

export type Parse =
  | { kind: 'json'; path: string }
  | { kind: 'regex'; pattern: string }
  | { kind: 'last-number' }
  | { kind: 'exit-code' };
export type SpecKind = 'optimize' | 'explore' | 'build';
export interface Spec {
  name: string;
  /** optimize: a metric to improve; build: an acceptance command to pass; explore: questions. */
  kind?: SpecKind;
  goal: string;
  metric: {
    command: string;
    parse: Parse;
    name: string;
    direction: 'minimize' | 'maximize';
    repeat: number;
    minImprovement: { value: number; percent: boolean };
    /** Build runs: a failing acceptance command still yields a score. */
    allowFailure?: boolean;
    /** Finish (with the end-of-run check) once the best result reaches this value. */
    target?: number;
    /** JSON path to per-item results (an object of numbers) on the metric's JSON line (v0.13). */
    items?: string;
    /** JSON path to a short text the metric wants agents and the owner to read (v0.13). */
    notes?: string;
    /** Who sees item names: the owner only (default), or the agents too. */
    showItems?: 'owner' | 'agents';
  };
  /** Extra command a kept change must also pass (a holdout check). */
  check?: string | null;
  /** `path`: folders put first on PATH for every command (relative to the copy or absolute). */
  scope: {
    editable: string[];
    readOnly: string[];
    data: string[];
    path: string[];
    network: boolean;
  };
  setup: string | null;
  budget: {
    experiments: number;
    hours: number;
    experimentTimeoutMs: number;
    metricTimeoutMs: number;
    plateau: number;
    costUsd: number | null;
    /** Agents to start with, the most the run may use, and how many metric runs may overlap. */
    agents: number;
    maxAgents: number | null;
    metricSlots: number;
    /** Measure a win on one run of a noisy metric once more before keeping it (default on). */
    recheck?: boolean;
    /** Most runs one change may get when it looks promising (default 3; 0.21). */
    maxRuns?: number;
  };
  ideas: string;
}
const SECTIONS: Record<string, string[]> = {
  goal: [],
  metric: [
    'command',
    'parse',
    'direction',
    'repeat',
    'min improvement',
    'name',
    'target',
    'items',
    'notes',
    'show items',
  ],
  acceptance: ['command', 'parse'],
  check: ['command'],
  questions: [],
  scope: ['editable', 'read-only', 'readonly', 'data', 'path', 'network'],
  setup: ['command'],
  budget: [
    'experiments',
    'hours',
    'experiment timeout',
    'metric timeout',
    'plateau',
    'cost',
    'agents',
    'max agents',
    'metric slots',
    'recheck',
    'max runs',
  ],
  ideas: [],
};
export function parseDuration(value: string, line: number): number {
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|min|h)?$/.exec(value.trim());
  if (!match)
    throw new UserError(`line ${line}: "${value}" is not a duration (use 90s, 10m or 2h).`);
  const n = Number(match[1]);
  const unit = match[2] ?? 's';
  return Math.round(
    n * (unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'h' ? 3_600_000 : 60_000),
  );
}
/**
 * A comma-separated list. Markdown escapes count as the plain character: a formatter such as
 * Prettier writes `src/**` as `src/\*\*` in a .md file.
 */
const list = (value: string) =>
  value
    .split(',')
    .map((v) => v.trim().replace(/\\([*_[\]#])/g, '$1'))
    .filter(Boolean);
/** Turn a repo-relative glob (`**`, `*`, `?`) into a matcher. */
export function globMatcher(globs: string[]): (path: string) => boolean {
  const regexes = globs.map((glob) => {
    if (glob.startsWith('/') || glob.split('/').includes('..'))
      throw new UserError(`"${glob}" must be a path inside the repo.`);
    let re = '';
    for (let i = 0; i < glob.length; i++) {
      const ch = glob[i]!;
      if (ch === '*' && glob[i + 1] === '*') {
        re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
        i += glob[i + 2] === '/' ? 2 : 1;
      } else if (ch === '*') re += '[^/]*';
      else if (ch === '?') re += '[^/]';
      else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}${glob.endsWith('/') ? '.*' : ''}$`);
  });
  return (path) => regexes.some((re) => re.test(path));
}
/**
 * Parse a research spec (.mypi/research/<name>.md). Sections: Goal, Metric, Scope (required),
 * Setup, Budget, Ideas (optional). Lines are `key: value`; ` #` starts a comment.
 */
export function parseSpec(text: string, path = 'research.md'): Spec {
  const sections = new Map<string, { line: number; lines: { n: number; text: string }[] }>();
  let current: string | null = null;
  text.split('\n').forEach((raw, index) => {
    const n = index + 1;
    const heading = /^#\s+(.+?)\s*$/.exec(raw);
    if (heading) {
      const name = heading[1]!.toLowerCase();
      if (!(name in SECTIONS))
        throw new UserError(
          `line ${n}: unknown section "# ${heading[1]}". Use: Goal, Metric (or Acceptance), Scope, Check, Setup, Budget, Ideas.`,
        );
      current = name;
      sections.set(name, { line: n, lines: [] });
      return;
    }
    if (current) sections.get(current)!.lines.push({ n, text: raw });
  });
  // The kind follows from the sections: a metric to improve, a command to pass, or neither.
  const kind: SpecKind = sections.has('metric')
    ? 'optimize'
    : sections.has('acceptance')
      ? 'build'
      : 'explore';
  for (const required of ['goal', ...(kind === 'explore' ? [] : ['scope'])])
    if (!sections.has(required))
      throw new UserError(
        `${basename(path)} needs a "# ${required[0]!.toUpperCase()}${required.slice(1)}" section.`,
      );
  const prose = (name: string) =>
    (sections.get(name)?.lines ?? [])
      .map((l) => l.text)
      .join('\n')
      .trim();
  const keys = (name: string) => {
    const result = new Map<string, { value: string; line: number }>();
    for (const { n, text: raw } of sections.get(name)?.lines ?? []) {
      const text = raw.replace(/\s+#.*$/, '').trim();
      if (!text) continue;
      const pairs =
        name === 'budget' ? (text.match(/[a-z][a-z -]*?\s*:\s*\S+/gi) ?? [text]) : [text];
      for (const pair of pairs) {
        const match = /^([a-z][a-z -]*?)\s*:\s*(.*)$/i.exec(pair.trim());
        if (!match) throw new UserError(`line ${n}: expected "key: value" in ${name}.`);
        const key = match[1]!.toLowerCase();
        if (!SECTIONS[name]!.includes(key))
          throw new UserError(
            `line ${n}: unknown key "${key}" in ${name} (allowed: ${SECTIONS[name]!.join(', ')}).`,
          );
        result.set(key, { value: match[2]!.trim(), line: n });
      }
    }
    return result;
  };
  const accept = keys('acceptance');
  const metric = kind === 'build' ? accept : keys('metric');
  const command = metric.get('command')?.value ?? (kind === 'explore' ? '' : undefined);
  if (command === undefined || (kind !== 'explore' && !command.trim()))
    throw new UserError(
      kind === 'build'
        ? `line ${metric.get('command')?.line ?? sections.get('acceptance')!.line}: Acceptance needs "command: …" (the tests that must pass).`
        : `line ${metric.get('command')?.line ?? sections.get('metric')!.line}: Metric needs "command: …" (the command that prints the number).`,
    );
  const parseRaw = metric.get('parse')?.value ?? (kind === 'build' ? 'exit-code' : 'last-number');
  let parse: Parse;
  if (parseRaw.startsWith('json:')) parse = { kind: 'json', path: parseRaw.slice(5).trim() };
  else if (parseRaw.startsWith('regex:')) {
    const pattern = parseRaw.slice(6).trim();
    try {
      new RegExp(pattern);
    } catch {
      throw new UserError(`line ${metric.get('parse')!.line}: invalid regex.`);
    }
    parse = { kind: 'regex', pattern };
  } else if (parseRaw === 'last-number') parse = { kind: 'last-number' };
  else if (parseRaw === 'exit-code') parse = { kind: 'exit-code' };
  else
    throw new UserError(
      `line ${metric.get('parse')!.line}: parse must be json:<path>, regex:<pattern> or last-number.`,
    );
  const direction = (
    metric.get('direction')?.value ?? (kind === 'optimize' ? '' : 'maximize')
  ).toLowerCase();
  if (!['minimize', 'maximize', 'min', 'max', 'lower', 'higher'].includes(direction))
    throw new UserError(
      `line ${sections.get('metric')!.line}: Metric needs "direction: minimize" or "direction: maximize".`,
    );
  const minRaw = metric.get('min improvement')?.value ?? '0';
  const minImprovement = { value: Number(minRaw.replace('%', '')), percent: minRaw.endsWith('%') };
  if (!Number.isFinite(minImprovement.value) || minImprovement.value < 0)
    throw new UserError(
      `line ${metric.get('min improvement')!.line}: min improvement must be a number or percentage.`,
    );
  const jsonPath = (key: string) => {
    const entry = metric.get(key);
    if (!entry) return undefined;
    if (!entry.value.startsWith('json:') || !entry.value.slice(5).trim())
      throw new UserError(
        `line ${entry.line}: ${key} must be json:<path> (on the metric's JSON line).`,
      );
    return entry.value.slice(5).trim();
  };
  const items = jsonPath('items');
  const notes = jsonPath('notes');
  const show = metric.get('show items');
  if (show && !['owner', 'agents'].includes(show.value))
    throw new UserError(`line ${show.line}: show items must be owner or agents.`);
  const target = metric.has('target') ? Number(metric.get('target')!.value) : undefined;
  if (target !== undefined && !Number.isFinite(target))
    throw new UserError(`line ${metric.get('target')!.line}: target must be a number.`);
  const scope = keys('scope');
  const editable = list(scope.get('editable')?.value ?? '');
  if (!editable.length && kind !== 'explore')
    throw new UserError(
      `line ${sections.get('scope')!.line}: Scope needs "editable: …" (files the agent may change).`,
    );
  const readOnly = [
    ...list(scope.get('read-only')?.value ?? scope.get('readonly')?.value ?? ''),
    '.mypi/**',
  ];
  globMatcher([...editable, ...readOnly]);
  const data = list(scope.get('data')?.value ?? '');
  for (const path of data)
    if (!path.startsWith('/')) throw new UserError(`Scope data paths must be absolute: "${path}".`);
  const onPath = list(scope.get('path')?.value ?? '');
  const network = !/^(off|no|false)$/i.test(scope.get('network')?.value ?? 'on');
  const budget = keys('budget');
  const number = (key: string, fallback: number) => {
    const entry = budget.get(key);
    if (!entry) return fallback;
    const value = Number(entry.value.replace(/^\$/, ''));
    if (!Number.isFinite(value) || value <= 0)
      throw new UserError(`line ${entry.line}: ${key} must be a positive number.`);
    return value;
  };
  const count = (key: string, fallback: number) => {
    const value = Math.round(number(key, fallback));
    if (value < 1)
      throw new UserError(`line ${budget.get(key)!.line}: ${key} must round to at least 1.`);
    return value;
  };
  const duration = (key: string, fallback: number) => {
    const entry = budget.get(key);
    if (!entry) return fallback;
    const value = parseDuration(entry.value, entry.line);
    if (!Number.isFinite(value) || value < 1)
      throw new UserError(`line ${entry.line}: ${key} must be at least 1ms and finite.`);
    return value;
  };
  const repeat = Number(metric.get('repeat')?.value ?? 1);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10)
    throw new UserError('Metric repeat must be 1–10.');
  return {
    name: basename(path).replace(/\.md$/, ''),
    kind,
    goal: [prose('goal'), kind === 'explore' && prose('questions') ? `\n${prose('questions')}` : '']
      .join('')
      .trim(),
    metric: {
      command,
      parse,
      name:
        metric.get('name')?.value ??
        (kind === 'explore'
          ? 'findings'
          : parse.kind === 'json'
            ? parse.path
            : parse.kind === 'exit-code'
              ? 'passes'
              : kind === 'build'
                ? 'score'
                : 'metric'),
      direction: ['minimize', 'min', 'lower'].includes(direction) ? 'minimize' : 'maximize',
      repeat,
      minImprovement,
      ...(kind === 'build' ? { allowFailure: true } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(items ? { items } : {}),
      ...(notes ? { notes } : {}),
      ...(show?.value === 'agents' ? { showItems: 'agents' as const } : {}),
    },
    check: keys('check').get('command')?.value ?? null,
    scope: { editable, readOnly, data, path: onPath, network },
    setup: keys('setup').get('command')?.value ?? null,
    budget: {
      experiments: count('experiments', 20),
      hours: number('hours', 8),
      experimentTimeoutMs: duration('experiment timeout', 20 * 60_000),
      metricTimeoutMs: duration('metric timeout', 10 * 60_000),
      plateau: count('plateau', 10),
      costUsd: budget.has('cost') ? number('cost', 0) : null,
      agents: Math.min(16, count('agents', 1)),
      maxAgents: budget.has('max agents') ? Math.min(16, count('max agents', 1)) : null,
      metricSlots: Math.min(16, count('metric slots', 1)),
      ...(/^(off|no|false)$/i.test(budget.get('recheck')?.value ?? 'on') ? { recheck: false } : {}),
      ...(budget.has('max runs') ? { maxRuns: Math.min(10, count('max runs', 3)) } : {}),
    },
    ideas: [prose('ideas'), kind === 'explore' ? prose('questions') : '']
      .filter(Boolean)
      .join('\n'),
  };
}
/** The spec for a one-off question (`research ask`): one agent, one investigation, no lead. */
export function questionSpec(question: string, name: string): Spec {
  return {
    name,
    kind: 'explore',
    goal: question,
    metric: {
      command: '',
      parse: { kind: 'last-number' },
      name: 'findings',
      direction: 'maximize',
      repeat: 1,
      minImprovement: { value: 0, percent: false },
    },
    check: null,
    scope: { editable: [], readOnly: ['.mypi/**'], data: [], path: [], network: true },
    setup: null,
    budget: {
      experiments: 1,
      hours: 1,
      experimentTimeoutMs: 20 * 60_000,
      metricTimeoutMs: 60_000,
      plateau: 1,
      costUsd: null,
      agents: 1,
      maxAgents: 1,
      metricSlots: 1,
    },
    ideas: '',
  };
}
export const SPEC_TEMPLATE = `# Goal
What you want to improve, in a sentence or two.

# Metric
command: python eval.py            # prints the number to optimize
parse: last-number                 # or json:<path>, regex:<pattern with one group>
direction: minimize                # or maximize
repeat: 1
min improvement: 0.5%

# Scope
editable: src/**
read-only: eval.py, data/**
path: node_modules/.bin              # optional: folders put first on PATH
network: on

# Budget
experiments: 20   hours: 8   experiment timeout: 20m   metric timeout: 10m   plateau: 10
agents: 1   max agents: 4   metric slots: 1

# Ideas
Hints for the agent: what to try, what not to touch.
`;

/** A spec to start from for each kind of run: improve a number, build to a check, investigate. */
export const SPEC_TEMPLATES: Record<SpecKind, string> = {
  optimize: SPEC_TEMPLATE,
  build: `# Goal
What should work when the run is done, in a sentence or two.

# Acceptance
command: npm test                  # passes when the work is done
parse: exit-code                   # or regex:<pattern with one group>, for a score that rises

# Scope
editable: src/**
read-only: test/**
network: on

# Budget
experiments: 20   hours: 8   experiment timeout: 20m   metric timeout: 10m   plateau: 10
agents: 1   max agents: 4   metric slots: 1

# Ideas
Hints for the agent: where to start, what not to touch.
`,
  explore: `# Goal
The question you want answered, in a sentence or two.

# Questions
- What to find out first
- What else would help you decide

# Scope
network: on

# Budget
experiments: 6   hours: 2   agents: 1
`,
};

const FINISH = {
  pi: `5. Write the spec to \`.mypi/research/NAME.md\` (helper files under \`.mypi/research/NAME/\`).
   Show it with the baseline value and ask whether to start. When the owner says yes, call the
   \`research_run\` tool with the NAME. Do not start without their go-ahead. \`research_run\` first
   checks the spec in a fresh copy, the way the run will; fix what it reports and call it again.`,
  chat: `5. Call \`propose_spec\` with a short NAME, the spec text and any helper files. The owner sees
   it as a Start card with MyPi's review notes. Before that, MyPi checks the spec in a fresh copy
   (setup, one metric run, the check). Fix problems it reports and propose again, and
   change it when the owner asks. The current directory is a scratch copy of the repo: nothing you
   change here is kept except attached files. Start runs in Auto mode, with a lead when the spec has
   more than one agent; the owner changes mode, agents and the lead on the run page later. When the
   owner starts the run, this conversation continues as your chat with the run's lead.`,
};
/** What runs on this machine are like: a sandbox only with bubblewrap; on macOS, bash 3.2. */
function machineNote(sandbox: boolean, platform: NodeJS.Platform) {
  return [
    sandbox ? 'Commands run in a sandbox that hides the home folder.' : '',
    platform === 'darwin' ? '/bin/bash is version 3.2 on macOS.' : '',
  ]
    .filter(Boolean)
    .map((line) => `${line} `)
    .join('');
}
/** The one research-setup prompt (CLI and Pi's /research setup use 'pi'; the browser uses 'chat'). */
export function setupPrompt(
  target: 'pi' | 'chat',
  goal?: string,
  machine: { sandbox: boolean; platform: NodeJS.Platform } = {
    sandbox: bwrapAvailable(),
    platform: process.platform,
  },
): string {
  const body = promptFile(import.meta.url, 'setup')
    .replace('{{SPEC}}', `\n\`\`\`markdown\n${SPEC_TEMPLATE}\`\`\`\n`)
    .replace('{{SANDBOX}}', machineNote(machine.sandbox, machine.platform))
    .replace('{{FINISH}}', FINISH[target]);
  return goal ? `${body}\nThe owner's goal: ${goal}` : body;
}
