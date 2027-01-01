// Every page of the local app (`mypi ui`) in a real browser (tests/e2e/pages*.test.ts and people-*.test.ts): a
// scratch HOME with a real background service, two projects, runs, watches and sessions, and the ways to look at
// a page. Each test file gets all of it anew.
// MYPI_UI_SHOTS=DIR saves every visit, the whole page, as DIR/<page>-<scheme>-<width>.png.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { flagMissingPaths, openDb } from '@mypi/memory';
import { Inbox, TaskStore, WatchStore } from '@mypi/research';
import type { GoalReportView, GoalView, ResearchSnapshot, ReviewItem } from '@mypi/shared';
import { PAGES, pageHash, type PageEntry, type PageIds } from '../../apps/web/src/routes.js';
import { chromePath, openChrome, type Chrome, type Scheme } from './chrome.js';
import { mypi, piDir, PiRpc, ROOT, testEnv, type Env } from './cli.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from './fake-openai.js';
import { AT_GOAL, boardStates, GOAL } from './board-pages.js';
import { BEN, peopleStates, type PeopleState } from './people-pages.js';
import { git, gitRepo, tempDir } from './tmp.js';
import { login, uiLink } from './web.js';

export const ready = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
export const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
export const SIZES = [
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
];
export const SCHEMES: Scheme[] = ['light', 'dark'];
/**
 * What these pages get wrong today. A line skips one assertion for one page: `error` lets that
 * one line through in its console, `sideways` lets it scroll sideways at those widths.
 * The test also fails once that page is right again, so delete the line then: none outlives its
 * problem.
 */
export const TODAY: Record<string, { error?: string; sideways?: number[] }> = {
  // TODO(0.27): no team in the scratch HOME, so the page says "That shared run is gone." The
  // service answers that request with a 400, which Chrome logs. Seed a team with a shared run.
  'team-run': { error: '/api/team/run' },
};
export const SPEC = `# Goal
Lower the iteration count.

# Metric
command: node metric.js
parse: json:score
direction: minimize
items: json:items
notes: json:notes

# Scope
editable: params.json
read-only: metric.js

# Budget
experiments: 2   experiment timeout: 60s   metric timeout: 30s
`;
/**
 * The metric reports the score, its parts and a note. `loop` moves with the score and `startup`
 * never does. The score is neither their sum nor their mean, so they do not change its noise.
 */
export const METRIC = `const n = require('./params.json').iterations;
console.log(JSON.stringify({ score: n, items: { loop: n, startup: 12 }, notes: n + ' iterations' }));
`;
/** An idea added from the run's Attempts tab, and why. */
export const IDEA = 'Try 250 iterations';
export const IDEA_WHY = 'Half again';
/** What the person tells the run's agents from the Ask panel beside it. */
export const DIRECTION = 'Keep params.json one line long';
export const NOTES = [
  'Run the tests with pnpm test before every commit',
  'The metric script reads params.json',
  'I like concise answers',
];
/** A note that names a file the repository does not have: the daily job flags it for a look. */
export const GONE = 'The old settings lived in conf/settings.yaml';
/** Where the first note applies (0.34). */
export const PATHS = 'tests/**,scripts/test.sh';
/** What the finished run's lead asked, still open: Today lists it under Needs you. */
export const QUESTION = 'Try 250 iterations next?';
export const ASKED = 'What do I know about this project?';
export const ANSWERED = 'Two notes: how to run its tests, and what the metric script reads.';
/**
 * A teammate's command in the first project (0.30): a note with its author, so Knowledge's
 * filters have one of each kind and one from someone else.
 */
export const ANN_NOTE = 'pnpm bench runs the speed checks';
/** What a run of the teammate's tried in the first project, synced here: a dead end. */
export const ANN_TRIED = 'Logging slows the loop';
/** A second project, so Work and the list of projects have two: a note makes it one. */
export const SITE_NOTE = 'The site is built with make html';
/** The second project's expert (0.38). */
export const EXPERT_NAME = 'Site builds';
/** Its run, stopped days ago: of another kind than the first project's, and in another state. */
export const SITE_RUN = 'slow builds';
/** Its session: a recorded Claude Code transcript, as tests/sessions/agents.test.ts reads one. */
export const CLAUDE = join(ROOT, 'tests', 'fixtures', 'agents', 'claude-code-2.1.327');
export const CLAUDE_ID = '11111111-2222-4333-8444-555555555557';
export const PI_SESSION = 'What does metric.js measure?';
/**
 * Two specs of the first project that only its branches `release` and `develop` have (0.31). Their
 * watches leave the form's spec and the finished run unwatched, so "Watch this" shows there.
 */
export const LATENCY = `# Goal
Keep the loop fast.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: params.json
`;
export const SMOKE = `# Goal
The metric script runs.

# Acceptance
command: node metric.js

# Scope
editable: params.json
`;
/** The commits after the one that added them, on each branch, oldest first. */
export const RELEASE = [
  'Cache the parsed params',
  'Log each iteration',
  'Read params on every loop',
];
export const DEVELOP = ['Tidy the metric output', 'Name the loop'];
/**
 * The watches (0.31): `latency` on `develop` stays quiet, `latency` on `release` got worse at its
 * head, and `smoke` (a Build) on `release` is paused. None is due before the test ends.
 */
export const WATCH_QUIET = 'w-latency-develop';
export const WATCH_WORSE = 'w-latency-release';
export const WATCH_BUILD = 'w-smoke-release';

// The first-run page (0.32): what the agents and the goal finder answer there, canned. Measuring
// takes minutes, and which agents can run depends on the machine.
export const MODEL = { id: 'fake/fake-model', name: 'Fake model' };
export const CLAUDE_DEFAULT = { id: 'claude-code/default', name: 'its default model' };
export const CODEX_MISSING = {
  agent: 'codex',
  label: 'Codex',
  ready: false,
  why: 'Install Codex.',
  models: [],
  default: 'codex/default',
};
export const AGENTS_READY = {
  models: [MODEL, CLAUDE_DEFAULT],
  default: MODEL.id,
  agents: [
    { agent: 'pi', label: 'Pi', ready: true, models: [MODEL], default: MODEL.id },
    {
      agent: 'claude-code',
      label: 'Claude Code',
      ready: true,
      version: '2.1.327',
      models: [CLAUDE_DEFAULT],
      default: CLAUDE_DEFAULT.id,
    },
    CODEX_MISSING,
  ],
};
export const AGENTS_NONE = {
  models: [],
  default: null,
  agents: [
    {
      agent: 'pi',
      label: 'Pi',
      ready: false,
      why: 'Sign in to a model in Pi: `mypi`, then /login.',
      models: [],
      default: null,
    },
    {
      agent: 'claude-code',
      label: 'Claude Code',
      ready: false,
      why: 'Sign in to Claude Code: `claude auth login`.',
      models: [CLAUDE_DEFAULT],
      default: CLAUDE_DEFAULT.id,
    },
    CODEX_MISSING,
  ],
};
/** Pi has no model here, and Claude Code is ready (0.32): as the newcomer's computer had it. */
export const AGENTS_CLAUDE_ONLY = {
  ...AGENTS_NONE,
  models: [CLAUDE_DEFAULT],
  agents: AGENTS_NONE.agents.map((a) =>
    a.agent === 'claude-code' ? { ...AGENTS_READY.agents[1]! } : a,
  ),
};
/** What `agents/status` says on such a computer: Claude Code can run, Codex is not installed. */
export const STATUS_CLAUDE_ONLY = {
  agents: [
    { agent: 'claude-code', label: 'Claude Code', canRun: true, signedIn: true },
    { agent: 'codex', label: 'Codex', canRun: false, signedIn: null },
  ],
};
/** A goal as the finder writes it: its spec, its helper script, and what it measured. */
export function found(
  name: string,
  title: string,
  why: string,
  measured: Pick<GoalView, 'value' | 'sd' | 'seconds' | 'unit' | 'direction'>,
  command: string,
): GoalView {
  const text = [
    '# Goal',
    `${title}, as \`${command}\` measures it. Every test must still pass.`,
    '',
    '# Metric',
    `command: node .mypi/research/${name}/time.mjs -- ${command}`,
    'parse: last-number',
    `direction: ${measured.direction}`,
    '',
    '# Check',
    'command: npm test',
    '',
    '# Budget',
    'experiments: 10   hours: 0.5   agents: 2   plateau: 6',
    '',
  ].join('\n');
  return {
    name,
    kind: 'optimize',
    title,
    why,
    text,
    files: [{ path: `.mypi/research/${name}/time.mjs`, content: '// Times a command.\n' }],
    runs: [measured.value - measured.sd, measured.value, measured.value + measured.sd],
    ...measured,
  };
}
export const GOALS = (at: string): GoalReportView => ({
  repo: at,
  goals: [
    found(
      'test-time',
      'Make the tests faster',
      'Your tests take about 4.21 s; faster tests mean faster work.',
      { value: 4.21, sd: 0.06, seconds: 4.3, unit: 's', direction: 'minimize' },
      'npm test',
    ),
    found(
      'bench-time',
      'Make the benchmark faster',
      '`npm run bench` takes about 1.87 s; it is the speed your repository already measures.',
      { value: 1.87, sd: 0.004, seconds: 2, unit: 's', direction: 'minimize' },
      'npm run bench',
    ),
    found(
      'coverage',
      'Raise test coverage',
      'Your tests run about 71.2% of the lines; new tests catch more bugs.',
      { value: 71.2, sd: 0, seconds: 6.1, unit: '%', direction: 'maximize' },
      'npm test -- --coverage',
    ),
  ],
  dropped: [
    {
      title: 'Fix lint problems',
      reason: 'It varies by 30% between identical runs, too much to see a gain.',
    },
  ],
  problems: [],
  line: 'Found 3 goals in 48 s.',
  ms: 48_000,
});
export const NO_GOALS = (at: string): GoalReportView => ({
  repo: at,
  goals: [],
  dropped: [],
  problems: [],
  line: 'Found no goal MyPi can measure here. Describe your goal, or try the sample.',
  ms: 2_000,
});
export const PROBLEM = (at: string): GoalReportView => ({
  ...NO_GOALS(at),
  problems: [
    {
      message: 'Its packages are not installed.',
      fix: 'Install its packages first: `npm install`.',
    },
  ],
  line: 'Found no goal yet: fix the problem below, then try again.',
});
/**
 * What a reviewer said of the measure before a run (0.32), as escape-html's run had it: notes that
 * stopped nothing, and one that a failed run's error repeats.
 */
