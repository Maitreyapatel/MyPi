// Every page of the local app (`mypi ui`) in a real browser, against a real background service in
// a scratch HOME: each entry of PAGES at 1280 and at 390 pixels wide, with the system scheme light
// and dark. Each must show its heading inside the shell (the rail on the left, or on a phone the bar
// along the bottom), log no error, not scroll sideways, and follow the scheme.
// A page loads once per width and the scheme changes on the open page, as it does at sunset.
// A theme chosen in Settings must win over the system's scheme, at once and after a reload.
// MYPI_UI_SHOTS=DIR also saves every visit, the whole page, as DIR/<page>-<scheme>-<width>.png.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { flagMissingPaths, openDb } from '@mypi/memory';
import { confirm, describeEvent, Inbox, TaskStore, WatchStore } from '@mypi/research';
import { EVIDENCE_AT_COMPUTER, EVIDENCE_SENT } from '@mypi/shared';
import type {
  GoalReportView,
  GoalView,
  HomeRun,
  ProjectHub,
  ResearchSnapshot,
  ReviewItem,
  TaskView,
  TodayFeed,
  TriedFinding,
  WatchView,
} from '@mypi/shared';
import { href, PAGES, pageHash, type PageEntry, type PageIds } from '../../apps/web/src/routes.js';
import { chromePath, HOLD, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { mypi, piDir, PiRpc, ROOT, testEnv, type Env } from '../helpers/cli.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from '../helpers/fake-openai.js';
import { codeHere, evidenceAnswer, runRecord, sessionRecord } from '../helpers/evidence-cards.js';
import { ALLOW, ASKING, BEN, peopleStates } from '../helpers/people-pages.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { login, uiLink } from '../helpers/web.js';

const ready = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
];
const SCHEMES: Scheme[] = ['light', 'dark'];
/**
 * What these pages get wrong today. A line skips one assertion for one page: `error` lets that
 * one line through in its console, `sideways` lets it scroll sideways at those widths.
 * The test also fails once that page is right again, so delete the line then: none outlives its
 * problem.
 */
const TODAY: Record<string, { error?: string; sideways?: number[] }> = {
  // TODO(0.27): no team in the scratch HOME, so the page says "That shared run is gone." The
  // service answers that request with a 400, which Chrome logs. Seed a team with a shared run.
  'team-run': { error: '/api/team/run' },
};
const SPEC = `# Goal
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
const METRIC = `const n = require('./params.json').iterations;
console.log(JSON.stringify({ score: n, items: { loop: n, startup: 12 }, notes: n + ' iterations' }));
`;
/** An idea added from the run's Attempts tab, and why. */
const IDEA = 'Try 250 iterations';
const IDEA_WHY = 'Half again';
/** What the person tells the run's agents from the Ask panel beside it. */
const DIRECTION = 'Keep params.json one line long';
const NOTES = [
  'Run the tests with pnpm test before every commit',
  'The metric script reads params.json',
  'I like concise answers',
];
/** A note that names a file the repository does not have: the daily job flags it for a look. */
const GONE = 'The old settings lived in conf/settings.yaml';
/** Where the first note applies (0.34). */
const PATHS = 'tests/**,scripts/test.sh';
/** What the finished run's lead asked, still open: Today lists it under Needs you. */
const QUESTION = 'Try 250 iterations next?';
const ASKED = 'What do I know about this project?';
const ANSWERED = 'Two notes: how to run its tests, and what the metric script reads.';
/**
 * A teammate's command in the first project (0.30): a note with its author, so Knowledge's
 * filters have one of each kind and one from someone else.
 */
const ANN_NOTE = 'pnpm bench runs the speed checks';
/** What a run of the teammate's tried in the first project, synced here: a dead end. */
const ANN_TRIED = 'Logging slows the loop';
/** A second project, so Work and the list of projects have two: a note makes it one. */
const SITE_NOTE = 'The site is built with make html';
/** Its run, stopped days ago: of another kind than the first project's, and in another state. */
const SITE_RUN = 'slow builds';
/** Its session: a recorded Claude Code transcript, as tests/sessions/agents.test.ts reads one. */
const CLAUDE = join(ROOT, 'tests', 'fixtures', 'agents', 'claude-code-2.1.327');
const CLAUDE_ID = '11111111-2222-4333-8444-555555555557';
const PI_SESSION = 'What does metric.js measure?';
/**
 * Two specs of the first project that only its branches `release` and `develop` have (0.31). Their
 * watches leave the form's spec and the finished run unwatched, so "Watch this" shows there.
 */
const LATENCY = `# Goal
Keep the loop fast.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: params.json
`;
const SMOKE = `# Goal
The metric script runs.

# Acceptance
command: node metric.js

# Scope
editable: params.json
`;
/** The commits after the one that added them, on each branch, oldest first. */
const RELEASE = ['Cache the parsed params', 'Log each iteration', 'Read params on every loop'];
const DEVELOP = ['Tidy the metric output', 'Name the loop'];
/**
 * The watches (0.31): `latency` on `develop` stays quiet, `latency` on `release` got worse at its
 * head, and `smoke` (a Build) on `release` is paused. None is due before the test ends.
 */
const WATCH_QUIET = 'w-latency-develop';
const WATCH_WORSE = 'w-latency-release';
const WATCH_BUILD = 'w-smoke-release';

// The first-run page (0.32): what the agents and the goal finder answer there, canned. Measuring
// takes minutes, and which agents can run depends on the machine.
const MODEL = { id: 'fake/fake-model', name: 'Fake model' };
const CLAUDE_DEFAULT = { id: 'claude-code/default', name: 'its default model' };
const CODEX_MISSING = {
  agent: 'codex',
  label: 'Codex',
  ready: false,
  why: 'Install Codex.',
  models: [],
  default: 'codex/default',
};
const AGENTS_READY = {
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
const AGENTS_NONE = {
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
const AGENTS_CLAUDE_ONLY = {
  ...AGENTS_NONE,
  models: [CLAUDE_DEFAULT],
  agents: AGENTS_NONE.agents.map((a) =>
    a.agent === 'claude-code' ? { ...AGENTS_READY.agents[1]! } : a,
  ),
};
/** What `agents/status` says on such a computer: Claude Code can run, Codex is not installed. */
const STATUS_CLAUDE_ONLY = {
  agents: [
    { agent: 'claude-code', label: 'Claude Code', canRun: true, signedIn: true },
    { agent: 'codex', label: 'Codex', canRun: false, signedIn: null },
  ],
};
/** A goal as the finder writes it: its spec, its helper script, and what it measured. */
function found(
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
const GOALS = (at: string): GoalReportView => ({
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
const NO_GOALS = (at: string): GoalReportView => ({
  repo: at,
  goals: [],
  dropped: [],
  problems: [],
  line: 'Found no goal MyPi can measure here. Describe your goal, or try the sample.',
  ms: 2_000,
});
const PROBLEM = (at: string): GoalReportView => ({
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
const REVIEW: ReviewItem[] = [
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
const STOPPING_NOTE =
  'Agents may edit metric.js, which the metric command runs. Mark it read-only so the measurement cannot be changed.';
const NOTHING_KEPT = `# speed

**Result:** no change beat the starting point.

## What worked

- Nothing beat the baseline.

## What did not work