export const REVIEW: ReviewItem[] = [
  {
    severity: 'high',
    source: 'critic',
    text: 'The benchmark likely runs fixed inputs, so an agent could memoize results for them; fix by having the benchmark use randomized inputs.',
  },
  {
    severity: 'medium',
    source: 'critic',
    text: '`npm test` is the only correctness gate; fix by adding output checks to the benchmark.',
  },
  {
    severity: 'medium',
    source: 'lint',
    text: 'Nothing is read-only. List the evaluation code and data under read-only so agents cannot change them.',
  },
];
export const STOPPING_NOTE =
  'Agents may edit metric.js, which the metric command runs. Mark it read-only so the measurement cannot be changed.';
export const NOTHING_KEPT = `# speed

**Result:** no change beat the starting point.

## What worked

- Nothing beat the baseline.

## What did not work

- #1 discarded: Set iterations to 900 (900)
`;
/** An idea and a reason as long as cookie's second run had (0.32), the reason with a long path. */
export const LONG_IDEA =
  'Look for needless waits, sleeps, retries and timers in src/** that the slowest tests sit through';
export const LONG_REASON =
  'withdrawn: Nothing in the editable scope can move the metric: src/index.ts has no setTimeout, sleep or retry, and the slowest file, src/stringify-cookie-bmp-encoding-cases.spec.ts, registers 63,488 cases through it.each(bmpEncodingCases), which is read-only.';
/** What the agents said when they withdrew their attempts in escape-html's first run (0.32). */
export const WITHDRAWN_REASON = 'The metric cannot respond to faster code';
/** Codex's own error when its config names a model the account cannot use (0.32). */
export const CODEX_MODEL_ERROR =
  '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}';
export const CODEX_FAILED =
  "Codex could not run: The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account. Codex's model is not available to your account: change `model` in ~/.codex/config.toml, or pick another model when you start, then run it again.";
export let dir: Awaited<ReturnType<typeof tempDir>>;
export let env: Env;
export let repo: string;
/** The second project's folder, and its id once the seed knows it. */
export let site: string;
export let siteProject: string;
export let llm: FakeOpenAI;
export let pi: PiRpc | undefined;
export let chrome: Chrome;
export let link: Awaited<ReturnType<typeof uiLink>>;
/** Ask the computer directly, beside the browser: what a page did is checked against it. */
export let post: Awaited<ReturnType<typeof login>>['post'];
export let ids: PageIds;
/** Whether Today's question was answered yet: pages.test.ts does it on the page, the others as they begin. */
export const today = { answered: false };
let question = 0;
/** The second project's expert, seeded in use (0.38). */
let expert = 0;
/** Answer it as the page does, for tests of what comes after. */
export async function answerQuestion() {
  await post('research/answer', { question, answer: 'Yes', via: 'web' });
  today.answered = true;
}

/** The scripted model: two experiments for the run, a chat answer, and a line for the session. */
export function reply(request: FakeRequest) {
  const system = messageText(request.messages[0]?.content);
  if (system.includes('automated experiment log'))
    return {
      text: JSON.stringify({
        lessons: ['Halving iterations to 500 lowered the score.'],
        next: ['Try 250.'],
      }),
    };
  if (system.includes('long-term memory')) return { text: '{"ops":[],"episode":null}' };
  if (system.includes("MyPi's assistant")) return { text: ANSWERED };
  if (!request.tools?.some((tool) => tool.function.name === 'submit_experiment'))
    return { text: 'It prints the iteration count in params.json as the score.' };
  const all = request.messages.map((m) => messageText(m.content)).join('\n');
  const first = Number(/Experiment (\d+) of/.exec(all)?.[1] ?? 0) === 1;
  const value = first ? 500 : 900;
  if (!request.messages.some((m) => m.role === 'tool'))
    return {
      toolCalls: [
        {
          name: 'write',
          arguments: { path: 'params.json', content: `{"iterations": ${value}}\n` },
        },
      ],
    };
  return {
    toolCalls: [
      {
        name: 'submit_experiment',
        // The first agent says what it expects (0.27); the second says nothing, as before.
        arguments: {
          hypothesis: `Set iterations to ${value}`,
          summary: 'ok',
          ...(first ? { cause: 'Too many iterations', expected: 480 } : {}),
        },
      },
    ],
  };
}
/** Ask until `done` says the answer is the one we wait for. */
export async function until<T>(what: string, ask: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 240; i++) {
    const value = await ask();
    if (done(value)) return value;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}.`);
}
/**
 * Seed the scratch HOME: three notes, one finished run of two experiments, one Ask MyPi chat with
 * an answer, one research setup chat, and one Pi session that stays open. For Today, a question
 * the run asked and a note flagged for a look. For Work and the projects, a second project with a
 * note, a run stopped days ago and a Claude Code session. Returns the ids the addresses need.
 */
export async function seed(): Promise<PageIds> {
  type Task = { id: string; name: string; state: string; projectName?: string; agent?: string };
  ({ post } = await login(env, repo));
  const [, , session] = await Promise.all([
    mypi(env, repo, 'research', 'run', 'speed', '--worktree-only'),
    // The first two are about the project, the third about the person: said outside the repo.
    Promise.all([
      // The first names where it applies (0.34): its row says so.
      ...NOTES.map((text, i) =>
        mypi(env, i < 2 ? repo : dir.path, 'remember', ...(i ? [] : ['--paths', PATHS]), text),
      ),
      mypi(env, repo, 'remember', GONE),
      mypi(env, repo, 'remember', ANN_NOTE),
      mypi(env, site, 'remember', SITE_NOTE),
    ]),
    (async () => {
      pi = new PiRpc(env, repo);
      await pi.prompt(PI_SESSION);
      const list = await until(
        'the session to be listed',
        async () => (await post('sessions/list')).body as { live: { id: string }[] },
        (l) => l.live.length > 0,
      );
      return list.live[0]!.id;
    })(),
    (async () => {
      const asked = (await post('chat/new', { scope: 'global' })).body.chat as { id: string };
      await post('chat/send', { chat: asked.id, text: ASKED, page: { page: 'home' } });
      await until(
        'the chat to be answered',
        async () => (await post('chat/get', { chat: asked.id })).body,
        (c) =>
          (c.chat as { state: string }).state === 'idle' &&
          (c.messages as { role: string }[]).some((m) => m.role === 'assistant'),
      );
    })(),
  ]);
  // A setup chat needs a project MyPi knows: the notes above made this repository one.
  const setup = await post('chat/new', { scope: 'setup', repo });
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  const task = await until(
    'the research run to finish',
    async () => ((await post('research/list')).body.tasks as Task[])[0],
    (t) => !!t && ['done', 'failed', 'stopped'].includes(t.state),
  );
  // The list names the run's project as its page does, and the agent that did its work (0.29).
  expect(task).toMatchObject({ name: 'speed', projectName: 'toy', agent: 'pi' });
  const snapshot = (await post('research/snapshot', { task: task!.id })).body as {
    experiments: { n: number; status: string; agent: string }[];
  };
  expect(task!.state).toBe('done');
  expect(snapshot.experiments.map((e) => e.status)).toEqual(['kept', 'discarded']);
  type Note = { id: number; text: string; project: string | null; source: string };
  // The three notes, and the two the finished run saved from what it measured (0.30: its kept
  // change and its dead end), so Home counts the same every time.
  const notes = await until(
    "the notes and the run's two to be saved",
    async () => (await post('memory/list', { everywhere: true })).body as unknown as Note[],
    (all) =>
      NOTES.every((text) => all.some((n) => n.text === text)) &&
      all.filter((n) => n.source.startsWith('research:')).length === 2,
  );
  const note = notes.find((n) => n.text === NOTES[0])!;
  siteProject = (
    await until(
      "the second project's note to be saved",
      async () => (await post('memory/list', { everywhere: true })).body as unknown as Note[],
      (all) => all.some((n) => n.text === SITE_NOTE && n.project),
    )
  ).find((n) => n.text === SITE_NOTE)!.project!;
  expect(siteProject).not.toBe(note.project);
  // Its session: Claude Code's own transcript, read from that agent's folder.
  await until(
    'the Claude Code session to be listed',
    async () => (await post('sessions/list')).body.recent as { agent?: string; scope?: string }[],
    (recent) => recent.some((s) => s.agent === 'claude-code' && s.scope === siteProject),
  );
  // Today's Needs you: the question, and the note flagged as the daily job does.
  const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
  try {
    // The second project's run: it looked into a question, and was stopped three days ago.
    const days = (n: number) => Date.now() - n * 86_400_000;
    new TaskStore(db).create({
      id: 'site-run-1',
      name: SITE_RUN,
      project: siteProject,
      repo: site,
      specPath: join(site, '.mypi', 'research', 'slow-builds.md'),
      specHash: 'seeded',
      spec: { question: 'Why did the build get slower?' },
      kind: 'explore',
      isolation: 'worktree',
      direction: null,
    });
    db.prepare(
      `UPDATE tasks SET state = 'stopped', stop_reason = 'Stopped by you', created = ?, started = ?, ended = ? WHERE id = 'site-run-1'`,
    ).run(days(4), days(4), days(3));
    question = new Inbox(db).ask({
      task: task!.id,
      askedBy: 'lead',
      text: QUESTION,
      options: ['Yes', 'Not now'],
      defaultAnswer: 'Not now',
    }).id;
    // The service's own daily job may have flagged it already.
    flagMissingPaths(db);
    const flagged = db.prepare('SELECT review FROM items WHERE text = ?').get(GONE) as {
      review: string | null;
    };
    expect(JSON.parse(flagged.review ?? '{}')).toMatchObject({ reason: 'missing' });
    // A note with a track record (0.30): its row says it in one line under the note.
    db.prepare(
      `UPDATE items SET injected = 12, use_count = 4, cited = 3, applied = 1, helpful = 2,
         last_used = ? WHERE text = ?`,
    ).run(days(3), NOTES[0]!);
    // A teammate, Ann: her note came by sync, and so did a dead end one of her runs measured two
    // days ago (0.30). Nothing here is in a team: only the rows say who wrote them.
    db.prepare(`INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann')`).run();
    db.prepare(`UPDATE items SET author = 'u_ann' WHERE text = ?`).run(ANN_NOTE);
    db.prepare(
      `INSERT INTO tried(project, task, n, run_name, metric, direction, cause, change, expected,
         measured, base, result, gain, agent, model, at, origin)
       VALUES (?, 'run-ann-1', 3, 'faster start', 'score', 'minimize', ?, 'Turn logging off',
         950, 1003, 1000, 'discarded', -3, 'claude-code', 'claude-code/opus', ?, 'u_ann:run-ann-1')`,
    ).run(note.project, ANN_TRIED, days(2));
    seedWatches(db, note.project!);
    expert = seedExpert(db, siteProject);
  } finally {
    db.close();
  }
  // The discarded experiment: its highlighted row can be told from a row that was kept.
  const experiment = snapshot.experiments[1]!;
  return {
    project: note.project!,
    note: note.id,
    query: 'tests',
    run: task!.id,
    agent: experiment.agent,
    experiment: experiment.n,
    chat: (setup.body.chat as { id: string }).id,
    session,
    // No team here: the page says the run is gone (see TODAY).
    teamRun: 'u1:t1',
    // The watch that got worse: its page has the most to show.
    watch: WATCH_WORSE,
    // Nobody is in a team here: these two are answered as `ANSWERS` says (0.35).
    person: BEN.id,
    thread: 'th_example0000000001',
    // Nor is there a board (0.36).
    goal: GOAL,
    expert,
  };
}
/**
 * An expert in use (0.38): a topic of the second project with its note, as the topic maker leaves one, and the person's
 * yes. Set straight in the memory: the first project's pages stay as they were.
 */
function seedExpert(db: ReturnType<typeof openDb>, project: string): number {
  const now = Date.now();
  const topic = Number(
    db
      .prepare('INSERT INTO topics(scope, name, summary, created, updated) VALUES (?, ?, ?, ?, ?)')
      .run(
        project,
        EXPERT_NAME,
        'The site is built with make html; the output goes to _build.',
        now,
        now,
      ).lastInsertRowid,
  );
  db.prepare('UPDATE items SET topic = ? WHERE text = ?').run(topic, SITE_NOTE);
  return Number(
    db
      .prepare(
        `INSERT INTO experts(scope, topic, state, created, decided, updated) VALUES (?, ?, 'used', ?, ?, ?)`,
      )
      .run(project, topic, now, now, now).lastInsertRowid,
  );
}
/**
 * The three watches of the first project, as their ticks would have left them, with what they
 * measured over three days. Set straight in the memory: nothing measures while the test runs.
 */
export function seedWatches(db: ReturnType<typeof openDb>, project: string) {
  const now = Date.now();
  const ago = (hours: number) => now - hours * 3_600_000;
  const sha = (ref: string) => git(repo, 'rev-parse', ref);
  const good = sha('release~3');
  const [r1, r2, r3] = [sha('release~2'), sha('release~1'), sha('release')];
  const [n1, n2] = [sha('develop~1'), sha('develop')];
  const store = new WatchStore(db);
  const measured = db.prepare(
    `INSERT INTO measurements(task, at, kind, commit_sha, value, ms) VALUES (?, ?, 'watch', ?, ?, 40)`,
  );
  const runs = (watch: string, commit: string, hours: number, values: number[]) =>
    values.forEach((value, i) => measured.run(watch, ago(hours) + i * 60_000, commit, value));
  const add = (
    id: string,
    name: string,
    branch: string,
    kind: 'optimize' | 'build',
    patch: Parameters<WatchStore['update']>[1],
  ) => {
    // The next 02:00 at least an hour away, so no tick measures one while the test runs.
    const at = new Date(now + 3_600_000);
    if (at.getHours() >= 2) at.setDate(at.getDate() + 1);
    const nextAt = at.setHours(2, 0, 0, 0);
    store.create({ id, name, repo, project, branch, kind, everyMs: null, atMinute: 120, nextAt });
    store.update(id, { specHash: 'seeded', alerted: true, ...patch });
    db.prepare('UPDATE watches SET created = ? WHERE id = ?').run(ago(74), id);
  };
  const latency = {
    metric: 'latency_ms',
    direction: 'minimize' as const,
    goodCommit: good,
    goodValue: 512,
    noiseSd: 4.4,
    noiseDf: 5,
    threshold: 0,
    repeat: 3,
  };
  const calibrated = [508, 515, 511, 517, 506, 515];
  add(WATCH_QUIET, 'latency', 'develop', 'optimize', {
    ...latency,
    state: 'watching',
    lastCommit: n2,
    lastValue: 517,
    lastAt: ago(24),
    reason: `Within the noise at ${n2.slice(0, 7)}: 517 ms against 512 ms`,
  });
  runs(WATCH_QUIET, good, 72, calibrated);
  runs(WATCH_QUIET, n1, 48, [514, 510, 516]);
  runs(WATCH_QUIET, n2, 24, [519, 515, 517]);
  add(WATCH_WORSE, 'latency', 'release', 'optimize', {
    ...latency,
    state: 'tripped',
    everyMs: 86_400_000,
    atMinute: null,
    nextAt: ago(2) + 86_400_000,
    lastCommit: r3,
    lastValue: 640,
    lastAt: ago(2),
    trippedCommit: r3,
    trippedValue: 640,
    trippedAt: ago(2),
    reason: `latency_ms got worse: 512 → 640 ms at ${r3.slice(0, 7)}`,
  });
  runs(WATCH_WORSE, good, 72, calibrated);
  runs(WATCH_WORSE, r1, 48, [513, 509, 516]);
  runs(WATCH_WORSE, r2, 24, [511, 518, 514]);
  runs(WATCH_WORSE, r3, 2.2, [641, 636, 645]);
  // Looked worse: measured in pairs with the good commit, which confirmed it.
  [513, 638, 509, 643, 515, 639].forEach((value, i) =>
    measured.run(WATCH_WORSE, ago(2.1) + i * 60_000, i % 2 ? r3 : good, value),
  );
  add(WATCH_BUILD, 'smoke', 'release', 'build', {
    state: 'paused',
    goodCommit: r3,
    goodValue: 1,
    noiseSd: 0,
    threshold: 0,
    repeat: 1,
    lastCommit: r3,
    lastValue: 1,
    lastAt: ago(2),
    reason: `Acceptance passes at ${r3.slice(0, 7)}`,
  });
  for (const [commit, hours] of [
    [good, 72],
    [r1, 48],
    [r2, 24],
    [r3, 2],
  ] as const)
    runs(WATCH_BUILD, commit, hours, [1]);
}

export const has = (selector: string) => `!!document.querySelector(${JSON.stringify(selector)})`;
export const h1 = (text: string) =>
  `[...document.querySelectorAll('main h1')].some((h) => h.innerText.includes(${JSON.stringify(text)}))`;
export const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
export const both = (...all: string[]) => all.map((one) => `(${one})`).join(' && ');
/**
 * The numbers in the page's text with more than 4 significant digits (0.32): "1.1968" or
 * "±0.00526308", the newcomer's. Code, branch names and the toy repository's commits are names,
 * not numbers: a commit's short name can be all digits. From 1,000 up a whole number keeps its
 * digits, its thousands marked, as readableNumber says it: "62,907".
 */