- #1 discarded: Set iterations to 900 (900)
`;
/** An idea and a reason as long as cookie's second run had (0.32), the reason with a long path. */
const LONG_IDEA =
  'Look for needless waits, sleeps, retries and timers in src/** that the slowest tests sit through';
const LONG_REASON =
  'withdrawn: Nothing in the editable scope can move the metric: src/index.ts has no setTimeout, sleep or retry, and the slowest file, src/stringify-cookie-bmp-encoding-cases.spec.ts, registers 63,488 cases through it.each(bmpEncodingCases), which is read-only.';
/** What the agents said when they withdrew their attempts in escape-html's first run (0.32). */
const WITHDRAWN_REASON = 'The metric cannot respond to faster code';
/** Codex's own error when its config names a model the account cannot use (0.32). */
const CODEX_MODEL_ERROR =
  '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}';
const CODEX_FAILED =
  "Codex could not run: The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account. Codex's model is not available to your account: change `model` in ~/.codex/config.toml, or pick another model when you start, then run it again.";
let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
/** The second project's folder, and its id once the seed knows it. */
let site: string;
let siteProject: string;
let llm: FakeOpenAI;
let pi: PiRpc | undefined;
let chrome: Chrome;
let link: Awaited<ReturnType<typeof uiLink>>;
/** Ask the computer directly, beside the browser: what a page did is checked against it. */
let post: Awaited<ReturnType<typeof login>>['post'];
let ids: PageIds;
/** Whether Today's question was answered yet (a test below does it). */
let answered = false;

/** The scripted model: two experiments for the run, a chat answer, and a line for the session. */
function reply(request: FakeRequest) {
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
async function until<T>(what: string, ask: () => Promise<T>, done: (value: T) => boolean) {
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
async function seed(): Promise<PageIds> {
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
    new Inbox(db).ask({
      task: task!.id,
      askedBy: 'lead',
      text: QUESTION,
      options: ['Yes', 'Not now'],
      defaultAnswer: 'Not now',
    });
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
  };
}
/**
 * The three watches of the first project, as their ticks would have left them, with what they
 * measured over three days. Set straight in the memory: nothing measures while the test runs.
 */
function seedWatches(db: ReturnType<typeof openDb>, project: string) {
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

const has = (selector: string) => `!!document.querySelector(${JSON.stringify(selector)})`;
const h1 = (text: string) =>
  `[...document.querySelectorAll('main h1')].some((h) => h.innerText.includes(${JSON.stringify(text)}))`;
const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
const both = (...all: string[]) => all.map((one) => `(${one})`).join(' && ');
/**
 * The numbers in the page's text with more than 4 significant digits (0.32): "1.1968" or
 * "±0.00526308", the newcomer's. Code, branch names and the toy repository's commits are names,
 * not numbers: a commit's short name can be all digits. From 1,000 up a whole number keeps its
 * digits, its thousands marked, as readableNumber says it: "62,907".
 */
const longNumbers = () => `(() => {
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
const readsRuns = (entry: PageEntry) =>
  ['run', 'home', 'work', 'team-run'].includes(entry.page) ||
  (entry.page === 'project-page' &&
    /^#\/p\/[^/?]+(?:\/work)?(?:$|\/knowledge\?show=tried)/.test(entry.hash));
/** The Work list has this many rows, and the kind filter is set to this. */
const workRows = (n: number) =>
  `document.querySelectorAll('main ul.work-rows a.work-row').length === ${n}`;
const kindIs = (kind: string) =>
  `document.querySelector("main .work-filters select[aria-label='Kind']")?.value === ${JSON.stringify(kind)}`;
/**
 * What tells that a page has rendered: its heading, or the part only that page has. An expression
 * for the browser, by the entry's name in PAGES. Every entry needs one.
 */
function shows(name: string): string | undefined {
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
      `[...document.querySelectorAll('main ul.needs > li')].map((li) => li.innerText).join('|').includes(${JSON.stringify(answered ? '1 note needs a look' : QUESTION)})`,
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
      answered ? 'true' : says(QUESTION),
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
const QUIET = `new Promise((resolve) => {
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
const SETTLED = `document.fonts.status === 'loaded' &&
  ![...document.querySelectorAll('main p.muted')].some((p) => p.innerText.trim() === 'Loading…')`;
/** The next frame or two, so a changed scheme is on screen. */
const PAINTED = `new Promise((resolve) => {
  setTimeout(resolve, 100, true);
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
})`;
// `clientWidth`, not `innerWidth`: on a phone Chrome zooms a page that is too wide out to fit, and
// `innerWidth` grows with it, so `scrollWidth <= innerWidth` holds there even when it scrolls.
const MEASURED = `({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
  background: getComputedStyle(document.body).backgroundColor,
})`;
interface Measured {
  scrollWidth: number;
  clientWidth: number;
  background: string;
}
// The shell's places: which of its two lists of them shows (the rail's, or the phone's bar), and
// whether the bar sits along the bottom of the window.
const SHELL = `(() => {
  const shows = (el) => !!el && el.getClientRects().length > 0;
  const places = [...document.querySelectorAll('nav[aria-label="Places"]')].filter(shows);
  const tabs = document.querySelector('nav.shell-tabs');
  return {
    places: places.map((nav) => nav.className),
    rail: shows(document.querySelector('.shell-side .shell-dir')),
    atBottom: shows(tabs) && Math.round(tabs.getBoundingClientRect().bottom) === innerHeight,
  };
})()`;
interface Shell {
  places: string[];
  rail: boolean;
  atBottom: boolean;
}
/** Open an address afresh: a full load, with nothing kept from the page before. */
async function open(hash: string) {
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
async function shown(name: string) {
  await chrome.waitFor(shows(name)!);
  await chrome.evaluate(QUIET);
  await chrome.waitFor(SETTLED);
}
/** What the service cannot answer here, in no team, for a page of the list (0.35). */
const ANSWERS: Record<string, Record<string, unknown>> = Object.fromEntries(
  Object.entries({ person: 'person', thread: 'thread-answered' }).map(([page, state]) => [
    page,
    peopleStates().find((s) => s.name === state)!.answers,
  ]),
);
/** Set a field's text as typing would, and press a button or a tick by its words. */
const typeInto = (field: string, text: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(field)});
    const kind = field.localName === 'select' ? HTMLSelectElement : HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(kind.prototype, 'value').set.call(field, ${JSON.stringify(text)});
    field.dispatchEvent(new Event(field.localName === 'select' ? 'change' : 'input', { bubbles: true }));
  })()`);
const pressIn = (words: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll('main :is(button, label, summary)')].filter((b) => b.innerText.trim().startsWith(${JSON.stringify(words)})).at(-1).click()`,
  );
/** A page as tall as what it holds, so what sticks to the window's edge stands where it ends. */
async function tall(size: (typeof SIZES)[number], see: () => Promise<void>) {
  const height = await chrome.evaluate<number>('document.documentElement.scrollHeight');
  await chrome.resize({ ...size, height: Math.max(height, size.height) });
  await chrome.evaluate(PAINTED);
  await see();
  await chrome.resize(size);
}
/** One state of a page about people (0.35), in both schemes; returns what is wrong with it. */
async function seePeople(name: string, size: (typeof SIZES)[number]) {
  const state = peopleStates().find((s) => s.name === name)!;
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
          join(SHOTS, `people-${state.name}-${scheme}-${size.width}.png`),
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
const NAMELESS = `[...document.querySelectorAll('main .people :is(button, a[href], input, select, textarea)')]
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
async function visit(entry: PageEntry, size: (typeof SIZES)[number]) {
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

describe.skipIf(!ready)('every page of the local app in a real browser', () => {
  const texts = (selector: string) =>
    chrome.evaluate<string[]>(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.innerText.trim())`,
    );
  it('shows the Ask MyPi chat in its panel on a wide window', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/');
    await shown('home');
    const panel = await chrome.waitFor<string>(
      `document.querySelector('aside.rail')?.innerText.includes(${JSON.stringify(ANSWERED)}) && document.querySelector('aside.rail').innerText`,
    );
    expect(panel).toContain(ASKED);
  }, 60_000);

  it('shows every page at 1280 and 390 wide, light and dark: heading, shell, no error, no sideways scroll, its own background in each scheme', async () => {
    const missing = PAGES.filter((entry) => !shows(entry.name)).map((entry) => entry.name);
    expect(missing, 'pages of PAGES with no line in shows()').toEqual([]);
    const problems: string[] = [];
    for (const size of SIZES) {
      await chrome.resize(size);
      for (const entry of PAGES) {
        await chrome.answer(ANSWERS[entry.name] ?? {});
        problems.push(...(await visit(entry, size)));
      }
      await chrome.answer({});
    }
    expect(problems).toEqual([]);
  }, 180_000);

  it('people, threads and Your MyPi in every state, at both widths, light and dark (0.35)', async () => {
    const problems: string[] = [];
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { name } of peopleStates()) problems.push(...(await seePeople(name, size)));
      }
      expect(problems).toEqual([]);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 400_000);

  it('Ask MyPi shows the whole question for a teammate before the click; the click sends it and opens its page (0.35)', async () => {
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        await chrome.answer(ASKING.answers());
        await open('#/people');
        // On a phone the panel opens over the page.
        await chrome.waitFor(says('Nothing is open. Choose a person to ask.'));
        if (size.mobile) await chrome.evaluate(`document.querySelector('.shell-ask').click()`);
        const card = `document.querySelector('.rail .proposal')`;
        await chrome.waitFor(`!!${card}`);
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          if (SHOTS)
            await writeFile(
              join(SHOTS, `people-ask-mypi-${scheme}-${size.width}.png`),
              await chrome.screenshot(false),
            );
        }
        // All of it is in sight, with who will read it.
        expect(await chrome.evaluate<boolean>(`${card}.querySelector('details').open`)).toBe(true);
        expect(await chrome.evaluate<string>(`${card}.querySelector('pre').innerText`)).toBe(
          ASKING.question,
        );
        expect(await chrome.evaluate<string>(`${card}.innerText`)).toContain(
          'They will read this, with your name',
        );
        chrome.asked.length = 0;
        await chrome.evaluate(
          `[...${card}.querySelectorAll('button')].find((b) => b.innerText === 'Ask').click()`,
        );
        await chrome.waitFor(`location.hash === '#/threads/th_example0000000001'`);
        expect(chrome.asked.find((a) => a.route === 'chat/decide')?.body).toEqual({
          chat: 'c_1',
          action: 1,
          apply: true,
        });
      }
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 60_000);

  it('who gets more: all that a rule opens is there to read before the yes, and only the yes opens it (0.35)', async () => {
    const asked = () =>
      chrome.asked.filter((a) => a.route === 'team/agent/allow').map((a) => a.body as object);
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        await chrome.setScheme('light');
        await chrome.answer(ALLOW.answers);
        await open(ALLOW.hash);
        await chrome.waitFor(says('Nobody gets more.'));
        chrome.asked.length = 0;
        await pressIn('Let someone get more');
        await chrome.waitFor(has('main .add-more select'));
        await typeInto('main .add-more label:nth-of-type(1) select', ALLOW.person);
        await typeInto('main .add-more label:nth-of-type(2) select', ALLOW.project);
        await pressIn('Show what this opens');
        await chrome.waitFor(has('main .opens'));
        const wanted = { person: ALLOW.person, project: ALLOW.project, notes: true, about: false };
        // Only a look so far.
        expect(asked()).toEqual([{ team: 't_acme', ...wanted, preview: true }]);
        const list = await chrome.evaluate<{
          text: string;
          scrolls: boolean;
          items: number;
        }>(`(() => {
          const box = document.querySelector('main .opens-list');
          return { text: box.innerText, scrolls: box.scrollHeight > box.clientHeight, items: box.querySelectorAll('li').length };
        })()`);
        const { notes, summaries } = ALLOW.answers['team/agent/allow'].opens;
        // Each of them whole, in a box that scrolls, and the page says that there is more below.
        for (const note of notes) expect(list.text).toContain(note.text);
        for (const s of summaries)
          for (const text of [s.goal!, s.summary, ...s.decisions])
            expect(list.text).toContain(text);
        expect([list.scrolls, list.items]).toEqual([true, notes.length + summaries.length]);
        expect(await texts('main .opens-count')).toEqual([
          '7 private notes and 2 session summaries',
        ]);
        expect((await texts('main .opens-below'))[0]).toMatch(/^[3-8] more below/);
        // The keyboard is at the question, not at the yes.
        expect(await chrome.evaluate<string>('document.activeElement.id')).toBe('opens-head');
        for (const line of [
          'Also opened: the 14 notes you shared in api, which its people have already.',
          'Later: what you add there is opened too, without asking you again.',
          'Not opened: 2 private notes that look personal.',
          'Not opened: notes about you.',
        ])
          expect(await chrome.evaluate<boolean>(says(line)), line).toBe(true);
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          const seen = await chrome.evaluate<Measured>(MEASURED);
          expect(seen.scrollWidth, `the list at ${size.width}`).toBeLessThanOrEqual(
            seen.clientWidth,
          );
          if (SHOTS)
            await tall(size, async () =>
              writeFile(
                join(SHOTS, `people-your-mypi-opens-${scheme}-${size.width}.png`),
                await chrome.screenshot(true),
              ),
            );
        }
        await chrome.evaluate(
          `(() => { const box = document.querySelector('main .opens-list'); box.scrollTop = box.scrollHeight; })()`,
        );
        await chrome.waitFor(`!${has('main .opens-below')}`);
        // Back changes nothing; the yes opens exactly what was shown.
        await pressIn('Back');
        await chrome.waitFor(has('main .add-more'));
        expect(asked()).toHaveLength(1);
        await pressIn('Show what this opens');
        await chrome.waitFor(has('main .opens'));
        await pressIn('Open all this to Ann');
        await chrome.waitFor(`!${has('main .opens')}`);
        expect(asked().slice(2)).toEqual([{ team: 't_acme', ...wanted }]);
      }
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 120_000);

  // Answered here, so the run reads done again in the checks after this one.
  it('Today: a question is answered from its card, asked first; it leaves at once and the count drops', async () => {
    await chrome.resize(SIZES[1]!);
    await open('#/');
    await shown('home');
    const count = () => texts("nav.shell-tabs a[aria-current='page'] .count");
    // The question, the note to review, and the watch that got worse.
    expect(await count()).toEqual(['3']);
    const card = `[...document.querySelectorAll('main ul.needs > li')].find((li) => li.innerText.includes(${JSON.stringify(QUESTION)}))`;
    // Its kind, project and age; what it asks and the run's name; its answers, and Open.
    const lines = (await chrome.evaluate<string>(`${card}.innerText`)).split('\n').filter(Boolean);
    expect(lines[2]).toMatch(/ago|just now/);
    expect(lines.filter((_, i) => i !== 2)).toEqual([
      'Question',
      'toy',
      QUESTION,
      'Asked in speed by the lead',
      'Yes',
      'Not now',
      'Open',
    ]);
    const click = (label: string) =>
      chrome.evaluate(
        `[...${card}.querySelectorAll('button')].find((b) => b.innerText === ${JSON.stringify(label)}).click()`,
      );
    await click('Yes');
    // Asked first: nothing is answered until the person says so.
    await chrome.waitFor(`${card}.innerText.includes('Answer “Yes”? The agents act on it.')`);
    if (SHOTS) await writeFile(join(SHOTS, 'today-ask-390.png'), await chrome.screenshot(false));
    await click('Yes');
    await chrome.waitFor(`!${card}`);
    answered = true;
    await chrome.waitFor(`document.querySelector('.toast')?.innerText.includes('Answered.')`);
    expect(await count()).toEqual(['2']);
  }, 60_000);

  const entry = (name: string) => PAGES.find((e) => e.name === name)!;
  it('on a phone, More opens Work, the projects and the foot of the rail, and a link there closes it', async () => {
    await chrome.resize(SIZES[1]!);
    await open('#/');
    await shown('home');
    // Today with what still waits there: the note to review, and the watch that got worse.
    expect(await texts('nav.shell-tabs > *')).toEqual(['Today\n2', 'Work', 'Knowledge', 'More']);
    expect(await texts("nav.shell-tabs [aria-current='page']")).toEqual(['Today\n2']);
    await chrome.evaluate(`document.querySelector('nav.shell-tabs button').click()`);
    await chrome.waitFor(`!!document.querySelector('dialog.shell-sheet')?.open`);
    const sheet = 'dialog.shell-sheet a';
    // Work's two lists, the projects (most recent first), then the foot of the rail.
    const links = await texts(sheet);
    expect(links.slice(0, 2)).toEqual(['Research runs', 'Sessions']);
    // The first project needs you: its watch got worse (0.31).
    expect(links.slice(2, -3).sort()).toEqual(['site', 'toy\n, needs you']);
    expect(links.slice(-3)).toEqual(['Team', 'Settings', 'Help']);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll(${JSON.stringify(sheet)})].slice(0, 2).map((a) => a.getAttribute('href'))`,
      ),
    ).toEqual(['#/work?kind=runs', '#/work?kind=sessions']);
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `more-${scheme}-390.png`), await chrome.screenshot(false));
      }
    await chrome.evaluate(
      `[...document.querySelectorAll(${JSON.stringify(sheet)})].find((a) => a.innerText === 'Settings').click()`,
    );
    await shown('settings');
    expect(await chrome.evaluate<boolean>(has('dialog.shell-sheet'))).toBe(false);
    // Settings is at the foot of the rail, so More is the open tab now.
    expect(await texts('nav.shell-tabs button.on')).toEqual(['More']);
  }, 60_000);

  /** Type into a field of the page as a person does, so the page hears it. */
  const type = (selector: string, value: string) =>
    chrome.evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      const kind = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(kind.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  /** The button with this label, inside `within`. */
  const button = (label: string, within = 'main') =>
    `[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((b) => b.innerText.trim() === ${JSON.stringify(label)})`;
  const press = (label: string, within?: string) =>
    chrome.evaluate(`${button(label, within)}.click()`);
  /** Close the Ask panel when it is open. */
  const closePanel = () =>
    chrome.evaluate(`document.querySelector("aside.rail button[title='Close']")?.click()`);
  /**
   * Whether a part of the page is in the window, where an address opened at it. To within a pixel:
   * a line that loads above it later (a finished run's "Watch this") moves the page by a fraction
   * of one, which the browser keeps the part in place for, rounded.
   */
  const inView = (selector: string) =>
    `(() => {
      const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      return !!box && box.top > -1 && box.top < innerHeight;
    })()`;
  /** A measured attempt of the Attempts tab: a row with its number in its id. */
  const ATTEMPT = "main .attempts tr[id^='attempt-']";
  /** The run's page, and its notes and ideas as the computer has them. */
  const runAt = (part = '') => `#/research/${ids.run}${part}`;
  const runNow = async () =>
    (await post('research/snapshot', { task: ids.run })).body as unknown as ResearchSnapshot;

  it("a run's page has four tabs, and the address of one of its old seven opens where that is now", async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt());
    await shown('run');
    expect(await texts('main nav.tabs a')).toEqual(['Overview', 'Attempts', 'Agents', 'Report']);
    // The run in four figures, above the tabs: its start, the best it kept, its attempts.
    expect(await texts('main dl.stat-tiles dt')).toEqual([
      'Started at',
      'Best kept',
      'Attempts',
      'Budget',
    ]);
    expect((await texts('main dl.stat-tiles dd:not(.detail)')).slice(0, 3)).toEqual([
      '1,000',
      '500',
      '2',
    ]);
    expect((await texts('main dl.stat-tiles dd.detail')).slice(1, 3)).toEqual([
      '-50.0% · measured 1 time',
      'of 2 · 1 kept',
    ]);
    // Overview: what next, as the run has finished (0.32); under the chart, how sure the result
    // is, its evidence (0.33, read after the page is drawn), the latest attempts, and the
    // playbook, which was a tab of its own. (What the run learned is listed when it wrote findings
    // down.) A heading's first line: Evidence's word is beside it.
    await chrome.waitFor(has('main .overview #run-evidence h3'));
    expect((await texts('main .overview h3')).map((h) => h.split('\n')[0])).toEqual([
      'What next',
      'How sure',
      'Evidence',
      'Latest attempts',
      'Playbook',
      'Timeline',
    ]);
    expect(
      await chrome.evaluate<boolean>(`!!${button('Check again', 'main .overview .rigor')}`),
    ).toBe(true);
    // The latest attempts, newest first; each leads to its row in Attempts.
    expect(await texts('main .overview table.latest tbody td:last-child')).toEqual([
      'worse',
      'kept',
    ]);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main .overview table.latest tbody a')].map((a) => a.getAttribute('href'))`,
      ),
    ).toEqual([runAt('/attempts/2'), runAt('/attempts/1')]);
    // Each old address opens its content's new place, and the address bar says where that is.
    for (const [old, now, name] of [
      ['/board', '/attempts/next', 'run-next'],
      ['/plan', '/attempts/next', 'run-next'],
      ['/experiments', '/attempts', 'run-attempts'],
      [`/experiments/${ids.experiment}`, `/attempts/${ids.experiment}`, 'run-attempt'],
      ['/items', '/attempts/items', 'run-items'],
      ['/playbook', '/overview/playbook', 'run-playbook'],
    ] as const) {
      await open(runAt(old));
      await shown(name);
      expect(await chrome.evaluate<string>('location.hash'), old).toBe(runAt(now));
    }
    // The playbook is at the foot of Overview: its address opens there, with the way to add to it.
    await chrome.waitFor(inView('main #run-playbook'));
    expect(
      await chrome.evaluate<boolean>(has("main #run-playbook input[aria-label='Playbook entry']")),
    ).toBe(true);
    // A link on a page to an old address (one in a chat from before) does the same.
    await chrome.evaluate(`void (location.hash = ${JSON.stringify(runAt('/board'))})`);
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(runAt('/attempts/next'))} && ${shows('run-next')}`,
    );
    // A tab the page never had opens Overview.
    await open(runAt('/nope'));
    await shown('run');
  }, 90_000);

  it('Ask MyPi opens beside a run on a wide window, to ask its lead or tell its agents; on a phone it stays closed', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt());
    await shown('run');
    const voices = "aside.rail [role='radiogroup'][aria-label='Talk to this run'] [role='radio']";
    await chrome.waitFor(has(voices));
    expect(await texts(voices)).toEqual(['Ask the lead', 'Tell the agents']);
    expect(await texts(`${voices}[aria-checked='true']`)).toEqual(['Ask the lead']);
    // The conversation is the run's own. The page's button to open the panel is not needed now.
    const conversation = `document.querySelector("aside.rail select[aria-label='Conversation']").selectedOptions[0].innerText`;
    expect(await chrome.evaluate<string>(conversation)).toBe('This run');
    expect(await chrome.evaluate<boolean>(`!!${button('Talk to this run')}`)).toBe(false);
    // Asking the lead is a chat: it is made with the first message, not by looking at the run.
    expect(await chrome.evaluate<boolean>(has('aside.rail form.composer textarea'))).toBe(true);
    const leadChats = async () =>
      ((await post('chat/list')).body.chats as { scope: string }[]).filter((c) => c.scope === 'run')
        .length;
    expect(await leadChats()).toBe(0);
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `run-ask-${scheme}-1280.png`), await chrome.screenshot(false));
      }
    // Tell the agents: a direction every agent of the run reads, with whether running agents hear
    // it now. The run page had its own box for this until 0.29.
    await press('Tell the agents', 'aside.rail');
    const direction = "aside.rail textarea[aria-label='Direction for the agents']";
    await chrome.waitFor(has(direction));
    expect(await texts(`${voices}[aria-checked='true']`)).toEqual(['Tell the agents']);
    expect(
      await chrome.evaluate<[string, boolean]>(
        `(() => { const label = document.querySelector('aside.rail .tell-now label'); return [label.innerText.trim(), label.querySelector('input').checked]; })()`,
      ),
    ).toEqual(['Also tell running agents now', true]);
    expect(await chrome.evaluate<boolean>(`${button('Send', 'aside.rail')}.disabled`)).toBe(true);
    await type(direction, DIRECTION);
    await press('Send', 'aside.rail');
    await chrome.waitFor(
      `[...document.querySelectorAll('aside.rail .chat-log .bubble.user')].some((p) => p.innerText === ${JSON.stringify(DIRECTION)})`,
    );
    // It is a note to the whole run, from its owner; no chat was made, so no model was asked.
    expect((await runNow()).notes.filter((n) => n.text === DIRECTION)).toMatchObject([
      { author: 'owner', target: 'task' },
    ]);
    expect(await leadChats()).toBe(0);
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(direction)}).value`),
    ).toBe('');
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `run-tell-${scheme}-1280.png`), await chrome.screenshot(false));
      }
    // Another conversation can be chosen there, and the run is one step back.
    await chrome.evaluate(
      `document.querySelector("aside.rail button[title='New conversation']").click()`,
    );
    await chrome.waitFor(`!${has(voices)} && !!${button('Talk to this run', 'aside.rail')}`);
    await press('Talk to this run', 'aside.rail');
    await chrome.waitFor(has(voices));
    expect(await chrome.evaluate<string>(conversation)).toBe('This run');
    // Closed, the page's header opens it again.
    await chrome.evaluate(`document.querySelector("aside.rail button[title='Close']").click()`);
    await chrome.waitFor(`!${has('aside.rail')} && !!${button('Talk to this run')}`);
    await press('Talk to this run');
    await chrome.waitFor(has(voices));
    expect(await texts(`${voices}[aria-checked='true']`)).toEqual(['Ask the lead']);
    // On a phone the panel stays closed, and the page offers it.
    await chrome.resize(SIZES[1]!);
    await open(runAt());
    await shown('run');
    expect(await chrome.evaluate<boolean>(has('aside.rail'))).toBe(false);
    expect(await chrome.evaluate<boolean>(`!!${button('Talk to this run')}`)).toBe(true);
    await press('Talk to this run');
    await chrome.waitFor(has(voices));
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `run-ask-${scheme}-390.png`), await chrome.screenshot(false));
      }
  }, 90_000);

  it('a new conversation leaves Ask MyPi closed when you closed it first, and is there when you open it', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt());
    await shown('run');
    await chrome.waitFor(has('aside.rail'));
    // The server's answer arrives in the very moment the panel is closed: what a slow one does by chance.
    await chrome.evaluate(`(() => {
      const real = window.fetch;
      const closed = new Promise((go) => addEventListener('click', (e) =>
        e.target.closest?.("aside.rail button[title='Close']") && go()));
      window.fetch = async (...sent) => {
        const answer = await real(...sent);
        if (!String(sent[0]?.url ?? sent[0]).includes('chat/new')) return answer;
        window.newChat = (await answer.clone().json()).chat.id;
        await closed;
        return answer;
      };
    })()`);
    const click = (title: string) =>
      chrome.evaluate(`document.querySelector("aside.rail button[title='${title}']").click()`);
    await click('New conversation');
    await chrome.waitFor('!!window.newChat');
    await click('Close');
    // It is the chosen one by now. The panel is as it was left.
    await chrome.waitFor(
      `Object.entries(localStorage).some(([key, kept]) => key.includes('rail') && JSON.parse(kept).chat === window.newChat)`,
    );
    expect(await chrome.evaluate<boolean>(has('aside.rail'))).toBe(false);
    await press('Talk to this run');
    await chrome.waitFor(has('aside.rail'));
  }, 60_000);

  it('says a run state and an attempt result in the words people read', async () => {
    await chrome.resize(SIZES[0]!);
    await open(pageHash(entry('run-attempts'), ids));
    await shown('run-attempts');
    // Newest first. The second attempt raised a score that should fall; the first was kept.
    // Stored, they are still `discarded` and `kept`: the rows' classes say so.
    const results = `${ATTEMPT} td:nth-child(3)`;
    expect(await texts(results)).toEqual(['worse', 'kept']);
    expect(await texts(`${ATTEMPT}.discarded td:nth-child(3)`)).toEqual(['worse']);
    expect(await texts('main .ws-head h1 .badge')).toEqual(['done']);
    // The filters are the four results; a state shows only while an attempt is in it. This run
    // has no plan (no idea, no lead), so nothing is "up next".
    const filters = 'main .filters button';
    expect(await texts(filters)).toEqual(['all', 'kept', 'no real gain', 'worse', 'broke']);
    const choose = (label: string) => press(label, 'main .filters');
    await choose('worse');
    await chrome.waitFor(`document.querySelectorAll(${JSON.stringify(ATTEMPT)}).length === 1`);
    expect(await texts(results)).toEqual(['worse']);
    await choose('broke');
    await chrome.waitFor(says('No attempts here yet.'));
    // The agent that made each attempt ended with its attempt's result. So did the reviewer that
    // read the kept change: its cost counts since 0.31, on a row of its own.
    await open(pageHash(entry('run-agents'), ids));
    await shown('run-agents');
    expect((await texts('main ul.finished .badge')).sort()).toEqual(['kept', 'kept', 'worse']);
    expect((await texts('main ul.finished > li > a')).filter((a) => a === 'Reviewer')).toEqual([
      'Reviewer',
    ]);
    // The run says its state the same way on Today's card and in the Work list.
    await open(pageHash(entry('home'), ids));
    await shown('home');
    expect(await texts('main a.run-card .row.spread > .badge')).toEqual(['done']);
    await open(pageHash(entry('work-runs'), ids));
    await shown('work-runs');
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main a.work-row')].filter((a) => a.querySelector('strong').innerText === 'speed').map((a) => a.querySelector('.badge').innerText)`,
      ),
    ).toEqual(['done']);
  }, 60_000);

  /** Each row of the Work list: its title, kind, project, agent and state. */
  const work = () =>
    chrome.evaluate<string[][]>(
      `[...document.querySelectorAll('main ul.work-rows a.work-row')].map((a) => ['strong', '.tag', '.work-project', '.work-agent', '.badge'].map((part) => a.querySelector(part)?.innerText.trim() ?? ''))`,
    );
  const byTitle = (rows: string[][]) => [...rows].sort((a, b) => a[0]!.localeCompare(b[0]!));
  /** Set one of the list's filters, as choosing from its menu does. */
  const choose = (filter: string, value: string) =>
    chrome.evaluate(`(() => {
      const select = document.querySelector("main .work-filters select[aria-label='${filter}']");
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  /** The address the filters made, once the list shows that many rows. */
  const filtered = async (hash: string, rows: number) => {
    await chrome.waitFor(`location.hash === ${JSON.stringify(hash)} && ${workRows(rows)}`);
    return work();
  };
  const CLAUDE_ROW = [expect.stringContaining('touch first.txt'), 'Session', 'site', 'Claude Code'];
  it('Work lists the runs and sessions of both projects; each filter narrows it and is in the address', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/work');
    await shown('work');
    // Kind, project, agent and state of each. The run that asked was answered above. The watches
    // (0.31) have their own words; the one that got worse was measured last.
    const all = await work();
    expect(byTitle(all)).toEqual([
      ['latency', 'Watch', 'toy', '', 'got worse'],
      ['latency', 'Watch', 'toy', '', 'watching'],
      [...CLAUDE_ROW, 'stopped'],
      [SITE_RUN, 'Investigate', 'site', 'Pi', 'stopped'],
      ['smoke', 'Watch', 'toy', '', 'paused'],
      ['speed', 'Improve', 'toy', 'Pi', 'done'],
      [PI_SESSION, 'Session', 'toy', 'Pi', 'done'],
    ]);
    // Newest activity first: the run stopped days ago comes after the one that just finished.
    const titles = all.map((row) => row[0]);
    expect(titles.indexOf('speed')).toBeLessThan(titles.indexOf(SITE_RUN));
    // The setup chat of the first project is above the list; nobody is in a team here.
    expect(await texts('main .work-setup li strong')).toEqual(['New run']);
    expect(await chrome.evaluate<boolean>(has("main .work-filters [role='radiogroup']"))).toBe(
      false,
    );
    // Work is the open place in the rail; with a kind, Research runs or Sessions under it is.
    const open_ = () => texts(".shell-places a[aria-current='page']");
    expect((await open_()).map((text) => text.split('\n')[0])).toEqual(['Work']);

    await choose('Kind', 'runs');
    expect(byTitle(await filtered('#/work?kind=runs', 2)).map((row) => row[0])).toEqual([
      SITE_RUN,
      'speed',
    ]);
    expect(await open_()).toEqual(['Research runs']);
    await choose('Kind', 'explore');
    expect((await filtered('#/work?kind=explore', 1)).map((row) => row[1])).toEqual([
      'Investigate',
    ]);
    await choose('Kind', 'sessions');
    expect((await filtered('#/work?kind=sessions', 2)).map((row) => row[1])).toEqual([
      'Session',
      'Session',
    ]);
    expect(await open_()).toEqual(['Sessions']);
    await choose('Agent', 'claude-code');
    expect(await filtered('#/work?kind=sessions&agent=claude-code', 1)).toEqual([
      [...CLAUDE_ROW, 'stopped'],
    ]);
    // Nothing matches: the page says so, and offers the way back.
    await choose('State', 'running');
    await chrome.waitFor(
      `location.hash === '#/work?kind=sessions&agent=claude-code&state=running' && ${says('Nothing matches these filters.')}`,
    );
    await chrome.evaluate(
      `[...document.querySelectorAll('main .work button.link')].find((b) => b.innerText === 'Clear filters').click()`,
    );
    expect(await filtered('#/work', 7)).toHaveLength(7);
    // The watches are a kind of their own; a state filter, of runs and sessions, leaves them out.
    await choose('Kind', 'watches');
    expect((await filtered('#/work?kind=watches', 3)).map((row) => row[4]).sort()).toEqual([
      'got worse',
      'paused',
      'watching',
    ]);
    expect((await open_()).map((text) => text.split('\n')[0])).toEqual(['Work']);
    if (SHOTS) {
      await chrome.setScheme('light');
      await chrome.evaluate(PAINTED);
      await writeFile(join(SHOTS, 'work-watches-light-1280.png'), await chrome.screenshot());
    }
    await choose('Kind', '');
    expect(await filtered('#/work', 7)).toHaveLength(7);

    await choose('State', 'stopped');
    expect(byTitle(await filtered('#/work?state=stopped', 2)).map((row) => row[0])).toEqual([
      CLAUDE_ROW[0],
      SITE_RUN,
    ]);
    await choose('State', 'done');
    expect(byTitle(await filtered('#/work?state=done', 2)).map((row) => row[0])).toEqual([
      'speed',
      PI_SESSION,
    ]);
    await choose('Project', siteProject);
    const inSite = `#/work?state=done&project=${encodeURIComponent(siteProject)}`;
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(inSite)} && ${says('Nothing matches these filters.')}`,
    );
    await choose('State', '');
    expect(
      (await filtered(`#/work?project=${encodeURIComponent(siteProject)}`, 2)).map((row) => row[2]),
    ).toEqual(['site', 'site']);

    // The filters are the address: opened afresh, the list is the same.
    await open('#/work?kind=explore&state=stopped');
    await chrome.waitFor(both(h1('Work'), kindIs('explore'), workRows(1)));
    expect((await work())[0]!.slice(0, 2)).toEqual([SITE_RUN, 'Investigate']);
    if (SHOTS) {
      await writeFile(join(SHOTS, 'work-filtered-1280.png'), await chrome.screenshot());
      // On a wider window the list has a column for each part of a row.
      await chrome.resize({ width: 1680, height: 900, mobile: false });
      await open('#/work');
      await shown('work');
      await writeFile(join(SHOTS, 'work-light-1680.png'), await chrome.screenshot());
      await chrome.resize(SIZES[0]!);
    }

    // A project's Work tab is the same list with the project fixed: no project to choose.
    await open(`#/p/${encodeURIComponent(siteProject)}/work`);
    await chrome.waitFor(both(h1('site'), workRows(2)));
    expect(byTitle(await work()).map((row) => [row[0], row[2]])).toEqual([
      [CLAUDE_ROW[0], ''],
      [SITE_RUN, ''],
    ]);
    expect(
      await chrome.evaluate<boolean>(has("main .work-filters select[aria-label='Project']")),
    ).toBe(false);
    await choose('Kind', 'sessions');
    const tab = `#/p/${encodeURIComponent(siteProject)}/work?kind=sessions`;
    expect((await filtered(tab, 1)).map((row) => row[1])).toEqual(['Session']);
    // The project is the open one in the rail, and no place is.
    expect(await texts(".shell-projects a[aria-current='page']")).toEqual(['site']);
    expect(await open_()).toEqual([]);
    // Its Overview: nothing runs there; its run, and the session that ended, each in a row.
    await open(`#/p/${encodeURIComponent(siteProject)}`);
    await chrome.waitFor(both(h1('site'), workRows(2)));
    expect(await texts('main .project-overview h2')).toEqual([
      'Running now',
      'Runs',
      'Last sessions',
    ]);
    expect(await chrome.evaluate<boolean>(says('Nothing is running in this project.'))).toBe(true);
    expect((await work()).map((row) => [row[0], row[1], row[4]])).toEqual([
      [SITE_RUN, 'Investigate', 'stopped'],
      [CLAUDE_ROW[0], 'Session', 'stopped'],
    ]);
    if (SHOTS) await writeFile(join(SHOTS, 'project-site-1280.png'), await chrome.screenshot());
  }, 90_000);

  it("a project's Knowledge tab: each filter narrows it and is in the address, and Clear filters empties it", async () => {
    await chrome.resize(SIZES[0]!);
    const at = `#/p/${encodeURIComponent(ids.project)}/knowledge`;
    await open(at);
    await shown('project-knowledge');
    const set = (filter: string, value: string) =>
      chrome.evaluate(`(() => {
        const select = document.querySelector("main .knowledge-filters select[aria-label='${filter}']");
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    const kinds = () => texts('main .knowledge-filters select[aria-label="Kind"] option');
    expect(await kinds()).toEqual([
      'All notes',
      'How we work',
      'What was tried',
      'Commands',
      'Needs a look',
    ]);
    await set('Kind', 'tried');
    await chrome.waitFor(`location.hash === ${JSON.stringify(`${at}?show=tried`)}`);
    await shown('project-knowledge-tried');
    await set('From', 'team');
    await chrome.waitFor(`location.hash === ${JSON.stringify(`${at}?show=tried&from=team`)}`);
    await shown('project-knowledge-team');
    // Ann wrote no note that needs a look: the page says so, and offers the way back.
    await set('Kind', 'review');
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(`${at}?show=review&from=team`)} && ${says('No notes here match these filters.')}`,
    );
    await chrome.evaluate(
      `[...document.querySelectorAll('main .project-knowledge button.link')].find((b) => b.innerText === 'Clear filters').click()`,
    );
    await chrome.waitFor(`location.hash === ${JSON.stringify(at)}`);
    await shown('project-knowledge');
    // The Overview leads to what was tried, and Learned this week to where each thing lives.
    await open(`#/p/${encodeURIComponent(ids.project)}`);
    await shown('project');
    expect(
      await chrome.evaluate<string | null>(
        `document.querySelector('main #project-tried ~ p a')?.getAttribute('href') ?? null`,
      ),
    ).toBe(`${at}?show=tried`);
    await open('#/knowledge');
    await shown('knowledge');
    const learned = await chrome.evaluate<string[]>(
      `[...document.querySelectorAll('main ul.learned a')].map((a) => a.getAttribute('href'))`,
    );
    expect(learned).toContain(`${at}?show=tried`);
    expect(learned).toContain(`#/memories/note/${ids.note}`);
    if (SHOTS) {
      // On a wider window the projects take a column of their own.
      await chrome.resize({ width: 1680, height: 900, mobile: false });
      await chrome.setScheme('light');
      await open('#/knowledge');
      await shown('knowledge');
      await writeFile(join(SHOTS, 'knowledge-light-1680.png'), await chrome.screenshot());
      await chrome.resize(SIZES[0]!);
    }
  }, 60_000);

  it('an address from before 0.29 opens where its page moved, and the address bar says so', async () => {
    await chrome.resize(SIZES[0]!);
    const scope = encodeURIComponent(ids.project);
    for (const [from, to, name] of [
      ['#/research', '#/work?kind=runs', 'work-runs'],
      ['#/sessions', '#/work?kind=sessions', 'work-sessions'],
      ['#/research/inbox', '#/', 'home'],
      [`#/memories/${scope}`, `#/p/${scope}/knowledge`, 'project-knowledge'],
    ] as const) {
      await open(from);
      await shown(name);
      expect(await chrome.evaluate<string>('location.hash'), from).toBe(to);
    }
    // A link on the page to an old address (one in a chat from before) does the same.
    await chrome.evaluate(`void (location.hash = '#/sessions')`);
    await chrome.waitFor(`location.hash === '#/work?kind=sessions' && ${shows('work-sessions')}`);
    // Knowledge has a page of its own (0.30): `#/memories` leads there. The pages under it keep
    // their addresses.
    await open('#/memories');
    await shown('knowledge');
    expect(await chrome.evaluate<string>('location.hash')).toBe('#/knowledge');
    for (const [hash, name] of [
      ['#/memories/you', 'memories-you'],
      ['#/memories/all', 'memories-all'],
      ['#/memories/history', 'history'],
    ] as const) {
      await open(hash);
      await shown(name);
      expect(await chrome.evaluate<string>('location.hash'), hash).toBe(hash);
    }
    // Knowledge lists each project's notes, and leads to them on the project's page.
    const projects = (where: string) =>
      chrome.evaluate<string[]>(
        `[...document.querySelectorAll("main ${where} a[href^='#/p']")].map((a) => a.getAttribute('href')).sort()`,
      );
    expect(await projects('.mem-list nav')).toEqual(
      ['#/p', `#/p/${scope}/knowledge`, `#/p/${encodeURIComponent(siteProject)}/knowledge`].sort(),
    );
    await open('#/knowledge');
    await shown('knowledge');
    expect(await projects('.knowledge-project-rows')).toEqual(
      [`#/p/${scope}/knowledge`, `#/p/${encodeURIComponent(siteProject)}/knowledge`].sort(),
    );
    // The shell's Knowledge place opens it.
    expect(
      await chrome.evaluate<string | null>(
        `document.querySelector(".shell-places a[aria-current='page']")?.getAttribute('href') ?? null`,
      ),
    ).toBe('#/knowledge');
  }, 60_000);

  it('in no team: Work has no Team switch, Knowledge no handbook, and Team says how to join', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/work');
    await shown('work');
    expect(await chrome.evaluate<boolean>(has("main [aria-label='Whose work']"))).toBe(false);
    await open('#/knowledge');
    await shown('knowledge');
    expect(await chrome.evaluate<boolean>(has("main a[href='#/memories/handbook']"))).toBe(false);
    await open('#/memories/all');
    await shown('memories-all');
    expect(await chrome.evaluate<boolean>(has("main a[href='#/memories/handbook']"))).toBe(false);
    await open('#/team');
    await shown('team');
    expect(await chrome.evaluate<boolean>(says('mypi team join LINK'))).toBe(true);
    expect(await chrome.evaluate<boolean>(says('you can create a team there'))).toBe(true);
  }, 60_000);

  it('shows what an agent expected beside what MyPi measured, and an attempt that said nothing', async () => {
    await chrome.resize(SIZES[0]!);
    await open(pageHash(entry('run-attempts'), ids));
    await shown('run-attempts');
    const column = (n: number) => texts(`${ATTEMPT} td:nth-child(${n})`);
    expect(await texts('main .attempts > .table-wrap thead th')).toEqual([
      '#',
      'Agent',
      'Result',
      'score',
      'Expected',
      'Change',
      'Hypothesis',
      'When',
      '',
    ]);
    // Newest first. The second agent said nothing; the first expected 480 and MyPi measured 500.
    expect(await column(4)).toEqual(['900', '500']);
    expect(await column(5)).toEqual(['', '480']);
    expect(await column(6)).toEqual(['+400', '-500']);
    const [dropped, kept] = await column(7);
    // The kept attempt: its cause, then its gain against the gain it needed, from the decision.
    // The metric reports its parts, so the keep rule's note says which part moved.
    expect(kept!.split('\n')).toEqual([
      'Set iterations to 500',
      'Cause: Too many iterations',
      'gain +500, needed 0 · per task: +500 on task #1 (no earlier version reached it)',
    ]);
    // The dropped one says the same in the note the keep rule wrote.
    expect(dropped!.split('\n')).toEqual([
      'Set iterations to 900',
      '900 vs 500 (1 run): −400, needed 0 (±0, 4 df); per task: −400 on task #1',
    ]);
    // Beside the Ask panel the table still fits the page: the Diff of a row needs no scrolling.
    expect(await chrome.evaluate<boolean>(has('aside.rail'))).toBe(true);
    expect(
      await chrome.evaluate<number[]>(
        `(() => { const wrap = document.querySelector('main .attempts > .table-wrap'); return [wrap.scrollWidth, wrap.clientWidth]; })()`,
      ),
    ).toSatisfy(([scroll, client]: number[]) => scroll! <= client!);
  }, 60_000);

  it('Attempts shows the results item by item when the metric reports them, the diff of an attempt and the agent that made it', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt('/attempts/items'));
    await shown('run-items');
    // The section follows the table, and the address opens at it. It was the Items tab.
    const section = 'main .attempts #run-items';
    await chrome.waitFor(inView(section));
    expect(await texts(`${section} h3`)).toEqual(['Notes from the metric', 'Per item']);
    // What the metric wrote with its latest measurements, newest first: one line for each.
    const notes = await texts(`${section} ul li`);
    expect(notes.length).toBeGreaterThan(1);
    expect(notes.every((line) => /(ago|just now) (1000|900|500) iterations$/.test(line))).toBe(
      true,
    );
    // One item moved with the score; the other gave 12 every time, so it is put away.
    const items = () =>
      chrome.evaluate<string[][]>(
        `[...document.querySelectorAll(${JSON.stringify(`${section} tbody tr`)})].map((tr) => [...tr.cells].slice(0, 4).map((td) => td.innerText.trim()))`,
      );
    expect(await texts(`${section} thead th`)).toEqual([
      'Item',
      'Baseline',
      'Best',
      'Range',
      'Runs',
    ]);
    expect(await items()).toEqual([['loop', '1,000', '500', '500–1,000']]);
    expect(
      await chrome.evaluate<boolean>(says('1 of 2 items gave the same result in every run')),
    ).toBe(true);
    await press('Show them', section);
    await chrome.waitFor(
      `document.querySelectorAll(${JSON.stringify(`${section} tbody tr`)}).length === 2`,
    );
    expect(await items()).toEqual([
      ['loop', '1,000', '500', '500–1,000'],
      ['startup', '12', '12', '12–12'],
    ]);
    await press('Hide them', section);
    await chrome.waitFor(
      `document.querySelectorAll(${JSON.stringify(`${section} tbody tr`)}).length === 1`,
    );
    // The diff of an attempt opens under the table, and closes.
    await chrome.evaluate(`${button('Diff', 'main .attempts tr#attempt-1')}.click()`);
    await chrome.waitFor(has('main .attempts .diff pre .add'));
    expect(await texts('main .attempts .diff strong')).toEqual(['Attempt 1']);
    expect(await texts('main .attempts .diff pre .del')).toContain('-{"iterations": 1000}');
    expect(await texts('main .attempts .diff pre .add')).toContain('+{"iterations": 500}');
    await press('Close', 'main .attempts .diff');
    await chrome.waitFor(`!${has('main .attempts .diff')}`);
    // Each attempt names its agent, and the name opens that agent's transcript.
    const agent = `main .attempts tr#attempt-${ids.experiment} td:nth-child(2) a`;
    expect(
      await chrome.evaluate<string>(
        `document.querySelector(${JSON.stringify(agent)}).getAttribute('href')`,
      ),
    ).toBe(runAt(`/agents/${ids.agent}`));
    await chrome.evaluate(`document.querySelector(${JSON.stringify(agent)}).click()`);
    await shown('run-agent');
  }, 60_000);

  // It changes the run's plan, so it comes after the checks that read the run as it finished.
  it('Attempts lists what is up next after what was measured: an idea is added there and moved from its row', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt('/attempts/next'));
    await shown('run-next');
    const groups = () => texts('main .attempts tbody.ideas tr.group th');
    const plan = async () => (await runNow()).ideas.map((i) => [i.title, i.status, i.priority]);
    // Nothing is planned yet. The group is there all the same, with the place for a new idea.
    expect(await groups()).toEqual(['Up next 0']);
    expect(await chrome.evaluate<boolean>(says('No idea waits to be tried.'))).toBe(true);
    expect(await plan()).toEqual([]);
    expect(await chrome.evaluate<boolean>(`${button('Add idea')}.disabled`)).toBe(true);
    // Add idea: what to try, and why. It was on the Board.
    await type("main form.add-idea input[aria-label='New idea']", IDEA);
    await type("main form.add-idea input[aria-label='Why or how']", IDEA_WHY);
    await press('Add idea');
    const row = 'main .attempts tbody.ideas tr.idea-row';
    const line = (text: string) =>
      `[...document.querySelectorAll(${JSON.stringify(row)})].some((tr) => tr.innerText.includes(${JSON.stringify(text)}))`;
    await chrome.waitFor(line(IDEA));
    // Its row: the idea, why, and where it stands. An idea of yours is queued, first in line.
    expect(await groups()).toEqual(['Up next 1']);
    expect((await texts(`${row} .idea-text`))[0]!.split('\n')).toEqual([
      IDEA,
      IDEA_WHY,
      'queued · p1 · 0 tried · 0 kept · owner',
    ]);
    expect(await plan()).toEqual([[IDEA, 'queued', 1]]);
    expect(
      await chrome.evaluate<string>(`document.querySelector("main form.add-idea input").value`),
    ).toBe('');
    // Move: the five choices an idea's card had, in its row.
    const menu = "main .attempts select[aria-label='Move idea']";
    expect(await texts(`${menu} option`)).toEqual([
      'Move…',
      'Queue it',
      'Do it first',
      'Lower priority',
      'Pause',
      'Drop',
    ]);
    const move = (to: string) =>
      chrome.evaluate(`(() => {
        const select = document.querySelector(${JSON.stringify(menu)});
        select.value = ${JSON.stringify(to)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    await move('later');
    await chrome.waitFor(line('queued · p3 · '));
    expect(await plan()).toEqual([[IDEA, 'queued', 3]]);
    await move('pause');
    await chrome.waitFor(line('paused · p3 · '));
    expect(await plan()).toEqual([[IDEA, 'paused', 3]]);
    await move('first');
    await chrome.waitFor(line('queued · p1 · '));
    expect(await plan()).toEqual([[IDEA, 'queued', 1]]);
    if (SHOTS) await writeFile(join(SHOTS, 'run-up-next-1280.png'), await chrome.screenshot(true));
    // The whole table: the measured attempts, newest first, then what is up next. The run plans
    // now, so "up next" is one of the filters, with an address of its own.
    await press('all', 'main .filters');
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(runAt('/attempts'))} && document.querySelectorAll(${JSON.stringify(ATTEMPT)}).length === 2`,
    );
    expect(await texts('main .filters button')).toEqual([
      'all',
      'kept',
      'no real gain',
      'worse',
      'broke',
      'up next',
    ]);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main .attempts > .table-wrap tbody tr')].map((tr) => tr.id || tr.className)`,
      ),
    ).toEqual(['attempt-2', 'attempt-1', 'group', 'idea-row queued']);
    if (SHOTS) await writeFile(join(SHOTS, 'run-table-1280.png'), await chrome.screenshot(true));
    // A result's filter shows measured attempts only.
    await press('kept', 'main .filters');
    await chrome.waitFor(
      `!${has('main .attempts tbody.ideas')} && document.querySelectorAll(${JSON.stringify(ATTEMPT)}).length === 1`,
    );
    expect(await chrome.evaluate<boolean>(has('main .attempts form.add-idea'))).toBe(false);
    await press('up next', 'main .filters');
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(runAt('/attempts/next'))} && ${shows('run-next')}`,
    );
    // Dropped, it leaves "Up next" for the ideas that were tried or dropped: one step away.
    await move('drop');
    await chrome.waitFor(says('1 idea was tried or dropped.'));
    expect(await groups()).toEqual(['Up next 0']);
    expect(await plan()).toEqual([[IDEA, 'abandoned', 1]]);
    await press('Show them', 'main .attempts > p.tried');
    await chrome.waitFor(line(IDEA));
    expect(await groups()).toEqual(['Up next 0', 'Did not work 1']);
    // From there it can be queued again: every idea keeps the menu.
    await move('queue');
    await chrome.waitFor(`!${says('tried or dropped')} && ${line('queued · p1 · ')}`);
    expect(await groups()).toEqual(['Up next 1']);
    expect(await plan()).toEqual([[IDEA, 'queued', 1]]);
  }, 60_000);

  it('New run is one form: the kind of run, the repository, the spec, then the setup check before Start', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/research/new');
    await shown('research-new');
    const kinds = "main [role='radiogroup'][aria-label='Kind of run'] [role='radio']";
    const kind = () => texts(`${kinds}[aria-checked='true'] strong`);
    expect(await texts(`${kinds} strong`)).toEqual([
      'Improve a number',
      'Build to a check',
      'Investigate a question',
    ]);
    expect(await kind()).toEqual(['Improve a number']);
    // One step until the repository is chosen.
    const steps = () => texts('main ol.steps > li > h2');
    expect(await steps()).toEqual(['Repository']);
    const useToy = () =>
      chrome.evaluate(
        `document.querySelector(${JSON.stringify(`main ol.steps button[title="${repo}"]`)}).click()`,
      );
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await useToy();
    const paths = "main [role='group'][aria-label='How to write the spec'] button";
    await chrome.waitFor(has(paths));
    // The three ways to a spec, in this order. The repository has a spec, so it is picked.
    expect(await texts(paths)).toEqual(['Talk it through', 'Pick a spec', 'Write a spec']);
    expect(await texts(`${paths}[aria-pressed='true']`)).toEqual(['Pick a spec']);
    expect(await steps()).toEqual([
      'Repository',
      'What to improve',
      'How it runs',
      'Check, then start',
    ]);
    const spec = "main textarea[aria-label='The spec']";
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(spec)}).value`),
    ).toBe(SPEC);
    // Start waits for the check. The check waits until the spec reads.
    const disabled = (label: string) => `${button(label)}?.disabled`;
    await chrome.waitFor(`${disabled('Check setup')} === false`);
    expect(await chrome.evaluate<boolean>(disabled('Start the run'))).toBe(true);
    await press('Check setup');
    await chrome.waitFor(says('The setup works.'), 60_000);
    expect(await chrome.evaluate<boolean>(disabled('Start the run'))).toBe(false);
    expect(await chrome.evaluate<boolean>(says('Start anyway'))).toBe(false);
    if (SHOTS)
      for (const size of SIZES) {
        await chrome.resize(size);
        // On a phone the Ask panel covers the page: put it away, as a phone has it.
        if (size.mobile) await closePanel();
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          await writeFile(
            join(SHOTS, `new-checked-${scheme}-${size.width}.png`),
            await chrome.screenshot(true),
          );
        }
      }
    await chrome.resize(SIZES[0]!);
    // A setup that fails. The spec changed, so the check of the old one no longer counts.
    await type(spec, `${SPEC}\n# Setup\ncommand: echo no-such-tool >&2; exit 3\n`);
    await chrome.waitFor(`${disabled('Start the run')} === true && !!${button('Check setup')}`);
    await chrome.waitFor(`${disabled('Check setup')} === false`);
    await press('Check setup');
    await chrome.waitFor(says('The setup does not work yet.'), 60_000);
    // The problem in its parts: what failed, what to change, and what the command printed.
    const problem = 'main ul.check-problems > li';
    expect(await texts(`${problem} > strong`)).toHaveLength(1);
    expect((await texts(`${problem} > strong`))[0]).toMatch(/setup command/i);
    expect((await texts(`${problem} > span`))[0]).not.toBe('');
    expect(
      await chrome.evaluate<string>(
        `document.querySelector(${JSON.stringify(`${problem} details pre`)}).textContent`,
      ),
    ).toContain('no-such-tool');
    // Start stays off until the person says to start anyway.
    expect(await chrome.evaluate<boolean>(disabled('Start the run'))).toBe(true);
    if (SHOTS)
      for (const size of SIZES) {
        await chrome.resize(size);
        // On a phone the Ask panel covers the page: put it away, as a phone has it.
        if (size.mobile) await closePanel();
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          await writeFile(
            join(SHOTS, `new-failed-${scheme}-${size.width}.png`),
            await chrome.screenshot(true),
          );
        }
      }
    await chrome.resize(SIZES[0]!);
    const anyway = `[...document.querySelectorAll('main ol.steps label')].find((l) => l.innerText.trim() === 'Start anyway').querySelector('input')`;
    await chrome.evaluate(`${anyway}.click()`);
    await chrome.waitFor(`${disabled('Start the run')} === false`);
    await chrome.evaluate(`${anyway}.click()`);
    await chrome.waitFor(`${disabled('Start the run')} === true`);
    // A check can take minutes, so the person may leave the page. The result is said where they
    // are, and waits in the form with the spec as it was.
    const slow = `${SPEC}\n# Setup\ncommand: sleep 2\n`;
    await type(spec, slow);
    await chrome.waitFor(`${disabled('Check setup')} === false`);
    await press('Check setup');
    await chrome.waitFor(says('You can leave this page'));
    expect(await chrome.evaluate<boolean>(disabled('Checking…'))).toBe(true);
    await chrome.evaluate(`void (location.hash = '#/')`);
    await shown('home');
    const toast = `document.querySelector('.toast')`;
    await chrome.waitFor(
      `${toast}?.innerText.includes('The setup check of speed passed.')`,
      60_000,
    );
    await chrome.evaluate(`${toast}.querySelector('button').click()`);
    await chrome.waitFor(`location.hash === '#/research/new' && ${says('The setup works.')}`);
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(spec)}).value`),
    ).toBe(slow);
    expect(await texts(`${paths}[aria-pressed='true']`)).toEqual(['Write a spec']);
    await chrome.waitFor(`${disabled('Start the run')} === false`);
    // Nothing was started, and nothing was written to the repository.
    expect(await readFile(join(repo, '.mypi', 'research', 'speed.md'), 'utf8')).toBe(SPEC);
    expect(((await post('research/list')).body.tasks as unknown[]).length).toBe(2);

    // The kind chosen in Today's start box is the card that is on, and the first way offered is to
    // talk it through. "Write a spec" starts from that kind's template.
    await open('#/research/new?kind=build');
    await shown('research-new');
    expect(await kind()).toEqual(['Build to a check']);
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await useToy();
    await chrome.waitFor(has(paths));
    expect(await texts(`${paths}[aria-pressed='true']`)).toEqual(['Talk it through']);
    expect(await steps()).toEqual(['Repository', 'What to build']);
    expect(await chrome.evaluate<boolean>(has("main input[aria-label='Your goal']"))).toBe(true);
    await press('Write a spec');
    await chrome.waitFor(has(spec));
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(spec)}).value`),
    ).toContain('# Acceptance');
    expect(await kind()).toEqual(['Build to a check']);
    // Another card is a new spec of that kind, while nothing was written yet.
    await chrome.evaluate(`document.querySelectorAll(${JSON.stringify(kinds)})[2].click()`);
    await chrome.waitFor(
      `document.querySelector(${JSON.stringify(spec)}).value.includes('# Question')`,
    );
    expect(await kind()).toEqual(['Investigate a question']);
    expect(await steps()).toEqual([
      'Repository',
      'What to find out',
      'How it runs',
      'Check, then start',
    ]);
  }, 180_000);

  it('Second opinion in the form: off unless chosen, says when it is the same agent, and suggests one for an exit-code Build', async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    await open('#/research/new');
    await shown('research-new');
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await chrome.evaluate(
      `document.querySelector(${JSON.stringify(`main ol.steps button[title="${repo}"]`)}).click()`,
    );
    const select = "main ol.steps select[aria-label='Second opinion']";
    const hint = "main ol.steps label:has(> select[aria-label='Second opinion']) > .muted";
    const value = () => chrome.evaluate<string>(`document.querySelector("${select}").value`);
    const said = () =>
      chrome.evaluate<string>(`document.querySelector("${hint}").innerText.trim()`);
    // The Improve spec the repository has: Off, as nothing chose one.
    await chrome.waitFor(has(select));
    expect((await texts(`${select} option`)).slice(0, 2)).toEqual(['Off', 'Pi']);
    expect(await value()).toBe('');
    expect(await said()).toBe('');
    // Pi checks Pi's work: a different agent would catch more.
    await pick(select, 'pi');
    await chrome.waitFor(
      `document.querySelector("${hint}").innerText.includes('A different agent')`,
    );
    expect(await said()).toBe('A different agent catches more.');
    if (SHOTS) {
      await chrome.evaluate(
        `document.querySelector("${select}").scrollIntoView({ block: 'center' })`,
      );
      await chrome.evaluate(PAINTED);
      await writeFile(join(SHOTS, 'new-second-opinion-light-1280.png'), await chrome.screenshot());
    }
    // A Build scored by its exit code only, with the second opinion off: the form suggests one.
    await press('Write a spec');
    const spec = "main textarea[aria-label='The spec']";
    await chrome.waitFor(has(spec));
    await type(spec, SMOKE);
    await chrome.waitFor(has(select));
    await pick(select, '');
    const SUGGEST = 'A second opinion can catch a change that passes the test but misses the goal.';
    await chrome.waitFor(says(SUGGEST));
    expect(await said()).toBe(SUGGEST);
    if (SHOTS) {
      await chrome.evaluate(
        `document.querySelector("${select}").scrollIntoView({ block: 'center' })`,
      );
      await chrome.evaluate(PAINTED);
      await writeFile(
        join(SHOTS, 'new-second-opinion-build-light-1280.png'),
        await chrome.screenshot(),
      );
    }
    // An investigation makes no change to read: no second opinion to choose.
    await type(spec, `# Goal\nFind out why the loop is slow.\n`);
    await chrome.waitFor(`!document.querySelector("${select}")`);
    // Nothing was started.
    expect(((await post('research/list')).body.tasks as unknown[]).length).toBe(2);
  }, 90_000);

  it('How sure on a Build run with a second opinion: who reads, and each of its rounds', async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    const id = 'build-opinion-1';
    const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
    const store = new TaskStore(db);
    try {
      const at = Date.now() - 3_600_000;
      store.create({
        id,
        name: 'smoke',
        project: ids.project,
        repo,
        specPath: join(repo, '.mypi', 'research', 'smoke.md'),
        specHash: 'seeded',
        spec: { goal: 'The metric script runs.', acceptance: 'node metric.js' },
        kind: 'build',
        isolation: 'worktree',
        direction: 'maximize',
        checker: 'claude-code/default',
      });
      const head = git(repo, 'rev-parse', 'main');
      for (const [n, verdict, reasons] of [
        [1, 'fail', ['It only prints the score; the goal asks that the script runs on its own.']],
        [2, 'pass', []],
      ] as const)
        store.addOpinion(id, {
          at: at + n * 600_000,
          experiment: n,
          commit: head,
          verdict,
          reasons: [...reasons],
          model: 'claude-code/default',
        });
      db.prepare(
        `UPDATE tasks SET state = 'done', stop_reason = 'the acceptance command passes',
           confirmation = ?, created = ?, started = ?, ended = ? WHERE id = ?`,
      ).run(
        // As a Build's check again keeps it: no pairs to measure (0.33: its evidence reads them).
        JSON.stringify({
          verdict: 'confirmed',
          line: 'The acceptance command passed 3 of 3 times: confirmed.',
          pairs: [],
        }),
        at,
        at,
        at + 1_800_000,
        id,
      );
    } finally {
      db.close();
    }
    try {
      await open(`#/research/${id}`);
      await chrome.waitFor(h1('smoke'));
      const rounds = "main .overview .rigor ol[aria-label='Second opinion rounds'] > li";
      await chrome.waitFor(has(rounds));
      expect(await texts('main .overview .rigor .opinion > p')).toEqual([
        'Second opinion: Claude Code. It read each change that made the acceptance command pass.',
      ]);
      expect(await texts(`${rounds} .badge`)).toEqual(['Disagrees', 'Agrees']);
      expect((await texts(rounds))[0]).toContain('#1');
      expect((await texts(rounds))[0]).toContain('It only prints the score');
      if (SHOTS) {
        await chrome.evaluate(
          `document.querySelector('main .overview .rigor').scrollIntoView({ block: 'center' })`,
        );
        await chrome.evaluate(PAINTED);
        await writeFile(
          join(SHOTS, 'run-second-opinion-light-1280.png'),
          await chrome.screenshot(),
        );
      }
    } finally {
      // The other tests count the runs: this one goes again.
      const again = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
      try {
        again.prepare('DELETE FROM tasks WHERE id = ?').run(id);
      } finally {
        again.close();
      }
    }
  }, 60_000);

  /** A commit of the first project by its short hash, as the pages show it. */
  const short = (ref: string) => git(repo, 'rev-parse', '--short=7', ref);
  /** Choose in a menu of the page, as a person does. */
  const pick = (selector: string, value: string) =>
    chrome.evaluate(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)});
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  const watchAt = (id: string) => `#/watch/${id}`;
  const line = () => texts('main .watch-line > span');
  const controls = () => texts('main .watch-controls button');
  /**
   * A watch's page from its top, light on a wide window and dark on a phone, each opened afresh:
   * the Ask panel open beside it on the one, closed on the other. Leaves the quiet watch open.
   */
  const shoot = async (id: string, name: string) => {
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
      await writeFile(
        join(SHOTS, `${name}-${scheme}-${size.width}.png`),
        await chrome.screenshot(),
      );
    }
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    await open(watchAt(WATCH_QUIET));
    await settled(WATCH_QUIET);
  };
  /** A watch's page with its chart drawn and nothing left to load. */
  const settled = async (id: string) => {
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(watchAt(id))} && ${has('main .watch-page figure.viz svg')}`,
    );
    await chrome.evaluate(QUIET);
    await chrome.waitFor(SETTLED);
  };
  it("a watch's page: its state, schedule and figures, the chart, the commits; pause, resume and schedule", async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    // Quiet: watching on its branch, every day at 02:00, with its next time.
    await open(watchAt(WATCH_QUIET));
    await settled(WATCH_QUIET);
    const [state, where] = await line();
    expect(state).toBe('watching');
    expect(where).toMatch(/^develop · toy · every day at 02:00 · next \S+/);
    expect(await texts('main .watch-page dl.stat-tiles dt')).toEqual([
      'Good',
      'Last',
      'Quiet within',
      'Measured',
    ]);
    expect(await texts('main .watch-page dl.stat-tiles dd:not(.detail)')).toEqual([
      '512 ms',
      '517 ms',
      '±8.8 ms',
      '12',
    ]);
    expect(await chrome.evaluate<boolean>(has('main .watch-alert'))).toBe(false);
    // The chart: each measurement, the good value, and the band where it stays quiet.
    expect(await texts('main figure.viz .viz-legend > span')).toEqual([
      'measured',
      'good value',
      'good ± 8.8',
    ]);
    // The commits since the good one, newest first, then the good one, marked.
    expect(await texts('main ul.watch-commits > li code')).toEqual([
      short('develop'),
      short('develop~1'),
      short('release~3'),
    ]);
    expect(await texts('main ul.watch-commits > li .badge')).toEqual(['good']);
    expect(await controls()).toEqual(['Measure now', 'Pause', 'Stop watching']);
    await shoot(WATCH_QUIET, 'watch-quiet');
    await shoot(WATCH_WORSE, 'watch-worse');
    // Paused, it says no next time and cannot measure now; resumed, it watches again.
    await press('Pause', 'main .watch-controls');
    await chrome.waitFor(
      `document.querySelector('main .watch-line .badge')?.innerText === 'paused'`,
    );
    expect(await line()).toEqual(['paused', 'develop · toy · every day at 02:00']);
    expect(await controls()).toEqual(['Resume', 'Stop watching']);
    await press('Resume', 'main .watch-controls');
    await chrome.waitFor(
      `document.querySelector('main .watch-line .badge')?.innerText === 'watching'`,
    );
    // Its schedule, from the menu: the computer has it at once.
    const often = "main .watch-controls select[aria-label='How often']";
    expect(await chrome.evaluate<string>(`document.querySelector("${often}").value`)).toBe('at');
    await pick(often, '6h');
    await chrome.waitFor(
      `document.querySelector('main .watch-line').innerText.includes('every 6 hours')`,
    );
    const schedule = async () =>
      ((await post('research/watches', { id: WATCH_QUIET })).body.watches as WatchView[])[0]!;
    expect(await schedule()).toMatchObject({ everyMs: 21_600_000, atMinute: null });
    await pick(often, 'at');
    await chrome.waitFor(
      `document.querySelector('main .watch-line').innerText.includes('every day at 02:00')`,
    );
    expect(await schedule()).toMatchObject({ everyMs: null, atMinute: 120, state: 'watching' });

    // Got worse: what happened, its two answers, and the commit it got worse at, marked.
    await open(watchAt(WATCH_WORSE));
    await shown('watch');
    expect(await texts('main .watch-alert h2')).toEqual([
      `latency_ms got worse: 512 → 640 ms at ${short('release')}`,
    ]);
    expect(await texts('main .watch-alert button')).toEqual(['Investigate it', "It's fine"]);
    expect(await texts('main figure.viz .viz-legend > span')).toEqual([
      'measured',
      'good value',
      `got worse at ${short('release')}`,
      'good ± 8.8',
    ]);
    expect(await texts('main ul.watch-commits > li .watch-subject')).toEqual([
      ...[...RELEASE].reverse(),
      'Watch the loop and the metric script',
    ]);
    expect(await texts('main ul.watch-commits > li .badge')).toEqual(['got worse', 'good']);
    // It's fine asks first; Cancel leaves it as it was.
    await press("It's fine", 'main .watch-alert');
    await chrome.waitFor(
      says(`Make ${short('release')} the good commit? The watch compares with it from now on.`),
    );
    await press('Cancel', 'main .watch-alert');
    await chrome.waitFor(`!!${button("It's fine", 'main .watch-alert')}`);

    // A Build's watch has no chart: the commits it measured, and whether acceptance passed.
    await open(watchAt(WATCH_BUILD));
    await chrome.waitFor(both(h1('smoke'), has('main ul.watch-commits')));
    await chrome.waitFor(SETTLED);
    expect(await line()).toEqual(['paused', 'release · toy · every day at 02:00']);
    expect(await chrome.evaluate<boolean>(has('main figure.viz'))).toBe(false);
    expect(await texts('main .watch-page h2')).toEqual([
      'Measured commits',
      'Commits since the good one',
    ]);
    expect(await texts('main section[aria-labelledby="watch-measured"] .badge')).toEqual([
      'passes',
      'passes',
      'passes',
      'passes',
    ]);
    expect(await controls()).toEqual(['Resume', 'Stop watching']);
    expect(
      await chrome.evaluate<boolean>(says('No new commits on release since the good one.')),
    ).toBe(true);
    if (SHOTS)
      await writeFile(join(SHOTS, 'watch-build-light-1280.png'), await chrome.screenshot(true));

    // A watch that is not here: the page says so, and nothing fails.
    const errors = chrome.errors.length;
    await open(watchAt('w-gone'));
    await chrome.waitFor(
      says('This watch is not here: it was stopped, or it is on another computer.'),
    );
    expect(chrome.errors.slice(errors)).toEqual([]);
  }, 90_000);

  it('the first-run page in each of its states, and What next on a finished run, kept, nothing kept and failed (0.32)', async () => {
    const real = await runNow();
    // The run that kept nothing: the same run, as if its one kept attempt had not beaten the noise.
    const none: ResearchSnapshot = {
      ...real,
      task: { ...real.task, kept: 0, best: real.task.baseline, confirmation: null },
      experiments: real.experiments.map((e) =>
        e.status === 'kept' ? { ...e, status: 'discarded' } : e,
      ),
    };
    // The same, with two attempts its agents withdrew, saying why (0.32).
    const withdrawn: ResearchSnapshot = {
      ...none,
      experiments: [
        ...none.experiments,
        ...[3, 4].map((n) => ({
          ...none.experiments[0]!,
          n,
          status: 'withdrawn' as const,
          metric: null,
          delta: null,
          decision: null,
          note: `withdrawn: ${WITHDRAWN_REASON}. I replaced the code with a no-op and the time stayed the same.`,
        })),
      ],
    };
    // Most of its attempts withdrawn, two of them past the cap (0.32): the number cannot move.
    const stuck: ResearchSnapshot = {
      ...withdrawn,
      experiments: [
        ...withdrawn.experiments,
        ...[5, 6].map((n) => ({
          ...withdrawn.experiments.at(-1)!,
          n,
          status: 'discarded' as const,
          note: `withdrawn (counted: too many withdrawals): ${WITHDRAWN_REASON}.`,
        })),
      ],
    };
    // A long idea and a long withdrawn reason in the Attempts table (0.32).
    const long: ResearchSnapshot = {
      ...withdrawn,
      ideas: [
        {
          id: 99,
          task: real.task.id,
          parent: null,
          kind: 'optimize',
          title: LONG_IDEA,
          brief: '',
          status: 'abandoned',
          priority: 2,
          maxAgents: 1,
          createdBy: 'lead',
          experiments: 1,
          kept: 0,
          bestDelta: null,
          failures: 1,
          summary: null,
          created: 0,
          updated: 0,
        },
      ],
      experiments: withdrawn.experiments.map((e) =>
        e.n === 4 ? { ...e, idea: 99, hypothesis: null, note: LONG_REASON } : e,
      ),
    };
    // A run that failed at once: Codex could not run, and both attempts broke (0.32).
    const failed: ResearchSnapshot = {
      ...none,
      task: {
        ...none.task,
        state: 'failed',
        error: CODEX_FAILED,
        model: 'codex/default',
        focus: { headline: 'Codex could not run', narrative: '', next: [], by: 'auto', at: 0 },
      },
      experiments: real.experiments.slice(0, 2).map((e) => ({
        ...e,
        status: 'crashed',
        metric: null,
        delta: null,
        decision: null,
        hypothesis: null,
        note: CODEX_MODEL_ERROR,
      })),
    };
    const at = (name: string, hash: string): PageEntry => ({
      name,
      page: name.startsWith('run') ? 'run' : name.startsWith('research-new') ? 'new' : 'start',
      hash,
    });
    const states: { entry: PageEntry; answers: Record<string, unknown> }[] = [
      {
        entry: at('start-goals', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': GOALS(repo) },
      },
      {
        entry: at('start-measuring', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': HOLD },
      },
      {
        entry: at('start-no-agent', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_NONE },
      },
      {
        entry: at('start-no-goals', href({ page: 'start', repo: site })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': NO_GOALS(site) },
      },
      {
        entry: at('start-problem', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': PROBLEM(repo) },
      },
      { entry: at('run-kept', runAt()), answers: {} },
      {
        entry: at('run-nothing-kept', runAt()),
        answers: {
          'research/snapshot': none,
          'research/report': { text: NOTHING_KEPT, path: null, dir: null },
          'evidence/get': evidenceAnswer(null, { by: 'record' }),
        },
      },
      {
        entry: at('run-nothing-kept-withdrawn', runAt()),
        answers: {
          'research/snapshot': withdrawn,
          'research/report': { text: NOTHING_KEPT, path: null, dir: null },
        },
      },
      {
        entry: at('run-cannot-move', runAt()),
        answers: {
          'research/snapshot': stuck,
          'research/report': { text: NOTHING_KEPT, path: null, dir: null },
        },
      },
      { entry: at('run-agent-failed', runAt()), answers: { 'research/snapshot': failed } },
      {
        entry: at('run-attempts-long', runAt('/attempts')),
        answers: { 'research/snapshot': long },
      },
      {
        entry: at('research-new-no-pi', href({ page: 'new', kind: 'optimize', repo })),
        answers: { 'sessions/models': AGENTS_CLAUDE_ONLY, 'agents/status': STATUS_CLAUDE_ONLY },
      },
    ];
    const problems: string[] = [];
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { entry, answers } of states) {
          // From the page before: a held request goes with it when the next one opens.
          await chrome.answer(answers);
          problems.push(...(await visit(entry, size)));
        }
      }
      expect(problems).toEqual([]);

      // Measuring can be cancelled, and started again.
      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      await chrome.answer({ 'sessions/models': AGENTS_READY, 'research/goals': HOLD });
      await open(href({ page: 'start', repo }));
      await shown('start-measuring');
      await press('Cancel', 'main .start-measuring');
      await chrome.waitFor(says('Measuring stopped.'));
      await press('Measure again', 'main .start-steps');
      await chrome.waitFor(has('main .start-measuring .elapsed'));

      // No agent ready: Check again asks the agents again, not from what was found before.
      await chrome.answer({ 'sessions/models': AGENTS_NONE });
      await open(href({ page: 'start' }));
      await shown('start-no-agent');
      chrome.asked.length = 0;
      await chrome.answer({ 'sessions/models': AGENTS_READY, 'research/goals': GOALS(repo) });
      await press('Check again', 'main .start-steps');
      await chrome.waitFor(has('main .start-steps > li.done .folded'));
      expect(chrome.asked.find((a) => a.route === 'sessions/models')?.body).toEqual({
        fresh: true,
      });

      // Goals measured: pick the second, and Start runs it with the agent chosen, then opens
      // the run's page as a first run.
      await chrome.answer({
        'sessions/models': AGENTS_READY,
        'research/goals': GOALS(repo),
        'research/launch': { task: real.task, resumed: false },
      });
      await open(href({ page: 'start', repo }));
      await shown('start-goals');
      await chrome.evaluate(
        `[...document.querySelectorAll("main .goal-cards [role='radio']")][1].click()`,
      );
      await chrome.waitFor(
        `document.querySelector("main .goal-cards [role='radio'][aria-checked='true']")?.innerText.includes('Make the benchmark faster')`,
      );
      chrome.asked.length = 0;
      await press('Start', 'main .start-go');
      await chrome.waitFor(`location.hash === ${JSON.stringify(runAt('?first=1'))}`);
      const goal = GOALS(repo).goals[1]!;
      expect(chrome.asked.find((a) => a.route === 'research/launch')?.body).toEqual({
        repo,
        name: goal.name,
        text: goal.text,
        files: goal.files,
        mode: 'auto',
        agents: 2,
        agent: 'claude-code',
      });
      await chrome.answer({});
      // The first run's note says what happens, and Hide takes it away for good.
      await shown('run-first');
      await press('Hide', 'main .first-note');
      await chrome.waitFor(`location.hash === ${JSON.stringify(runAt())}`);
      await chrome.waitFor(`!${has('main .first-note')}`);
    } finally {
      // Today, so the next test starts on a page of the app, with every route answered by it.
      await open('#/');
      await chrome.answer({});
    }
  }, 240_000);

  it("a run's numbers read as people read them, and the chart's tips and table too (0.32)", async () => {
    const real = await runNow();
    const people = { people: true, direction: 'minimize' } as const;
    // The newcomer's run: a benchmark in seconds, every digit as the metric gave it. Its check
    // again ran the start and the best in turn.
    const confirmation = confirm(
      [
        [1.21345, 0.291134],
        [1.20987, 0.290871],
        [1.21612, 0.292011],
      ],
      'minimize',
      0,
    );
    const events: [string, Record<string, unknown>][] = [
      ['research.baseline', { value: 1.19682 }],
      ['research.calibrated', { sd: 0.00526308, runs: 5, repeat: 3 }],
      [
        'research.kept',
        { n: 1, previous: 1.19682, value: 0.291134, hypothesis: 'Set iterations to 500' },
      ],
      [
        'research.experiment',
        {
          n: 2,
          lane: 2,
          state: 'discarded',
          metric: 0.302467,
          delta: 0.011333,
          hypothesis: 'Set iterations to 900',
        },
      ],
      ['research.confirmed', { line: confirmation.line }],
      [
        'research.done',
        { state: 'done', baseline: 1.19682, best: 0.291134, kept: 1, experiments: 2 },
      ],
    ];
    const numbers: ResearchSnapshot = {
      ...real,
      task: {
        ...real.task,
        metricName: 'bench seconds',
        baseline: 1.19682,
        best: 0.291134,
        calibration: {
          ...real.task.calibration!,
          runs: [1.19123, 1.20456, 1.19789, 1.18934, 1.20108],
          mean: 1.19682,
          sd: 0.00526308,
          repeat: 3,
          threshold: 0,
          detectable: 0.0114309,
        },
        noise: {
          sd: 0.00935349,
          df: 24,
          runs: 29,
          versions: 5,
          calibrationSd: 0.00526308,
          used: 0.00935349,
          source: 'pooled',
        },
        confirmation,
        focus: {
          headline: 'Done: bench seconds 1.2 → 0.291 (-75.7%)',
          narrative: real.task.focus?.narrative ?? '',
          next: [],
          by: 'auto',
          at: real.task.focus?.at ?? 0,
        },
      },
      experiments: real.experiments.map((e) =>
        e.status === 'kept'
          ? {
              ...e,
              metric: 0.291134,
              runs: [0.291134, 0.290871, 0.292011],
              expected: 0.291387,
              delta: -0.905686,
              decision: {
                step: 'keep',
                gain: 0.905686,
                bar: 0.0187069,
                delta: -0.905686,
                runs: 3,
                baseRuns: 5,
              },
            }
          : {
              ...e,
              metric: 0.302467,
              runs: [0.302467],
              expected: null,
              delta: 0.011333,
              decision: {
                step: 'discard',
                gain: -0.011333,
                bar: 0.0187069,
                delta: 0.011333,
                runs: 1,
                baseRuns: 3,
              },
            },
      ),
      items: [
        {
          name: 'loop',
          baseline: 1.19682,
          best: 0.291134,
          latest: 0.302467,
          min: 0.290871,
          max: 1.20456,
          runs: 9,
          constant: false,
        },
        {
          name: 'startup',
          baseline: 0.0123456,
          best: 0.0123456,
          latest: 0.0123456,
          min: 0.0123456,
          max: 0.0123456,
          runs: 9,
          constant: true,
        },
      ],
      metricNotes: [],
      timeline: events.map(([type, data], i) => ({
        seq: i + 1,
        at: real.task.created + i * 60_000,
        type,
        text: describeEvent(type, data, people)!,
      })),
    };
    const at = (name: string, part = ''): PageEntry => ({ name, page: 'run', hash: runAt(part) });
    try {
      await chrome.answer({ 'research/snapshot': numbers });
      // Each at both widths, light and dark: no number there has more than 4 significant digits.
      const problems: string[] = [];
      for (const size of SIZES) {
        await chrome.resize(size);
        problems.push(...(await visit(at('run-numbers'), size)));
        problems.push(...(await visit(at('run-numbers-attempts', '/attempts/items'), size)));
      }
      expect(problems).toEqual([]);

      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      await open(runAt());
      await shown('run-numbers');
      // The four figures: the start and the best, the noise in 3 significant digits.
      expect((await texts('main dl.stat-tiles dd:not(.detail)')).slice(0, 2)).toEqual([
        '1.2',
        '0.291',
      ]);
      expect((await texts('main dl.stat-tiles dd.detail')).slice(0, 2)).toEqual([
        'bench seconds · noise ±0.00526 over 5 runs',
        '-75.7% · measured 3 times',
      ]);
      // How sure: the check's start and best as people read them (the stored line keeps 4
      // digits), then the noise and the bar to clear.
      const sure = await texts('main .overview .rigor p');
      expect(sure[0]).toMatch(/^Confirmed 1\.21 → 0\.291 \(-76\.0% ± /);
      // The chart's value axis (its ticks sit left of the plot), read as people read numbers.
      const axis = await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main figure.viz svg text.tick[x="58"]')].map((t) => t.textContent)`,
      );
      expect(axis.length).toBeGreaterThan(2);
      for (const tick of axis) expect(tick).toMatch(/^\d(\.\d+)?$/);
      expect(sure).toContain(
        'Noise: ±0.00526 between identical runs (5 baseline runs, mean 1.2). Each change gets 3 runs first, and more when it looks promising. A gain counts when it beats the noise. The run finds a gain of about 0.0114 4 times in 5.',
      );
      expect(sure).toContain(
        'Measured since: ±0.00935 from 29 runs on 5 versions. Changes must clear ±0.00935.',
      );
      // Expected beside measured: 0.291 twice would read the same, so each takes a digit more.
      const rows = () =>
        chrome.evaluate<string[][]>(
          `[...document.querySelectorAll('main .overview table.latest tbody tr')].map((tr) => [...tr.cells].slice(2, 4).map((td) => td.innerText.trim()))`,
        );
      expect(await rows()).toEqual([
        ['', '0.302'],
        ['0.2914', '0.2911'],
      ]);
      // The chart's tip for the kept attempt, and its table: each row's values side by side.
      const chart = `document.querySelector('main figure.viz').scrollIntoView({ block: 'center' })`;
      await chrome.evaluate(chart);
      await chrome.evaluate(
        `document.querySelectorAll('main figure.viz svg circle.hit')[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`,
      );
      await chrome.waitFor(has('main figure.viz .viz-tip'));
      expect(await texts('main figure.viz .viz-tip div')).toEqual([
        'kept: 0.291',
        'experiment 1',
        '#1 agent 1: Set iterations to 500',
      ]);
      if (SHOTS)
        await writeFile(join(SHOTS, 'run-numbers-tip-light-1280.png'), await chrome.screenshot());
      await press('Table', 'main figure.viz');
      await chrome.waitFor(has('main figure.viz .viz-table'));
      await chrome.evaluate(chart);
      expect(
        await chrome.evaluate<string[][]>(
          `[...document.querySelectorAll('main figure.viz .viz-table tr')].map((tr) => [...tr.cells].map((td) => td.innerText.trim()))`,
        ),
      ).toEqual([
        ['experiment', 'best so far', 'kept', 'not kept'],
        ['0', '1.2', '', ''],
        ['1', '0.291', '0.291', ''],
        ['2', '0.291', '', '0.302'],
      ]);
      expect(await chrome.evaluate<string[]>(longNumbers())).toEqual([]);
      if (SHOTS)
        await writeFile(join(SHOTS, 'run-numbers-table-light-1280.png'), await chrome.screenshot());

      // Attempts: measured, expected, the change and what the keep rule needed; then per item.
      await open(runAt('/attempts/items'));
      await shown('run-numbers-attempts');
      expect(
        await chrome.evaluate<string[][]>(
          `[...document.querySelectorAll("main .attempts tr[id^='attempt-']")].map((tr) => [...tr.cells].slice(3, 6).map((td) => td.innerText.trim()))`,
        ),
      ).toEqual([
        ['0.302', '', '+0.0113'],
        ['0.2911', '0.2914', '-0.906'],
      ]);
      expect(await chrome.evaluate<boolean>(says('gain +0.906, needed +0.0187'))).toBe(true);
      // An item's start beside its best and its range: none reads as another it is not.
      expect(
        await chrome.evaluate<string[][]>(
          `[...document.querySelectorAll('main .attempts #run-items tbody tr')].map((tr) => [...tr.cells].slice(0, 4).map((td) => td.innerText.trim()))`,
        ),
      ).toEqual([['loop', '1.197', '0.2911', '0.2909–1.205']]);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 120_000);

  it('a run that waits for its provider reads running, on its page and on Today; review notes that did not stop a run are plain (0.32)', async () => {
    const real = await runNow();
    const resumeAt = Date.now() + 90 * 60_000;
    // Paused for its provider's limit, as escape-html's run was, with its reviewer's notes.
    const waiting: ResearchSnapshot = {
      ...real,
      task: {
        ...real.task,
        state: 'paused',
        resumeAt,
        ended: null,
        confirmation: null,
        review: REVIEW,
        focus: {
          headline: `Paused until ${new Date(resumeAt).toLocaleTimeString()} (provider limit)`,
          narrative: '',
          next: [],
          by: 'auto',
          at: Date.now(),
        },
      },
      pace: { ...real.pace, cooldownUntil: resumeAt },
    };
    // A run that failed, and whose error repeats one of its notes: that note stopped it.
    const blocked: ResearchSnapshot = {
      ...real,
      task: {
        ...real.task,
        state: 'failed',
        kept: 0,
        best: real.task.baseline,
        confirmation: null,
        error: `The check fails on the unchanged code, so no change could be kept. See check.log. Also: ${STOPPING_NOTE}`,
        review: [{ severity: 'high', source: 'lint', text: STOPPING_NOTE }, REVIEW[0]!],
        focus: { headline: 'Checking the setup', narrative: '', next: [], by: 'auto', at: 0 },
      },
      experiments: [],
    };
    // Today with that run under Running now.
    const feed = (await post('today', {})).body as unknown as TodayFeed;
    const today: TodayFeed = {
      ...feed,
      running: [
        {
          id: `run:${ids.run}`,
          kind: 'run',
          title: 'speed',
          project: { name: 'toy', scope: ids.project },
          state: 'paused',
          at: Date.now() - 10 * 60_000,
          href: `#/research/${ids.run}`,
          run: {
            id: ids.run,
            name: 'speed',
            kind: 'optimize',
            state: 'paused',
            metricName: 'score',
            direction: 'minimize',
            baseline: 1000,
            best: 500,
            experiments: 1,
            kept: 1,
            maxExperiments: 2,
            openQuestions: 0,
            verdict: null,
            focus: null,
            spark: [1000, 500],
            resumeAt,
          },
        },
        ...feed.running.filter((r) => r.kind === 'session'),
      ],
    };
    const states: { entry: PageEntry; answers: Record<string, unknown> }[] = [
      {
        entry: { name: 'run-waiting', page: 'run', hash: runAt() },
        answers: { 'research/snapshot': waiting },
      },
      {
        entry: { name: 'run-review-stopped', page: 'run', hash: runAt() },
        answers: { 'research/snapshot': blocked },
      },
      { entry: { name: 'home-waiting', page: 'home', hash: '#/' }, answers: { today } },
    ];
    const problems: string[] = [];
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { entry, answers } of states) {
          await chrome.answer(answers);
          problems.push(...(await visit(entry, size)));
        }
      }
      expect(problems).toEqual([]);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 120_000);

  it("Today, Work, a project's Overview, What was tried and a shared run read a start beside its best (0.32)", async () => {
    // The finished run in seconds, with every digit its metric gave. At 3 significant digits its
    // start and its best both read 1.2, so side by side each takes a fourth.
    const [start, best, worse] = [1.19682, 1.19511, 1.19803];
    const metric = 'bench seconds';
    const run: HomeRun = {
      id: ids.run,
      name: 'speed',
      kind: 'optimize',
      state: 'done',
      metricName: metric,
      direction: 'minimize',
      baseline: start,
      best,
      experiments: 2,
      kept: 1,
      maxExperiments: 2,
      openQuestions: 0,
      verdict: null,
      focus: null,
      spark: [start, best, best],
    };
    // Today: the run at work under Running now, and finished under Since yesterday.
    const feed = (await post('today', {})).body as unknown as TodayFeed;
    const today: TodayFeed = {
      ...feed,
      running: [
        {
          id: `run:${ids.run}`,
          kind: 'run',
          title: 'speed',
          project: { name: 'toy', scope: ids.project },
          state: 'running',
          at: Date.now() - 10 * 60_000,
          href: `#/research/${ids.run}`,
          run: { ...run, state: 'running', experiments: 1 },
        },
        ...feed.running.filter((r) => r.kind === 'session'),
      ],
      since: { ...feed.since, runs: [run] },
    };
    const { tasks } = (await post('research/list')).body as unknown as { tasks: TaskView[] };
    const close = { metricName: metric, baseline: start, best };
    const list = { tasks: tasks.map((t) => (t.id === ids.run ? { ...t, ...close } : t)) };
    // Its watches measure seconds too: good beside last.
    const { watches } = (await post('research/watches', {})).body as unknown as {
      watches: WatchView[];
    };
    const watched = {
      watches: watches.map((w) =>
        w.kind === 'build'
          ? w
          : {
              ...w,
              metric: 'bench_seconds',
              goodValue: start,
              lastValue: w.id === WATCH_WORSE ? best : worse,
            },
      ),
    };
    const hub = (await post('memory/project', { scope: ids.project }))
      .body as unknown as ProjectHub;
    const project: ProjectHub = {
      ...hub,
      research: hub.research.map((r) => (r.id === ids.run ? { ...r, ...close } : r)),
    };
    // What was tried: the kept change, the run's dead end, and Ann's, each against its own base.
    const { findings } = (await post('research/tried', { project: ids.project }))
      .body as unknown as {
      findings: TriedFinding[];
    };
    const tried = {
      findings: findings.map((f) => ({
        ...f,
        rows: f.rows.map((r) => ({
          ...r,
          metric,
          base: start,
          ...(r.result === 'kept'
            ? { expected: 1.19344, measured: best, gain: start - best }
            : r.origin
              ? { expected: 1.19, measured: worse, gain: start - worse }
              : { expected: null, measured: worse, gain: best - worse }),
        })),
      })),
    };
    // A teammate's shared run, measured the same way.
    const shared = {
      run: {
        uid: 'u2:t5',
        by: 'Ann',
        mine: false,
        name: 'faster start',
        goal: 'Start the loop faster.',
        state: 'done',
        metric,
        baseline: start,
        best,
        verdict: 'confirmed',
        branch: 'mypi/faster-start',
        finished: Date.now() - 3_600_000,
      },
      comments: [],
    };
    const at = (name: string, page: PageEntry['page'], hash: string): PageEntry => ({
      name,
      page,
      hash,
    });
    const scope = `#/p/${encodeURIComponent(ids.project)}`;
    const states = [
      at('home-numbers', 'home', '#/'),
      at('work-numbers', 'work', '#/work'),
      at('project-numbers', 'project-page', scope),
      at('project-tried-numbers', 'project-page', `${scope}/knowledge?show=tried`),
      at('team-run-numbers', 'team-run', `#/team/run/${encodeURIComponent('u2:t5')}`),
    ];
    try {
      await chrome.answer({
        today,
        'research/list': list,
        'research/watches': watched,
        'memory/project': project,
        'research/tried': tried,
        'team/run': shared,
      });
      // Each at both widths, light and dark: no number there has more than 4 significant digits.
      const problems: string[] = [];
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const entry of states) problems.push(...(await visit(entry, size)));
      }
      expect(problems).toEqual([]);

      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      // Today: the finished run's start beside its best; the run at work says its best alone.
      await open('#/');
      await shown('home-numbers');
      expect(await texts('main a.run-card .metric-line')).toEqual([
        'bench seconds 1.197 → 1.195 -0.1%',
      ]);
      expect(await chrome.evaluate<boolean>(says('toy · 1 of 2 tries · best 1.2 (-0.1%)'))).toBe(
        true,
      );
      // Work: the run's best alone, and each watch's good beside its last.
      const lines = () => texts('main ul.work-rows a.work-row .work-main > .small');
      await open('#/work');
      await shown('work-numbers');
      expect(await lines()).toEqual(
        expect.arrayContaining([
          '2 of 2 tries · best 1.2 (-0.1%)',
          'release · good 1.197 s · last 1.195 s · every day',
          'develop · good 1.197 s · last 1.198 s · every day at 02:00',
        ]),
      );
      // The project's Overview: its run from the start to the best.
      await open(scope);
      await shown('project-numbers');
      expect(await lines()).toContain('bench seconds 1.197 → 1.195 (-0.1%)');
      // What was tried: what each attempt expected, measured and was measured against.
      await open(`${scope}/knowledge?show=tried`);
      await shown('project-tried-numbers');
      expect(await texts('main .tried-list .tried-what > .small:not(.muted)')).toEqual([
        'bench seconds: measured 1.198, against 1.195',
        'bench seconds: expected 1.19, measured 1.198, against 1.197',
        'bench seconds: expected 1.19, measured 1.195, against 1.197',
      ]);
      // A teammate's shared run.
      await open(`#/team/run/${encodeURIComponent('u2:t5')}`);
      await shown('team-run-numbers');
      expect(await texts('main .team-run p.card strong')).toEqual(['bench seconds: 1.197 → 1.195']);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 180_000);

  it("a run's and a session's evidence, Today's evidence lines, and the answers in Settings (0.33)", async () => {
    const pull = 'https://github.com/acme/api/pull/482';
    const hour = 3_600_000;
    const choice = (patch: Record<string, unknown>) => ({
      project: ids.project,
      name: 'api',
      choice: 'ask',
      default: 'ask',
      open: false,
      connected: true,
      offered: true,
      may: 'ask',
      off: null,
      ...patch,
    });
    const posted = (patch: Record<string, unknown>) => ({
      state: 'posted',
      status: 'complete',
      pr: 482,
      url: pull,
      marked: false,
      at: Date.now() - hour,
      ...patch,
    });
    const record = runRecord();
    const complete = {
      ...evidenceAnswer(record, codeHere(record)),
      posted: posted({}),
      choice: choice({ choice: 'always', may: 'yes' }),
      ready: false,
    };
    const partial = {
      ...evidenceAnswer(record, codeHere(record, true)),
      posted: posted({ marked: true }),
      choice: choice({}),
      ready: true,
    };
    const checked = sessionRecord();
    const session = {
      ...evidenceAnswer(checked, codeHere(checked)),
      posted: null,
      choice: choice({ choice: null, open: true }),
      ready: true,
    };
    // Today with a line of each kind, above what is there already.
    const feed = (await post('today', {})).body as unknown as TodayFeed;
    const where = { name: 'toy', scope: ids.project };
    const line = (kind: string, at: number, more: Record<string, unknown>) =>
      ({
        id: `${kind}:${ids.project}:${at}`,
        kind,
        project: where,
        at: Date.now() - at,
        href: `${runAt()}/overview/evidence`,
        actions: [],
        ...more,
      }) as unknown as TodayFeed['needs'][number];
    const today: TodayFeed = {
      ...feed,
      needs: [
        line('evidence-question', 60_000, {
          title: 'Post evidence on pull requests for toy?',
          detail: EVIDENCE_SENT,
          actions: ['always', 'ask', 'never'].map((post) => ({
            label: post === 'ask' ? 'Ask each time' : post[0]!.toUpperCase() + post.slice(1),
            route: 'evidence/choose',
            body: { project: ids.project, post },
            confirm: 'Sure?',
          })),
          atComputer: EVIDENCE_AT_COMPUTER,
        }),
        line('evidence-partial', 2 * 60_000, {
          title: 'The evidence on pull request 482 turned partial',
          detail:
            'New commits came after the checked one on mypi/speed. Run the checks on them, then send the card again:',
          command: { line: 'mypi evidence --run speed', where: 'in a terminal' },
        }),
        line('evidence-ready', 3 * 60_000, {
          title: 'The evidence of ann/retry is ready to post',
          detail:
            "It reads complete. Post sends it to MyPi's server, which puts it on the pull request once one opens.",
          actions: [
            { label: 'Post', route: 'evidence/post', body: { run: ids.run }, done: 'Sent.' },
          ],
        }),
        line('evidence-refused', 4 * 60_000, {
          title: "MyPi's server did not post the evidence of ann/docs",
          detail: 'The App is not installed on acme/api.',
        }),
        ...feed.needs,
      ],
    };
    const choices = {
      default: 'ask',
      projects: [
        choice({ choice: 'always', may: 'yes' }),
        choice({ project: 'git:b1', name: 'web', choice: 'never', may: 'no', off: 'never' }),
        choice({ project: 'git:c2', name: 'docs', connected: false, may: 'no', off: 'no-server' }),
      ],
    };
    const at = (name: string, page: PageEntry['page'], hash: string): PageEntry => ({
      name,
      page,
      hash,
    });
    const states: { entry: PageEntry; answers: Record<string, unknown> }[] = [
      {
        entry: at('run-evidence-complete', 'run', runAt('/overview/evidence')),
        answers: { 'evidence/get': complete },
      },
      {
        entry: at('run-evidence-partial', 'run', runAt('/overview/evidence')),
        answers: { 'evidence/get': partial },
      },
      {
        entry: at('session-evidence', 'session', `#/sessions/${encodeURIComponent(ids.session)}`),
        answers: { 'evidence/get': session },
      },
      { entry: at('home-evidence', 'home', '#/'), answers: { today } },
      {
        entry: at('settings-evidence', 'settings', '#/settings'),
        answers: { 'evidence/choices': choices },
      },
    ];
    try {
      const problems: string[] = [];
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { entry, answers } of states) {
          await chrome.answer(answers);
          problems.push(...(await visit(entry, size)));
        }
        // The card opened, as GitHub shows it: its tables scroll in their box, never the page.
        await chrome.answer({ 'evidence/get': complete });
        await open(runAt('/overview/evidence'));
        await shown('run-evidence-complete');
        await press('Show the card', 'main #run-evidence');
        await chrome.waitFor(has('main #run-evidence .evidence-card table'));
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          const seen = await chrome.evaluate<Measured>(MEASURED);
          if (seen.scrollWidth > seen.clientWidth)
            problems.push(`the card at ${size.width}, ${scheme}: scrolls sideways`);
          if (SHOTS) {
            await chrome.evaluate(`scrollTo(0, 0), ${PAINTED}`);
            await writeFile(
              join(SHOTS, `run-evidence-card-${scheme}-${size.width}.png`),
              await chrome.screenshot(true),
            );
          }
        }
        // The session's section opened: the question, its answers, and the checks.
        await chrome.answer({ 'evidence/get': session });
        await open(`#/sessions/${encodeURIComponent(ids.session)}`);
        await shown('session-evidence');
        await chrome.evaluate(`document.querySelector('main #session-evidence summary').click()`);
        await chrome.waitFor(
          `[...document.querySelectorAll('main #session-evidence .evidence-question button')].map((b) => b.innerText).join('|') === 'Always|Ask each time|Never'`,
        );
        expect(
          await chrome.evaluate<string>(
            `document.querySelector('main #session-evidence .evidence-question strong').innerText`,
          ),
        ).toBe('Post evidence on pull requests for api?');
        expect(await texts('main #session-evidence .evidence-checks > li')).toEqual([
          'pnpm test passed',
          'pnpm typecheck passed',
          'pnpm lint unknown the shell hid its exit code',
        ]);
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          const seen = await chrome.evaluate<Measured>(MEASURED);
          if (seen.scrollWidth > seen.clientWidth)
            problems.push(`the session's evidence at ${size.width}, ${scheme}: scrolls sideways`);
          if (SHOTS) {
            await chrome.evaluate(
              `document.querySelector('main #session-evidence').scrollIntoView({ block: 'start' }), ${PAINTED}`,
            );
            await writeFile(
              join(SHOTS, `session-evidence-open-${scheme}-${size.width}.png`),
              await chrome.screenshot(false),
            );
          }
        }
      }
      expect(problems).toEqual([]);

      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      await chrome.answer({ 'evidence/get': complete });
      await open(runAt('/overview/evidence'));
      await shown('run-evidence-complete');
      await press('Show the card', 'main #run-evidence');
      await chrome.waitFor(has('main #run-evidence .evidence-card table'));
      // The card's text: the record is not shown, the hidden marker neither, and a zero-width
      // space still keeps a name from being a mention. No element the card did not ask for.
      const card = await chrome.evaluate<{ text: string; tags: string[] }>(`(() => {
        const box = document.querySelector('main #run-evidence .evidence-card');
        return { text: box.innerText, tags: [...new Set([...box.querySelectorAll('*')].map((e) => e.localName))].sort() };
      })()`);
      expect(card.text).toContain('MyPi evidence: complete');
      expect(card.text).not.toContain('mypi-evidence');
      expect(card.text).toContain('Dara, 21 Oct 2026');
      expect(card.tags).toEqual(
        expect.not.arrayContaining(['script', 'img', 'iframe', 'a', 'style']),
      );
      expect(card.tags).toEqual(expect.arrayContaining(['details', 'summary', 'table', 'sub']));

      // Post, after "ask each time": what became of it, in one line, from the computer's answer.
      await chrome.answer({
        'evidence/get': partial,
        'evidence/post': { state: 'posted', status: 'partial', pr: 482, url: pull, same: false },
      });
      await open(runAt('/overview/evidence'));
      await shown('run-evidence-partial');
      chrome.asked.length = 0;
      await press('Post evidence', 'main #run-evidence');
      // Asked first, as Today asks it.
      await chrome.waitFor(
        says('Post this card? Anyone who can see the pull request can read it.'),
      );
      expect(chrome.asked.some((a) => a.route === 'evidence/post')).toBe(false);
      await press('Post', 'main #run-evidence');
      await chrome.waitFor(
        `document.querySelector('main #run-evidence .evidence-said')?.innerText === 'Posted on pull request 482: partial.'`,
      );
      expect(chrome.asked.find((a) => a.route === 'evidence/post')?.body).toEqual({ run: ids.run });

      // At this computer the question is answered on the page, asked first; the line that says
      // where it is answered instead shows only where the page may not answer it.
      await chrome.answer({ today, 'evidence/choose': choice({ choice: 'ask' }) });
      await open('#/');
      await shown('home-evidence');
      expect(await chrome.evaluate<boolean>(has('main ul.needs .need-elsewhere'))).toBe(false);
      await chrome.answer({
        'evidence/get': session,
        'evidence/choose': choice({ choice: 'ask' }),
      });
      await open(`#/sessions/${encodeURIComponent(ids.session)}`);
      await shown('session-evidence');
      chrome.asked.length = 0;
      await chrome.evaluate(`document.querySelector('main #session-evidence summary').click()`);
      await press('Ask each time', 'main #session-evidence');
      await chrome.waitFor(says('Post the evidence of api only when you say so?'));
      await press('Ask each time', 'main #session-evidence');
      for (let t = 0; t < 50 && !chrome.asked.some((a) => a.route === 'evidence/choose'); t++)
        await sleep(100);
      expect(chrome.asked.find((a) => a.route === 'evidence/choose')?.body).toEqual({
        project: ids.project,
        post: 'ask',
      });
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 240_000);

  it('Watch this: on a finished run and on a spec of the form, which opens the new watch; Stop watching asks first', async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    const at = 'main .watch-this';
    const chooser = 'main .watch-chooser';
    const often = `${chooser} select[aria-label='How often']`;
    // A finished Improve run whose spec is still in the repository, and not watched.
    await open(runAt());
    await shown('run');
    await chrome.waitFor(`!!${button('Watch this', at)}`);
    await press('Watch this', at);
    await chrome.waitFor(has(often));
    // Every day at 02:00 unless another is chosen, with what it does and costs.
    expect(await chrome.evaluate<string>(`document.querySelector("${often}").value`)).toBe('at');
    expect(
      await chrome.evaluate<string>(
        `document.querySelector("${chooser} input[aria-label='Time of day']").value`,
      ),
    ).toBe('02:00');
    expect(
      await chrome.evaluate<boolean>(says('It measures on this computer, with no model.')),
    ).toBe(true);
    if (SHOTS)
      await writeFile(join(SHOTS, 'run-watch-this-light-1280.png'), await chrome.screenshot());
    await press('Cancel', chooser);
    await chrome.waitFor(`!!${button('Watch this', at)}`);

    // The form's spec list: the spec picked can be watched as it is.
    await open('#/research/new');
    await shown('research-new');
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await chrome.evaluate(
      `document.querySelector(${JSON.stringify(`main ol.steps button[title="${repo}"]`)}).click()`,
    );
    await chrome.waitFor(`!!${button('Watch this', at)}`);
    await press('Watch this', at);
    await chrome.waitFor(has(often));
    await chrome.evaluate(
      `document.querySelector("${chooser}").scrollIntoView({ block: 'center' })`,
    );
    if (SHOTS)
      await writeFile(join(SHOTS, 'new-watch-this-light-1280.png'), await chrome.screenshot());
    await pick(often, '6h');
    await chrome.waitFor(`!document.querySelector("${chooser} input[aria-label='Time of day']")`);
    await press('Watch', chooser);
    // The new watch's page opens, on the repository's branch.
    await chrome.waitFor(`location.hash.startsWith('#/watch/') && ${h1('speed')}`);
    const id = decodeURIComponent((await chrome.evaluate<string>('location.hash')).slice(8));
    await chrome.waitFor(
      `document.querySelector('main .watch-line')?.innerText.includes('main · toy · every 6 hours')`,
    );
    const listed = async () =>
      ((await post('research/watches', {})).body.watches as WatchView[]).filter(
        (w) => w.name === 'speed',
      );
    expect(await listed()).toEqual([
      expect.objectContaining({ id, branch: 'main', everyMs: 21_600_000 }),
    ]);
    // The run's page reads Watched now, and leads to it. Another goal shares its row (0.32).
    await open(runAt());
    await shown('run');
    await chrome.waitFor(`!!document.querySelector("${at} a[href^='#/watch/']")`);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('${at} a')].map((a) => a.innerText + ' ' + a.getAttribute('href').split('?')[0])`,
      ),
    ).toEqual([`Watched #/watch/${encodeURIComponent(id)}`, 'Find another goal #/start']);
    expect(await texts(`${at} .muted`)).toEqual(['on main · every 6 hours']);
    // Stop watching asks first, then Work opens and the watch is gone with its measurements.
    await open(watchAt(id));
    await chrome.waitFor(h1('speed'));
    await press('Stop watching', 'main .watch-controls');
    await chrome.waitFor(says('Stop watching and forget its measurements?'));
    await press('Stop watching', 'main .watch-ask');
    await chrome.waitFor(`location.hash === '#/work'`);
    await shown('work');
    expect(await listed()).toEqual([]);
  }, 90_000);

  const background = async () => (await chrome.evaluate<Measured>(MEASURED)).background;
  /** The page's background in each scheme, with no theme chosen. */
  async function bySystem() {
    const seen = {} as Record<Scheme, string>;
    for (const scheme of SCHEMES) {
      await chrome.setScheme(scheme);
      seen[scheme] = await background();
    }
    expect(seen.light).not.toBe(seen.dark);
    return seen;
  }
  it('keeps a stored choice of theme over the system scheme after a reload', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/');
    await shown('home');
    const system = await bySystem();
    // Each choice against the other scheme: a stored "dark" under a light system, and the reverse.
    for (const [choice, scheme] of [
      ['dark', 'light'],
      ['light', 'dark'],
    ] as const) {
      await chrome.evaluate(
        `localStorage.setItem('mypi.theme', ${JSON.stringify(choice)}); window.stale = true;`,
      );
      await chrome.setScheme(scheme);
      await chrome.reload();
      await chrome.waitFor(`!window.stale && ${shows('home')}`);
      expect(await background(), `${choice} chosen, the system is ${scheme}`).toBe(system[choice]);
    }
  }, 60_000);

  it('changes the theme from Settings at once, and Auto follows the system again', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/settings');
    await shown('settings');
    const system = await bySystem();
    await chrome.setScheme('light');
    const choice = (label: string) =>
      `[...document.querySelectorAll("main [role='radiogroup'][aria-label='Theme'] [role='radio']")].find((b) => b.innerText === ${JSON.stringify(label)})`;
    const state = () =>
      chrome.evaluate<{ stored: string | null; checked: string[]; bars: string[] }>(`({
        stored: localStorage.getItem('mypi.theme'),
        checked: [...document.querySelectorAll("main [aria-label='Theme'] [aria-checked='true']")].map((b) => b.innerText),
        bars: [...document.querySelectorAll("meta[name='theme-color']")].map((m) => m.content),
      })`);
    const auto = await state();
    expect(auto).toMatchObject({ stored: null, checked: ['Auto'] });
    await chrome.evaluate(`${choice('Dark')}.click()`);
    await chrome.evaluate(PAINTED);
    expect(await background()).toBe(system.dark);
    // The browser's own bars take the page's colour, whichever scheme the system has.
    expect(await state()).toEqual({
      stored: 'dark',
      checked: ['Dark'],
      bars: [system.dark, system.dark],
    });
    await chrome.evaluate(`${choice('Auto')}.click()`);
    await chrome.evaluate(PAINTED);
    expect(await background()).toBe(system.light);
    expect(await state()).toEqual(auto);
  }, 60_000);
});