export const longNumbers = () => `(() => {
  const commits = new Set(${JSON.stringify(
    git(repo, 'rev-list', '--all')
      .split('\n')
      .filter(Boolean)
      .map((sha) => sha.slice(0, 7)),
  )});
  const long = [];
  const walker = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('code, pre')) continue;
    const words = node.data
      .split(/\\s+/)
      .filter((word) => !word.includes('/') && !commits.has(word.replace(/^\\W+|\\W+$/g, '')))
      .join(' ');
    for (const number of words.match(/(?<![\\w.,])\\d[\\d,]*(?:\\.\\d+)?(?!\\w)/g) ?? []) {
      const [whole, part] = number.replace(/,$/, '').split('.');
      const digits = (whole.replace(/,/g, '') + (part ?? '')).replace(/^0+/, '');
      const marked = part === undefined && whole.includes(',');
      if (!marked && (part === undefined ? digits.replace(/0+$/, '') : digits).length > 4)
        long.push(number);
    }
  }
  return long;
})()`;
/**
 * The pages that read runs' numbers (0.32): a run's page, Today, Work, a project's Overview and
 * Work, What was tried, and a run the team shared.
 */
export const readsRuns = (entry: PageEntry) =>
  ['run', 'home', 'work', 'team-run'].includes(entry.page) ||
  (entry.page === 'project-page' &&
    /^#\/p\/[^/?]+(?:\/work)?(?:$|\/knowledge\?show=tried)/.test(entry.hash));
/** The Work list has this many rows, and the kind filter is set to this. */
export const workRows = (n: number) =>
  `document.querySelectorAll('main ul.work-rows a.work-row').length === ${n}`;
/** The same, where some rows have no page: a teammate's run at work. */
const workRowsOf = (n: number) =>
  `document.querySelectorAll('main ul.work-rows .work-row').length === ${n}`;
export const kindIs = (kind: string) =>
  `document.querySelector("main .work-filters select[aria-label='Kind']")?.value === ${JSON.stringify(kind)}`;
/**
 * What tells that a page has rendered: its heading, or the part only that page has. An expression
 * for the browser, by the entry's name in PAGES. Every entry needs one.
 */
export function shows(name: string): string | undefined {
  const tab = (label: string) =>
    `document.querySelector("main nav.tabs a[aria-current='page']")?.innerText === ${JSON.stringify(label)}`;
  /**
   * A project's Knowledge tab with its filters set so (0.30): the kind and whose, as its menus say,
   * and the notes it lists, each of these types.
   */
  const knowledge = (show: string, from: string, types: string[]) =>
    both(
      h1('toy'),
      tab('Knowledge'),
      `document.querySelector("main .knowledge-filters select[aria-label='Kind']")?.value === ${JSON.stringify(show)}`,
      `document.querySelector("main .knowledge-filters select[aria-label='From']")?.value === ${JSON.stringify(from)}`,
      has('main article.note'),
      `[...document.querySelectorAll('main article.note .note-meta > .badge:first-child')].every((b) => ${JSON.stringify(types)}.includes(b.innerText))`,
    );
  /** What was tried, as its tab lists it: the causes of its findings, in their order. */
  const tried = (from: string, causes: string[]) =>
    both(
      h1('toy'),
      tab('Knowledge'),
      `document.querySelector("main .knowledge-filters select[aria-label='From']")?.value === ${JSON.stringify(from)}`,
      `[...document.querySelectorAll('main .tried-list .finding-cause strong')].map((s) => s.innerText).join('|') === ${JSON.stringify(causes.join('|'))}`,
    );
  const run = (part: string) => both(h1('speed'), part);
  /** What next's actions (0.32): one row of two buttons as wide as each other, these labels. */
  const pair = (labels: string[]) =>
    `(() => { const b = [...document.querySelectorAll('main .what-next .next-pair > :is(a, button)')]; const r = b.map((e) => e.getBoundingClientRect()); return b.map((e) => e.innerText).join('|') === ${JSON.stringify(labels.join('|'))} && Math.abs(r[0].width - r[1].width) < 1 && Math.abs(r[0].top - r[1].top) < 1; })()`;
  const guide = (doc: string) => has(`.help-nav a[aria-current='page'][href='#/help/${doc}']`);
  const all: Record<string, string> = {
    // Today: its start box, and under Needs you the notes to review and (until it is answered
    // below) the question.
    home: both(
      h1('Today'),
      has('main form.today-start'),
      `[...document.querySelectorAll('main ul.needs > li')].map((li) => li.innerText).join('|').includes(${JSON.stringify(today.answered ? '1 note needs a look' : QUESTION)})`,
      says('1 note needs a look'),
    ),
    // Every project, each with its counts: the first one's notes and its run.
    projects: both(
      h1('Projects'),
      `[...document.querySelectorAll('main ul.project-rows a.project-row')].map((a) => a.querySelector('strong').innerText.trim()).sort().join() === 'site,toy'`,
      says(' · 1 run'),
    ),
    // A project's page: its name, how it syncs, and its four tabs. Overview has the session
    // that is open, its run and (until it is answered below) the question the run asked.
    project: both(
      h1('toy'),
      tab('Overview'),
      says('On this computer only'),
      `document.querySelectorAll('main .project-overview ul.running a.running-row').length === 1`,
      // On the project's own page, its rows do not name the project again.
      `!document.querySelector('main .project-overview ul.running .running-main .small').innerText.includes('toy')`,
      `document.querySelectorAll('main .project-overview ul.work-rows a.work-row').length === 1`,
      today.answered ? 'true' : says(QUESTION),
      // What was tried (0.30): the newest dead end and the newest change that was kept.
      `[...document.querySelectorAll('main .project-overview ul.tried-latest > li')].map((li) => li.querySelector('.badge').innerText).join() === 'dead end,kept'`,
    ),
    // Its run and its session, and its three watches (0.31).
    'project-work': both(
      h1('toy'),
      tab('Work'),
      `document.querySelectorAll('main ul.work-rows.in-project a.work-row').length === 5`,
      says('Being set up'),
    ),
    // The run's notes say they were measured (0.30), and Ann's says it is hers.
    'project-knowledge': both(
      h1('toy'),
      tab('Knowledge'),
      has('main article.note'),
      `[...document.querySelectorAll('main article.note .note-meta .badge')].some((b) => b.innerText === 'measured')`,
      `[...document.querySelectorAll('main article.note .note-meta .badge')].some((b) => b.innerText === 'from Ann')`,
      // Where the first note applies, under its text (0.34).
      `[...document.querySelectorAll('main article.note .note-paths')].map((p) => p.innerText).join('|') === 'Applies to tests/**, scripts/test.sh'`,
    ),
    // Its filters (0.30): how the project works, commands, notes that need a look, and yours.
    'project-knowledge-how': knowledge('how', '', ['preference', 'convention', 'decision']),
    'project-knowledge-commands': both(knowledge('commands', '', ['command']), says(ANN_NOTE)),
    'project-knowledge-review': both(knowledge('review', '', ['convention']), says(GONE)),
    'project-knowledge-you': both(
      knowledge('', 'you', ['convention', 'lesson']),
      `!${says(ANN_NOTE)}`,
    ),
    // What the runs tried: dead ends first (the run's own, then Ann's of two days ago), then the
    // change that was kept, each with its numbers, its run and who ran it.
    'project-knowledge-tried': both(
      tried('', ['Set iterations to 900', ANN_TRIED, 'Too many iterations']),
      `document.querySelectorAll('main .tried-list .finding.dead-end').length === 2`,
      has('main .tried-list .finding.kept'),
      says('score: expected 480, measured 500, against 1,000'),
      // A dead end reads against the version it was built on, as its result word does.
      says('score: measured 900, against 500'),
      says('by Ann'),
      `[...document.querySelectorAll("main .tried-list a[href^='#/research/']")].length === 2`,
    ),
    'project-knowledge-team': both(
      tried('team', [ANN_TRIED]),
      says('faster start #3 · by Ann · Claude Code'),
      `!${has("main .tried-list a[href^='#/research/']")}`,
    ),
    'project-settings': both(
      h1('toy'),
      tab('Settings'),
      has('main .project-settings #project-name'),
    ),
    // Work: both projects' runs, sessions and watches in one list, under the run being set up.
    work: both(h1('Work'), says('Being set up'), workRows(7)),
    'work-runs': both(h1('Research runs'), kindIs('runs'), workRows(2)),
    'work-sessions': both(h1('Sessions'), kindIs('sessions'), workRows(2)),
    // Knowledge (0.30): the notes about you in a few lines, what was learned this week, and every
    // project with its notes, each leading to its Knowledge tab.
    knowledge: both(
      h1('Knowledge'),
      has("main .knowledge input[type='search']"),
      says('I like concise answers'),
      // This week's notes and findings: Ann's dead end of two days ago is among them.
      `[...document.querySelectorAll('main ul.learned .badge')].some((b) => b.innerText === 'dead end')`,
      `[...document.querySelectorAll('main ul.learned .badge')].some((b) => b.innerText === 'kept')`,
      says(ANN_TRIED),
      // A run's measured notes are its findings already: each attempt is listed once.
      `![...document.querySelectorAll('main ul.learned li')].some((li) => li.innerText.includes('Dead end: Set iterations'))`,
      `[...document.querySelectorAll('main .knowledge-project-rows .grow')].map((s) => s.innerText).sort().join() === 'site,toy'`,
    ),
    'memories-you': both(h1('About you'), has('main article.note')),
    'memories-all': both(h1('All notes'), has('main article.note')),
    // The team's handbook: here, in no team, it says where to start one.
    'memories-handbook': both(h1('Team handbook'), says('You are not in a team yet.')),
    // Import (0.40): nothing looked at yet, so the first step.
    'memories-import': both(h1('Import'), says('Look on this computer')),
    // The note's record: recalled, cited, acted on, confirmed, last used (0.30).
    'memories-note': both(
      has(`main #note-${ids.note}.kept`),
      `/^Recalled \\d+× · cited 3 · acted on 1 · confirmed 2 · last used 3d ago$/.test((document.querySelector('main #note-${ids.note} .note-record')?.innerText ?? '').replace(/\\s/g, ' '))`,
    ),
    'memories-search': both(h1(`Notes about “${ids.query}”`), has('main article.note')),
    history: both(h1('History'), tab('Changes'), has('main ul.changes > li')),
    'history-recall': both(h1('History'), tab('Last recall'), has('main :is(.recalled, .empty)')),
    'history-sessions': both(h1('History'), tab('Sessions'), has('main ul.episodes')),
    // One form: the three kinds of run as cards, then its steps. The first is the repository.
    'research-new': both(
      h1('New run'),
      `document.querySelectorAll("main [role='radiogroup'][aria-label='Kind of run'] [role='radio']").length === 3`,
      has('main ol.steps'),
    ),
    // Pi has no model and Claude Code is ready (0.32): Claude Code does the experiments, and
    // drafting says plainly why it cannot run, with the spec to write below.
    'research-new-no-pi': both(
      h1('New run'),
      says(
        'Drafting runs on Pi, which has no model here: run mypi and type /login. Or write the spec below yourself.',
      ),
      `[...document.querySelectorAll("main [aria-label='How to write the spec'] button")].find((b) => b.innerText === 'Talk it through')?.disabled === true`,
      `document.querySelector("main [aria-label='How to write the spec'] button[aria-pressed='true']")?.innerText === 'Write a spec'`,
      has('main textarea.spec-editor'),
      `document.querySelector("main select[aria-label='Agents are']")?.value === 'claude-code'`,
    ),
    // A setup chat's page continues that chat in the Ask panel, at any width.
    'research-setup': both(h1('New run'), has('aside.rail')),
    // The first-run page (0.32): an agent is ready here (Pi has the fake model), so its step is
    // folded and the repository is next.
    start: both(
      h1('Find a goal'),
      has('main ol.start-steps > li.done .folded'),
      has("main input[aria-label='A folder with a git repository']"),
    ),
    // Its states, with canned answers (see the test of them): goals measured, the first picked.
    'start-goals': both(
      h1('Find a goal'),
      `document.querySelectorAll("main .goal-cards [role='radio']").length === 3`,
      `document.querySelector("main .goal-cards [role='radio'][aria-checked='true']")?.innerText.includes('Make the tests faster')`,
      says('Left out: Fix lint problems'),
      says('Up to 10 attempts or 30 minutes, 2 agents, using Claude Code.'),
    ),
    'start-measuring': both(
      h1('Find a goal'),
      says('Measuring in a copy of your repository. This takes a few minutes.'),
      has('main .start-measuring .elapsed'),
    ),
    'start-no-agent': both(
      h1('Find a goal'),
      says('No agent can do the work here yet.'),
      `document.querySelectorAll('main .start-fixes > li').length === 3`,
      has('main .start-fixes .copy-line'),
      `!${has('main .start-steps > li:nth-child(2)')}`,
    ),
    'start-no-goals': both(
      h1('Find a goal'),
      says('Describe your goal.'),
      has("main input[aria-label='Your goal']"),
      `[...document.querySelectorAll('main .start-steps button')].some((b) => b.innerText === 'Try a sample instead')`,
    ),
    'start-problem': both(
      h1('Find a goal'),
      says('Its packages are not installed.'),
      `document.querySelector('main .check-problems .copy-line code')?.innerText === 'npm install'`,
      `!${has('main .goal-cards')}`,
    ),
    // A run's page: its four figures above its four tabs. Overview is the first, and ends with
    // the playbook, which has an address of its own.
    run: run(
      both(
        tab('Overview'),
        `document.querySelectorAll('main dl.stat-tiles > div').length === 4`,
        has('main .overview svg'),
        has('main .overview table.latest'),
      ),
    ),
    'run-playbook': run(both(tab('Overview'), has('main .overview #run-playbook form'))),
    // A first run, from the first-run page (0.32): a note on what happens, above What next.
    'run-first': run(both(tab('Overview'), has('main .overview .first-note'))),
    // What next on a finished run (0.32): the kept change's branch and its merge line, Watch
    // this, and another goal; with nothing kept, the report's line, another goal and Run longer.
    'run-kept': run(
      both(
        has('main .what-next .copy-line'),
        has('main .what-next .watch-this'),
        `document.querySelectorAll('main .watch-this').length === 1`,
        `document.querySelector("main .what-next a[href^='#/start?repo=']")?.innerText === 'Find another goal'`,
        // Watch this and another goal share a row; Watch's line is under it.
        pair(['Watch this', 'Find another goal']),
        // What to do with the spec MyPi leaves in the repository (0.32).
        `document.querySelector('main .what-next .spec-kept')?.innerText === ${JSON.stringify("MyPi keeps this run's spec in .mypi/research/speed.md. Commit .mypi/ to run it again later, or add .mypi/ to .gitignore.")}`,
        `document.querySelectorAll('main .what-next .spec-kept code').length === 3`,
        `document.querySelector('main .what-next .watch-this > p')?.innerText === 'Measure it again on a schedule, and hear when it slips.'`,
      ),
    ),
    // A run whose agent could not run (0.32): What next has the error and its fix, and Run
    // again; the error is not said twice.
    'run-agent-failed': run(
      both(
        has('main .what-next.failed'),
        // Its commands in code, without their backticks.
        `document.querySelector('main .what-next .run-error')?.innerText === ${JSON.stringify(CODEX_FAILED.replace(/`/g, ''))}`,
        `document.querySelectorAll('main .what-next .run-error code').length === 1`,
        `[...document.querySelectorAll('main .what-next button')].map((b) => b.innerText).join('|') === 'Run again'`,
        `!${has('main .what-next .copy-line')}`,
        `!${has('main .focus .notice.error')}`,
        // One way forward (0.32): no Resume in the header, which would meet the same error.
        `![...document.querySelectorAll('main .ws-head button')].some((b) => b.innerText === 'Resume')`,
        // Where it is: its edge in the failure colour, as its state's.
        `getComputedStyle(document.querySelector('main .focus.failed')).borderLeftColor === getComputedStyle(document.querySelector('main .ws-head h1 .badge.bad')).color`,
      ),
    ),
    'run-nothing-kept': run(
      both(
        says('Nothing beat the baseline.'),
        // 0.33: no evidence, in one sentence, never an empty box.
        `document.querySelector('main #run-evidence p')?.innerText === 'No evidence: this run kept no change.'`,
        `!${has('main .what-next .copy-line')}`,
        // Watch this stays where 0.31 put it, above the tabs.
        `!${has('main .what-next .watch-this')}`,
        `document.querySelector("main .what-next a[href^='#/start?repo=']")?.innerText === 'Try another goal'`,
        `[...document.querySelectorAll('main .what-next button')].some((b) => b.innerText === 'Run longer')`,
        pair(['Try another goal', 'Run longer']),
        has('main .what-next .spec-kept'),
      ),
    ),
    // Nothing kept, and the agents withdrew attempts (0.32): the report's line, then what they
    // said; another goal still first.
    'run-nothing-kept-withdrawn': run(
      both(
        `document.querySelector('main .what-next p')?.innerText === ${JSON.stringify(`Nothing beat the baseline. Agents said: ${WITHDRAWN_REASON}.`)}`,
        `document.querySelector("main .what-next a[href^='#/start?repo=']")?.innerText === 'Try another goal'`,
        pair(['Try another goal', 'Run longer']),
      ),
    ),
    // Most attempts withdrawn (0.32): the agents said the number cannot move within the spec, so
    // Run longer gives way to writing your own goal, which opens the New run form.
    'run-cannot-move': run(
      both(
        `document.querySelector('main .what-next p')?.innerText === ${JSON.stringify(`Nothing beat the baseline. Agents said: ${WITHDRAWN_REASON}.`)}`,
        `![...document.querySelectorAll('main .what-next button')].some((b) => b.innerText === 'Run longer')`,
        `document.querySelector("main .what-next a[href^='#/research/new?kind=optimize&repo=']")?.innerText === 'Write your own goal'`,
        pair(['Try another goal', 'Write your own goal']),
      ),
    ),
    // Paused for its provider's limit (0.32): running, until when, and no Resume, which would only
    // wait again. The reviewer's notes stopped nothing: plain notes, under a line that says so.
    'run-waiting': run(
      both(
        `document.querySelector('main .ws-head h1 .badge')?.innerText === 'running'`,
        `/^Waiting for the provider until .+; it goes on by itself\\.$/.test(document.querySelector('main .ws-head .notice.waiting')?.innerText ?? '')`,
        `![...document.querySelectorAll('main .ws-head button')].some((b) => b.innerText === 'Resume')`,
        `[...document.querySelectorAll('main .ws-head button')].some((b) => b.innerText === 'Stop')`,
        `document.querySelector('main .focus h2')?.innerText === document.querySelector('main .ws-head .notice.waiting')?.innerText`,
        `document.querySelector('main .rigor .review-notes > p')?.innerText === 'A reviewer checked the measure before the run. These notes did not stop it.'`,
        `document.querySelectorAll('main .rigor .review-notes .notice').length === 3`,
        `!${has('main .rigor .notice.error')}`,
        `!${has('main .rigor .notice.warn')}`,
      ),
    ),
    // A note the failed run's error repeats stopped it: the warning colour, apart from the rest.
    'run-review-stopped': run(
      both(
        `document.querySelector('main .rigor .notice.error')?.innerText === ${JSON.stringify(STOPPING_NOTE)}`,
        `document.querySelectorAll('main .rigor .notice.error').length === 1`,
        `document.querySelectorAll('main .rigor .review-notes .notice').length === 1`,
      ),
    ),
    // 0.33: the run's evidence, in its Overview, where Today's evidence lines open it.
    'run-evidence': run(both(tab('Overview'), has('main .overview #run-evidence h3'))),
    // Its states, with canned answers (see the test of them). Complete, sent by itself, and posted
    // on its pull request: the word, the code and the checks, what nobody checked, a plain link.
    'run-evidence-complete': run(
      both(
        tab('Overview'),
        `document.querySelector('main #run-evidence h3 .badge.good')?.innerText === 'complete'`,
        `!${has('main #run-evidence .evidence-why')}`,
        `document.querySelector('main #run-evidence p.small')?.innerText === 'Covers commit 9c41e07, 2 changed files.'`,
        `document.querySelector('main #run-evidence .evidence-checks')?.innerText.includes('pnpm test')`,
        `document.querySelectorAll('main #run-evidence .evidence-gaps > li').length === 3`,
        `document.querySelector("main #run-evidence a[href='https://github.com/acme/api/pull/482']")?.innerText === 'pull request 482'`,
        says('MyPi posts and updates this card by itself.'),
        `!${has('main #run-evidence button.primary')}`,
        `[...document.querySelectorAll('main #run-evidence button')].some((b) => b.innerText === 'Show the card')`,
      ),
    ),
    // Partial: why in one sentence, marked by the server after a push, and Post after "ask".
    'run-evidence-partial': run(
      both(
        tab('Overview'),
        `document.querySelector('main #run-evidence h3 .badge.warn')?.innerText === 'partial'`,
        `document.querySelector('main #run-evidence .evidence-why')?.innerText === '1 file changed after the check: src/test/setup.ts.'`,
        says("Marked partial by MyPi's server after a push to pull request 482."),
        `document.querySelector('main #run-evidence button.primary')?.innerText === 'Post evidence'`,
      ),
    ),
    // A session that ran checks: the same section, folded to its heading above the transcript,
    // which says the one question for its project waits.
    'session-evidence': both(
      h1(PI_SESSION),
      has('main .s-item.s-assistant'),
      `document.querySelector('main #session-evidence summary h3 .badge')?.innerText === 'complete'`,
      `document.querySelector('main #session-evidence summary .evidence-waits')?.innerText === 'One question waits for you'`,
      `!document.querySelector('main #session-evidence details').open`,
    ),
    // Today with every evidence line (0.33): the question first, then the newest.
    'home-evidence': both(
      h1('Today'),
      `[...document.querySelectorAll('main ul.needs > li .need-top .tag')].map((b) => b.innerText).filter((t) => t.startsWith('Post evidence') || t.startsWith('Evidence')).join('|') === 'Post evidence?|Evidence partial|Evidence ready|Evidence refused'`,
      `document.querySelector('main ul.needs .copy-line code')?.innerText === 'mypi evidence --run speed'`,
      says('The App is not installed on acme/api.'),
    ),
    // Settings (0.33): the answer for new projects, and each project with its own.
    'settings-evidence': both(
      has('main section.settings h2'),
      `document.querySelector("main select[aria-label='Post evidence on pull requests']")?.value === 'ask'`,
      `document.querySelector("main select[aria-label='Post evidence for api']")?.value === 'always'`,
      `document.querySelector("main select[aria-label='Post evidence for web']")?.value === 'never'`,
      says('It syncs to no MyPi server, so nothing is posted.'),
    ),
    // Today (0.32): the waiting run is running now, and says until when.
    'home-waiting': both(
      h1('Today'),
      `[...document.querySelectorAll('main ul.running a.running-row')].some((a) => a.querySelector('.badge')?.innerText === 'running' && /^Waiting for the provider until .+; it goes on by itself\\.$/.test(a.querySelector('.running-main .wait')?.innerText ?? ''))`,
    ),
    // A run measured in seconds, every digit its metric gave (0.32): on Today, in Work, on its
    // project's Overview, in What was tried and as the team shared it.
    'home-numbers': both(h1('Today'), has('main a.run-card'), says('bench seconds')),
    'work-numbers': both(h1('Work'), workRows(7), says(' s · last ')),
    'project-numbers': both(h1('toy'), tab('Overview'), says('bench seconds')),
    'project-tried-numbers': both(h1('toy'), tab('Knowledge'), says('bench seconds: ')),
    'team-run-numbers': both(h1('faster start'), says('bench seconds: ')),
    // Attempts: what was measured, then what is still to try, then the results item by item.
    'run-attempts': run(both(tab('Attempts'), has("main .attempts tr[id^='attempt-']"))),
    // A long idea and a long reason with a path wrap in their cell (0.32): nothing runs past the
    // cell, and on a wide window the table does not scroll sideways. On a phone it may. The reason
    // reads "The agent gave up: …", not the stored "withdrawn: …".
    'run-attempts-long': run(
      both(
        tab('Attempts'),
        says(LONG_REASON.slice(-40)),
        says('The agent gave up: Nothing in the editable scope'),
        `![...document.querySelectorAll('main .attempts td.hypothesis')].some((td) => td.innerText.includes('withdrawn:'))`,
        `[...document.querySelectorAll('main .attempts td.hypothesis')].every((td) => td.scrollWidth <= td.clientWidth + 1 && [...td.querySelectorAll('.badge')].every((b) => b.getBoundingClientRect().right <= td.getBoundingClientRect().right + 0.5))`,
        `innerWidth < 1000 || ((w) => w.scrollWidth <= w.clientWidth)(document.querySelector('main .attempts .table-wrap'))`,
      ),
    ),
    'run-attempt': run(has(`main .attempts tr#attempt-${ids.experiment}.discarded.at`)),
    // The newcomer's numbers (0.32): a run measured in seconds, with every digit its metric gave.
    'run-numbers': run(both(tab('Overview'), says('bench seconds'), has('main .overview .rigor'))),
    'run-numbers-attempts': run(
      both(tab('Attempts'), says('bench seconds'), has('main .attempts #run-items table')),
    ),
    'run-next': run(
      both(
        tab('Attempts'),
        has('main .attempts tbody.ideas tr.group'),
        `!${has("main .attempts tr[id^='attempt-']")}`,
        has('main .attempts form.add-idea'),
      ),
    ),
    'run-items': run(both(tab('Attempts'), has('main .attempts #run-items table'))),
    'run-agents': run(both(tab('Agents'), has('main ul.finished'))),
    'run-agent': run(has('main aside.drawer')),
    'run-report': run(both(tab('Report'), has('main .split .markdown'))),
    // A watch that got worse (0.31): what happened, its values in a chart, and the commits since
    // its good one, the good one last.
    watch: both(
      h1('latency'),
      has('main .watch-line .badge.bad'),
      has('main .watch-alert'),
      has('main .watch-page figure.viz svg'),
      `document.querySelectorAll('main ul.watch-commits > li').length === 4`,
    ),
    'session-new': both(h1('New session'), has('main section.new-session select option')),
    session: both(h1(PI_SESSION), has('main .s-item.s-assistant')),
    team: h1('Team'),
    'team-run': says('That shared run is gone.'),
    // 0.35: in no team, what the pages say; a teammate and a thread are answered from `ANSWERS`.
    people: both(h1('People'), says('You are not in a team yet.')),
    person: both(h1('Ben'), has('main form.ask-box textarea')),
    thread: both(h1("You asked Ben's MyPi"), has('main .said .mark.mypi')),
    // 0.36: a board with a card in each column, and the page of a goal that a run works on.
    board: both(
      h1('Board'),
      `[...document.querySelectorAll('main .board-column')].map((c) => c.querySelectorAll('li').length).join() === '2,4,2,2'`,
    ),
    'board-older': both(h1('Set aside, and done before'), has('main .board-older a.board-card')),
    'board-results': both(h1('Results from before'), workRowsOf(3)),
    goal: both(h1('A smaller first page'), has('main .board-ideas li')),
    // 0.38: Agents with Your MyPi on top and the second project's expert in use; and that expert, with its note.
    agents: both(
      h1('Agents'),
      has('main a.agents-mypi'),
      has(`main #expert-${ids.expert}`),
      says('Nothing proposed now.'),
    ),
    expert: both(
      h1(EXPERT_NAME),
      has('main .expert-line .badge.good'),
      says(SITE_NOTE),
      has('main ul.expert-notes li'),
    ),
    'your-mypi': both(h1('Your MyPi'), says('You are not in a team yet.')),
    'your-mypi-team': both(h1('Your MyPi'), says('You are not in a team yet.')),
    'your-mypi-projects': both(h1('Your MyPi'), says('You are not in a team yet.')),
    'your-mypi-did': both(h1('Your MyPi'), says('You are not in a team yet.')),
    settings: both(
      has('main section.settings h2'),
      // 0.34: sending how team rules are used is on, and says what it sends.
      `[...document.querySelectorAll('main label.setting')].some((l) => l.innerText.includes('Share how team rules are used') && l.innerText.includes('The team sees totals.') && l.querySelector("input[type='checkbox']")?.checked === true)`,
    ),
    // A link in bold words is one too, not its raw text (0.35.1).
    help: both(
      has('main .help article.paper h2'),
      guide('welcome'),
      has("main .help strong a[href='https://cloud.orqira.dev']"),
    ),
    'help-guide': both(has('main .help article.paper table'), guide('commands')),
    'help-anchor': both(has('main .help article.paper #projects-and-topics'), guide('memory')),
    // Its three charts are drawn, and the theme choice is there to try.
    kit: both(
      h1('Kit'),
      `document.querySelectorAll('main .kit figure.viz svg').length === 3`,
      has("main .kit [role='radiogroup'][aria-label='Theme']"),
    ),
  };
  return all[name];
}
/** True once the page has not changed for a moment (its data is in), or after three seconds. */
export const QUIET = `new Promise((resolve) => {
  const done = () => {
    observer.disconnect();
    clearTimeout(cap);
    resolve(true);
  };
  let timer = setTimeout(done, 150);
  const cap = setTimeout(done, 3000);
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(done, 150);
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
})`;
export const SETTLED = `document.fonts.status === 'loaded' &&
  ![...document.querySelectorAll('main p.muted')].some((p) => p.innerText.trim() === 'Loading…')`;
/** The next frame or two, so a changed scheme is on screen. */
export const PAINTED = `new Promise((resolve) => {
  setTimeout(resolve, 100, true);
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
})`;
// `clientWidth`, not `innerWidth`: on a phone Chrome zooms a page that is too wide out to fit, and
// `innerWidth` grows with it, so `scrollWidth <= innerWidth` holds there even when it scrolls.
export const MEASURED = `({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
  background: getComputedStyle(document.body).backgroundColor,
})`;
export interface Measured {
  scrollWidth: number;
  clientWidth: number;
  background: string;
}
// The shell's places: which of its two lists of them shows (the rail's, or the phone's bar), and
// whether the bar sits along the bottom of the window.
export const SHELL = `(() => {
  const shows = (el) => !!el && el.getClientRects().length > 0;
  const places = [...document.querySelectorAll('nav[aria-label="Places"]')].filter(shows);
  const tabs = document.querySelector('nav.shell-tabs');
  return {
    places: places.map((nav) => nav.className),
    rail: shows(document.querySelector('.shell-side .shell-dir')),
    atBottom: shows(tabs) && Math.round(tabs.getBoundingClientRect().bottom) === innerHeight,
  };
})()`;
export interface Shell {
  places: string[];
  rail: boolean;
  atBottom: boolean;
}
/** Open an address afresh: a full load, with nothing kept from the page before. */
export async function open(hash: string) {
  // The app remembers the Ask panel (open or closed, and its chat) in the browser. Forget it, so
  // every visit starts as a first one: the panel open on a wide window, closed on a phone.
  await chrome.evaluate(
    '(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} })()',
  );
  // By way of an empty page: an address that differs only after `#` would not load again.
  await chrome.goto('about:blank');
  await chrome.goto(`${link.base}/${hash}`);
}
/** Wait for a page's heading or landmark, then for its data and fonts. */
export async function shown(name: string) {
  await chrome.waitFor(shows(name)!);
  await chrome.evaluate(QUIET);
  await chrome.waitFor(SETTLED);
}
/** What the service cannot answer here, in no team, for a page of the list (0.35). */
export const ANSWERS: Record<string, Record<string, unknown>> = Object.fromEntries(
  Object.entries({
    person: 'person',
    thread: 'thread-answered',
    // 0.36: the pages of a board.
    board: 'board',
    'board-older': 'board-older',
    'board-results': 'board-results',
    goal: AT_GOAL,
  }).map(([page, state]) => [
    page,
    [...peopleStates(), ...boardStates()].find((s) => s.name === state)!.answers,
  ]),
);
/** Set a field's text as typing would, and press a button or a tick by its words. */
export const typeInto = (field: string, text: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(field)});
    Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${JSON.stringify(text)});
    field.dispatchEvent(new Event(field.localName === 'select' ? 'change' : 'input', { bubbles: true }));
  })()`);
export const pressIn = (words: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll('main :is(button, label, summary)')].filter((b) => b.innerText.trim().startsWith(${JSON.stringify(words)})).at(-1).click()`,
  );
/** A page as tall as what it holds, so what sticks to the window's edge stands where it ends. */
export async function tall(size: (typeof SIZES)[number], see: () => Promise<void>) {
  const height = await chrome.evaluate<number>('document.documentElement.scrollHeight');
  await chrome.resize({ ...size, height: Math.max(height, size.height) });
  await chrome.evaluate(PAINTED);
  await see();
  await chrome.resize(size);
}
/** One state of a page about people (0.35) or of a board (0.36), in both schemes; returns what is wrong with it. */
export async function seeState(state: PeopleState, size: (typeof SIZES)[number], prefix: string) {
  const problems: string[] = [];
  const where = `${state.name} at ${size.width}`;
  const before = chrome.errors.length;
  await chrome.answer(state.answers);
  await open(state.hash);
  await chrome.waitFor(says(state.says));
  for (const words of state.first ?? []) await pressIn(words);
  if (state.type) await typeInto(...state.type);
  for (const words of state.press ?? []) await pressIn(words);
  if (state.then) await chrome.waitFor(says(state.then));
  await chrome.evaluate(QUIET);
  await chrome.waitFor(SETTLED);
  for (const scheme of SCHEMES) {
    await chrome.setScheme(scheme);
    await chrome.evaluate(PAINTED);
    const seen = await chrome.evaluate<Measured>(MEASURED);
    if (seen.scrollWidth > seen.clientWidth)
      problems.push(`${where}, ${scheme}: scrolls sideways (${seen.scrollWidth})`);
    if (SHOTS)
      await tall(size, async () =>
        writeFile(
          join(SHOTS, `${prefix}${state.name}-${scheme}-${size.width}.png`),
          await chrome.screenshot(true),
        ),
      );
  }
  // Each control has a name, no word is cut off at its edge, and no page has more than four tabs.
  problems.push(...(await chrome.evaluate<string[]>(NAMELESS)).map((p) => `${where}: ${p}`));
  const errors = chrome.errors
    .slice(before)
    .filter((line) => !state.error || !line.includes(state.error))
    // Leaving a page with something typed on it: Chrome asks only a person, and says so.
    .filter((line) => !line.includes("'beforeunload'"));
  if (errors.length) problems.push(`${where}: ${errors.join(' | ')}`);
  return problems;
}
/** Controls of the page with no name for a screen reader, and words that do not fit their button. */
export const NAMELESS = `[...document.querySelectorAll('main :is(.people, .board-page) :is(button, a[href], input, select, textarea)')]
  // What is folded away has no words of its own to read yet.
  .filter((el) => el.checkVisibility({ contentVisibilityAuto: true }))
  .flatMap((el) => {
    const label = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.innerText?.trim() || el.closest('label')?.innerText.trim() ||
      (el.id && document.querySelector('label[for="' + el.id + '"]')?.innerText) || '';
    const found = [];
    if (!label) found.push('a ' + el.localName + ' with no name');
    if (el.matches('button, a.button, .tabs a') && el.scrollWidth > el.clientWidth + 1) found.push('cut off: ' + label);
    return found;
  })`;
/** One page at one size, in both schemes; returns what is wrong with it. */
export async function visit(entry: PageEntry, size: (typeof SIZES)[number]) {
  const problems: string[] = [];
  const where = `${entry.name} at ${size.width}`;
  const known = TODAY[entry.name] ?? {};
  const [errorsBefore, consoleBefore] = [chrome.errors.length, chrome.console.length];
  await open(pageHash(entry, ids));
  await shown(entry.name);
  // The shell: on a wide window the rail with the places and the projects; on a phone no rail, and
  // the places in a bar along the bottom.
  const shell = await chrome.evaluate<Shell>(SHELL);
  const expected = size.mobile
    ? { places: ['shell-tabs'], rail: false, atBottom: true }
    : { places: ['shell-places'], rail: true, atBottom: false };
  if (JSON.stringify(shell) !== JSON.stringify(expected))
    problems.push(`${where}: the shell shows ${JSON.stringify(shell)}`);
  // No page has more than four tabs (0.29).
  const tabs = await chrome.evaluate<number>(
    `Math.max(0, ...[...document.querySelectorAll('main nav.tabs')].map((nav) => nav.querySelectorAll('a').length))`,
  );
  if (tabs > 4) problems.push(`${where}: ${tabs} tabs`);
  const backgrounds: string[] = [];
  for (const scheme of SCHEMES) {
    await chrome.setScheme(scheme);
    await chrome.evaluate(PAINTED);
    const seen = await chrome.evaluate<Measured>(MEASURED);
    backgrounds.push(seen.background);
    const sideways = seen.scrollWidth > seen.clientWidth;
    const knownSideways = known.sideways?.includes(size.width) ?? false;
    if (sideways && !knownSideways)
      problems.push(
        `${where}, ${scheme}: scrolls sideways (${seen.scrollWidth} wide in ${seen.clientWidth})`,
      );
    if (!sideways && knownSideways)
      problems.push(`${where}, ${scheme}: no longer scrolls sideways; delete its line in TODAY`);
    if (SHOTS) {
      // From the top: a page that scrolled to its own target would show the top bar out of place.
      await chrome.evaluate(`scrollTo(0, 0), ${PAINTED}`);
      await writeFile(
        join(SHOTS, `${entry.name}-${scheme}-${size.width}.png`),
        await chrome.screenshot(true),
      );
    }
  }
  // A page that reads runs says no number with more than 4 significant digits (0.32).
  if (readsRuns(entry)) {
    const long = await chrome.evaluate<string[]>(longNumbers());
    if (long.length) problems.push(`${where}: more than 4 significant digits: ${long.join(', ')}`);
  }
  // Uncaught errors and failed requests, and what the page itself logged as an error.
  const errors = [
    ...new Set([
      ...chrome.errors.slice(errorsBefore),
      ...chrome.console.slice(consoleBefore).filter((line) => /^(error|assert): /.test(line)),
    ]),
  ];
  const unknown = errors.filter((line) => !known.error || !line.includes(known.error));
  if (unknown.length) problems.push(`${where}: console errors: ${unknown.join(' | ')}`);
  if (known.error && unknown.length === errors.length)
    problems.push(`${where}: no longer logs ${known.error}; delete its line in TODAY`);
  // The page follows the system's scheme: its background differs between light and dark.
  if (backgrounds[0] === backgrounds[1])
    problems.push(`${where}: the same background (${backgrounds[0]}) in light and in dark`);
  return problems;
}

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-pages-');
  env = testEnv(dir.path);
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': METRIC,
    'params.json': '{"iterations": 1000}\n',
    '.mypi/research/speed.md': SPEC,
  });
  // The branches the watches measure, each with commits after the one that added their specs.
  git(repo, 'checkout', '-q', '-b', 'release');
  await writeFile(join(repo, '.mypi', 'research', 'latency.md'), LATENCY);
  await writeFile(join(repo, '.mypi', 'research', 'smoke.md'), SMOKE);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Watch the loop and the metric script');
  git(repo, 'branch', 'develop');
  for (const [branch, subjects] of [
    ['release', RELEASE],
    ['develop', DEVELOP],
  ] as const) {
    git(repo, 'checkout', '-q', branch);
    for (const subject of subjects) {
      await writeFile(join(repo, 'CHANGES.md'), `${subject}\n`);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', subject);
    }
  }
  git(repo, 'checkout', '-q', 'main');
  site = await gitRepo(join(dir.path, 'site'), { 'README.md': '# site\n' });
  llm = await fakeOpenAI(reply);
  await mypi(env, repo, 'setup');
  await configureAgent(piDir(env), llm.url);
  // Claude Code worked in the second project: its sessions are listed, by its own transcript.
  await mypi(env, repo, 'settings', 'learn-from-claude-code', 'on');
  const transcripts = join(env.HOME, '.claude', 'projects', site.replaceAll('/', '-'));
  await mkdir(transcripts, { recursive: true });
  await writeFile(
    join(transcripts, `${CLAUDE_ID}.jsonl`),
    (await readFile(join(CLAUDE, 'transcript-approvals.jsonl'), 'utf8')).replaceAll(
      '/work/repo',
      site,
    ),
  );
  ids = await seed();
  link = await uiLink(env, repo);
  chrome = await openChrome({ ...SIZES[0]!, scheme: 'light' });
  // Once: the link's ticket becomes a session cookie in this browser's profile.
  await chrome.goto(link.url);
  await shown('home');
  expect(await chrome.evaluate<string>('location.href')).toBe(`${link.base}/`);
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
}, 120_000);
afterAll(async () => {
  await chrome?.close();
  await pi?.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await llm?.close();
  await dir?.cleanup();
}, 60_000);

/** Tests of the pages, where there is a Chrome and the app is built. */
export const pages = (tests: () => void) =>
  describe.skipIf(!ready)('every page of the local app in a real browser', tests);
export const texts = (selector: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.innerText.trim())`,
  );

export const entry = (name: string) => PAGES.find((e) => e.name === name)!;

/** Type into a field of the page as a person does, so the page hears it. */
export const typeIn = (selector: string, value: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    const kind = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
/** The button with this label, inside `within`. */
export const button = (label: string, within = 'main') =>
  `[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((b) => b.innerText.trim() === ${JSON.stringify(label)})`;
export const press = (label: string, within?: string) =>
  chrome.evaluate(`${button(label, within)}.click()`);
/** Close the Ask panel when it is open. */
export const closePanel = () =>
  chrome.evaluate(`document.querySelector("aside.rail button[title='Close']")?.click()`);
/**
 * Whether a part of the page is in the window, where an address opened at it. To within a pixel:
 * a line that loads above it later (a finished run's "Watch this") moves the page by a fraction
 * of one, which the browser keeps the part in place for, rounded.
 */
export const inView = (selector: string) =>
  `(() => {
    const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
    return !!box && box.top > -1 && box.top < innerHeight;
  })()`;
/** A measured attempt of the Attempts tab: a row with its number in its id. */
export const ATTEMPT = "main .attempts tr[id^='attempt-']";
/** The run's page, and its notes and ideas as the computer has them. */
export const runAt = (part = '') => `#/research/${ids.run}${part}`;
export const runNow = async () =>
  (await post('research/snapshot', { task: ids.run })).body as unknown as ResearchSnapshot;

/** Each row of the Work list: its title, kind, project, agent and state. */
export const work = () =>
  chrome.evaluate<string[][]>(
    `[...document.querySelectorAll('main ul.work-rows a.work-row')].map((a) => ['strong', '.tag', '.work-project', '.work-agent', '.badge'].map((part) => a.querySelector(part)?.innerText.trim() ?? ''))`,
  );
export const byTitle = (rows: string[][]) => [...rows].sort((a, b) => a[0]!.localeCompare(b[0]!));
/** Set one of the list's filters, as choosing from its menu does. */
export const choose = (filter: string, value: string) =>
  chrome.evaluate(`(() => {
    const select = document.querySelector("main .work-filters select[aria-label='${filter}']");
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
/** The address the filters made, once the list shows that many rows. */
export const filtered = async (hash: string, rows: number) => {
  await chrome.waitFor(`location.hash === ${JSON.stringify(hash)} && ${workRows(rows)}`);
  return work();
};
export const CLAUDE_ROW = [
  expect.stringContaining('touch first.txt'),
  'Session',
  'site',
  'Claude Code',
];

/** A commit of the first project by its short hash, as the pages show it. */
export const short = (ref: string) => git(repo, 'rev-parse', '--short=7', ref);
/** Choose in a menu of the page, as a person does. */
export const pick = (selector: string, value: string) =>
  chrome.evaluate(`(() => {
    const select = document.querySelector(${JSON.stringify(selector)});
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
export const watchAt = (id: string) => `#/watch/${id}`;
export const line = () => texts('main .watch-line > span');
export const controls = () => texts('main .watch-controls button');
/**
 * A watch's page from its top, light on a wide window and dark on a phone, each opened afresh:
 * the Ask panel open beside it on the one, closed on the other. Leaves the quiet watch open.
 */
export const shoot = async (id: string, name: string) => {
  if (!SHOTS) return;
  for (const [size, scheme] of [
    [SIZES[0]!, 'light'],
    [SIZES[1]!, 'dark'],
  ] as const) {
    await chrome.resize(size);
    await chrome.setScheme(scheme);
    await open(watchAt(id));
    await settled(id);
    await chrome.evaluate(PAINTED);
    await writeFile(join(SHOTS, `${name}-${scheme}-${size.width}.png`), await chrome.screenshot());
  }
  await chrome.resize(SIZES[0]!);
  await chrome.setScheme('light');
  await open(watchAt(WATCH_QUIET));
  await settled(WATCH_QUIET);
};
/** A watch's page with its chart drawn and nothing left to load. */
export const settled = async (id: string) => {
  await chrome.waitFor(
    `location.hash === ${JSON.stringify(watchAt(id))} && ${has('main .watch-page figure.viz svg')}`,
  );
  await chrome.evaluate(QUIET);
  await chrome.waitFor(SETTLED);
};

export const background = async () => (await chrome.evaluate<Measured>(MEASURED)).background;
/** The page's background in each scheme, with no theme chosen. */
export async function bySystem() {
  const seen = {} as Record<Scheme, string>;
  for (const scheme of SCHEMES) {
    await chrome.setScheme(scheme);
    seen[scheme] = await background();
  }
  expect(seen.light).not.toBe(seen.dark);
  return seen;
}

/** Each page of PAGES at one width. */
export function everyPage(size: (typeof SIZES)[number]) {
  it(`shows every page ${size.width} wide, light and dark: heading, shell, no error, no sideways scroll, its own background in each scheme`, async () => {
    const missing = PAGES.filter((entry) => !shows(entry.name)).map((entry) => entry.name);
    expect(missing, 'pages of PAGES with no line in shows()').toEqual([]);
    const problems: string[] = [];
    await chrome.resize(size);
    for (const entry of PAGES) {
      await chrome.answer(ANSWERS[entry.name] ?? {});
      problems.push(...(await visit(entry, size)));
    }
    await chrome.answer({});
    expect(problems).toEqual([]);
  }, 180_000);
}
/** Each state of the pages about people, at one width. Or of others, whose answers are made anew for each. */
export function everyState(
  size: (typeof SIZES)[number],
  what = 'people, threads and Your MyPi',
  states: () => PeopleState[] = peopleStates,
  prefix = 'people-',
) {
  it(`${what} in every state, ${size.width} wide, light and dark`, async () => {
    const problems: string[] = [];
    try {
      await chrome.resize(size);
      for (const { name } of states())
        problems.push(...(await seeState(states().find((s) => s.name === name)!, size, prefix)));
      expect(problems).toEqual([]);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 400_000);
}
