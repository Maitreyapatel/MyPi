// Every state of the board's pages (0.36, STEP4), as canned answers of the background service: what
// tests/e2e/board-*.test.ts opens at each width and in each scheme. The cards and their words are made by the protocol
// from the goals below, as the service makes them, so no picture shows what a real board could not.
// Pictures (MYPI_UI_SHOTS) name teams in place of people: nobody in them is a person.
import {
  goalCard,
  goalNeeds,
  goalPage,
  type BoardView,
  type Goal,
  type GoalDetail,
  type GoalEvent,
  type HeadsUp,
  type TodayFeed,
  type TodayItem,
} from '@mypi/shared';
import { refuse } from './chrome.js';
import type { PeopleState as PageState } from './people-pages.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => Date.now() - ms;
const names = process.env.MYPI_UI_SHOTS
  ? { me: 'Frontend', ben: 'Backend', chen: 'Data', dara: 'Design' }
  : { me: 'Ann', ben: 'Ben', chen: 'Chen', dara: 'Dara' };
export const WHO = names;
const [ME, BEN, CHEN, DARA] = ['u_me', 'u_ben', 'u_chen', 'u_dara'] as const;
const NAMES = { [ME]: names.me, [BEN]: names.ben, [CHEN]: names.chen, [DARA]: names.dara };
const [API, WEB] = ['p_api', 'p_web'] as const;
const people = Object.entries(NAMES).map(([id, name]) => ({ id, name }));
const PLACES: BoardView['places'] = [
  { id: API, name: 'api', people },
  { id: WEB, name: 'web', people },
];
const person = (leads = false) => ({ id: ME, leads });
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334';

let n = 0;
const goal = (patch: Partial<Goal> & Pick<Goal, 'text' | 'check'>): Goal => ({
  id: `g_example${String(++n).padStart(12, '0')}`,
  project: API,
  n: n + 3,
  why: null,
  from: 'person',
  author: CHEN,
  owner: null,
  offered: null,
  taken: null,
  run: null,
  branch: null,
  passed: null,
  failed: null,
  pull: null,
  done: null,
  aside: null,
  created: ago(DAY),
  updated: ago(HOUR),
  seq: n,
  ...patch,
});
const command = (line: string) => ({ kind: 'command', command: line }) as const;
const pull = (number: number, state: 'open' | 'merged' = 'open') => ({
  number,
  state,
  head: SHA,
  headAt: ago(3 * HOUR),
});
const mine = (patch: Partial<Goal> = {}) => ({ owner: ME, taken: ago(2 * HOUR), ...patch });
const theirs = (owner: string, patch: Partial<Goal> = {}) => ({
  owner,
  taken: ago(2 * HOUR),
  ...patch,
});

// ─── The goals of the pictures (step4/board.png) ────────────────────────────────────────────────

export const TESTS = goal({
  text: 'Run the tests in half a minute',
  why: 'Two test files wait for the same database. They could run side by side.',
  project: WEB,
  from: 'mypi',
  check: {
    kind: 'number',
    name: 'Time of the tests',
    unit: 's',
    direction: 'lower',
    target: 30,
    now: 41,
    noise: 2,
    key: 'test-time',
  },
});
const IMPORTS = goal({
  text: 'Say why an import failed',
  check: command('pnpm test imports'),
  why: 'People ask us each week.',
});
const UPLOADS = goal({
  text: 'Retry failed uploads',
  check: command('pnpm test uploads'),
  ...theirs(BEN, { run: { uid: `${BEN}:t_uploads`, attempt: 4, of: 10 } }),
});
const INVOICES = goal({
  text: 'Order numbers on invoices',
  check: command('pnpm test invoice'),
  ...mine({ failed: { at: ago(20 * MINUTE) }, branch: 'order-numbers' }),
});
export const PAGE = goal({
  text: 'A smaller first page',
  project: WEB,
  check: {
    kind: 'number',
    name: 'Weight of the first page',
    unit: 'KB',
    direction: 'lower',
    target: 300,
    now: 412,
    noise: null,
  },
  ...theirs(DARA, {
    run: { uid: `${DARA}:t_page`, attempt: 5, of: 10 },
    failed: { at: ago(10 * MINUTE), value: 366 },
  }),
});
const QUERY = goal({
  text: 'One query for the order list',
  check: {
    kind: 'number',
    name: 'Time of the order list',
    unit: 'ms',
    direction: 'lower',
    target: 400,
    now: 1240,
    noise: 30,
  },
  ...theirs(CHEN, {
    passed: { how: 'fresh', at: ago(5 * HOUR), of: [3, 3], value: 310, commit: SHA },
  }),
});
const DRAFTS = goal({
  text: 'Keep drafts when offline',
  project: WEB,
  check: command('pnpm test drafts'),
  why: 'A train has no network.',
  ...mine({
    passed: { how: 'session', at: ago(4 * HOUR), commit: SHA },
    pull: pull(214),
    branch: 'keep-drafts',
  }),
});
const PRICES = goal({
  text: 'Prices in every currency',
  check: command('pnpm test prices'),
  ...theirs(CHEN, {
    passed: { how: 'session', at: ago(3 * DAY) },
    pull: pull(209, 'merged'),
    done: { at: ago(2 * DAY), how: 'merged' },
  }),
});
const SIGN_IN = goal({
  text: 'A calmer sign-in page',
  project: WEB,
  check: { kind: 'look', who: ME },
  ...theirs(DARA, {
    passed: { how: 'look', by: ME, at: ago(3 * DAY) },
    pull: pull(205, 'merged'),
    done: { at: ago(3 * DAY), how: 'merged' },
  }),
});
const ALL = [TESTS, IMPORTS, UPLOADS, INVOICES, PAGE, QUERY, DRAFTS, PRICES, SIGN_IN];
const UP: HeadsUp = {
  project: API,
  path: 'src/orders.ts',
  user: BEN,
  name: names.ben,
  ago: 20 * MINUTE,
  goal: 'Retry failed uploads',
};

// ─── The other states ───────────────────────────────────────────────────────────────────────────

/** A goal of Ben's that waits for the reader to take it. */
const OFFERED = goal({
  text: 'Say in the mail which order it is about',
  why: 'You know the mails best.',
  check: command('pnpm test mail'),
  ...theirs(BEN, { offered: ME }),
});
/** The reader is to look at it, on the pull request as it is now. */
const LOOK = goal({
  text: 'A page for an empty basket',
  project: WEB,
  author: ME,
  check: { kind: 'look' },
  ...theirs(DARA, { pull: pull(221), branch: 'empty-basket' }),
});
const CHANGED = goal({
  text: 'Sort the orders by day',
  check: command('pnpm test orders'),
  ...mine({
    passed: { how: 'session', at: ago(6 * HOUR), commit: 'f'.repeat(40) },
    pull: pull(219),
    branch: 'sort-orders',
  }),
});
const QUIET = goal({
  text: 'Fewer mails about one order',
  check: command('pnpm test mails'),
  ...mine({ taken: ago(20 * DAY), failed: { at: ago(16 * DAY) }, updated: ago(16 * DAY) }),
});
const ASIDE = goal({
  text: 'A map on the start page',
  project: WEB,
  author: ME,
  check: { kind: 'look' },
  aside: { at: ago(DAY), by: ME },
});
const LONG = goal({
  text: 'When a large upload stops halfway because the network went away, go on from where it stopped the next time, and say on the page how much of it is there already',
  why: 'Large files start again from the beginning. On a slow line that takes an hour, and people give up and write a mail to us in place of trying it again.',
  author: ME,
  check: command(
    'pnpm --filter uploads exec vitest run tests/uploads/resume-after-the-network-went-away.test.ts --reporter=dot',
  ),
});
const OWN = goal({
  text: 'Make the search answer while you type',
  project: WEB,
  check: {
    kind: 'number',
    name: 'Time of a search',
    unit: 'ms',
    direction: 'lower',
    target: 80,
    now: 240,
    noise: 12,
  },
  ...mine({ run: { uid: `${ME}:t_search`, attempt: 3, of: 10 } }),
});
/** What a goal was through, from what it is: enough lines for its page. */
const events = (one: Goal, more: GoalEvent[] = []): GoalEvent[] => [
  { at: one.created, what: 'made', who: one.author },
  ...(one.taken && one.owner ? [{ at: one.taken, what: 'take' as const, who: one.owner }] : []),
  ...more,
];
const page = (one: Goal, more: GoalEvent[] = [], extra: object = {}, leads = false) => {
  const detail: GoalDetail = { ...one, events: events(one, more), follows: false };
  const place = PLACES.find((p) => p.id === one.project)!;
  return {
    ...goalPage(detail, NAMES, person(leads), place, people),
    task: null,
    here: true,
    bare: false,
    tells: true,
    ...extra,
  };
};
const board = (goals: Goal[] = ALL, more: object = {}) => ({
  cards: goals.map((one) => goalCard(one, NAMES, person())),
  places: PLACES,
  me: ME,
  news: [],
  headsUp: [],
  files: { open: true, from: null },
  offered: true,
  proposals: [],
  ...more,
});
/** Signed in, in one team whose server has a board. */
const cloud = {
  server: 'https://mypi.example.com',
  name: 'MyPi Cloud',
  user: { name: names.me, email: 'one@example.com' },
  state: 'ok',
  error: null,
  private: true,
  all: true,
  board: true,
  workspaces: [{ id: 't_acme', name: 'Acme', personal: false }],
  projects: PLACES.map(({ id, name }) => ({
    id,
    name,
    remote: `github.com/acme/${name}`,
    personal: false,
    workspace: 't_acme',
    scope: `git:${name}`,
  })),
};
const NO_RUNS = { live: [], runs: [], projects: PLACES };
const idea = (at: number, status: string, metric: number | null, hypothesis: string) => ({
  n: at,
  status,
  metric,
  hypothesis,
});
const card = (name: string, more: object) => ({
  name,
  state: 'running',
  metric: 'size',
  direction: 'minimize',
  baseline: 412,
  best: 366,
  experiments: 4,
  steer: true,
  used: [],
  ...more,
});
const PAGE_RUN = {
  uid: PAGE.run!.uid,
  by: names.dara,
  project: WEB,
  card: card('first-page', {
    recent: [
      idea(1, 'crashed', null, 'Pack the pictures into the style sheet'),
      idea(2, 'kept', 389, 'One date library instead of two'),
      idea(3, 'discarded', 389, 'Smaller icons'),
      idea(4, 'kept', 366, 'Load the charts only when someone opens them'),
      idea(5, 'running', null, 'Load the fonts after the text'),
    ],
  }),
};
const OWN_RUN = {
  uid: OWN.run!.uid,
  by: 'You',
  project: WEB,
  card: card('search', {
    baseline: 240,
    best: 190,
    steer: false,
    used: ['c_1', 'c_2'],
    recent: [
      idea(1, 'discarded', 260, 'Ask the server at every letter'),
      idea(2, 'kept', 190, 'Keep the last answers'),
      idea(3, 'running', null, 'Load the index in `src/search.ts` with the page'),
    ],
  }),
};
/** A teammate's run from a computer before 0.36: no goal stands for it. And a result. */
const OLD_RUN = {
  uid: `${CHEN}:t_deploys`,
  by: names.chen,
  project: API,
  card: { ...card('faster deploys', {}), metric: 'seconds', baseline: 120, best: 95, steer: true },
};
const RESULTS = {
  live: [OLD_RUN, { ...OWN_RUN, uid: `${ME}:t_old`, card: { ...OWN_RUN.card, name: 'old run' } }],
  projects: PLACES,
  runs: [
    {
      uid: `${BEN}:t_flaky`,
      by: names.ben,
      team: API,
      name: 'flaky tests',
      state: 'done',
      metric: 'failures',
      baseline: 9,
      best: 2,
      experiments: 6,
      finished: ago(2 * DAY),
    },
  ],
};
const PROPOSAL = {
  id: 'g_proposal0000000001',
  body: {
    text: 'Close the database when a test ends',
    why: 'Three tests leave it open, and the next one waits for it.',
    check: command('pnpm test database'),
    from: 'agent' as const,
  },
  agent: 'claude-code',
  at: ago(5 * MINUTE),
  place: { id: API, name: 'api' },
  private: false,
};
const at = (one: Goal) => `#/board/${one.id}`;
const on = (view: object, runs: object = NO_RUNS) => ({
  'cloud/status': cloud,
  'goals/board': view,
  'team/view': runs,
});
const opens = (one: ReturnType<typeof page>, runs: object = NO_RUNS) => ({
  ...on(board(), runs),
  'goals/get': one,
});
/** Today with everything a board says there. */
const today = (needs: TodayItem[]): Record<string, unknown> => ({
  ...on(board()),
  today: {
    needs,
    running: [],
    since: {
      at: ago(DAY),
      summary: null,
      runs: [],
      findings: [],
      memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
    },
    start: null,
  } satisfies TodayFeed,
});
/** The items as the service makes them (apps/mypi/src/daemon/home.ts), without what only a route says. */
const needs = (goals: Goal[], news: string[] = []): TodayItem[] =>
  goalNeeds({ cards: board(goals).cards, me: ME, news }).map((need) => ({
    id: need.id,
    kind: 'goal',
    project: { name: PLACES.find((p) => p.id === need.goal.project)!.name },
    title: need.title,
    detail: need.detail,
    at: need.at,
    href: at(need.goal),
    actions: need.acts.map(({ act, label, confirm, done }) => ({
      label,
      route: act === 'seen' ? 'goals/follow' : 'goals/act',
      body: act === 'seen' ? { id: need.goal.id, on: false } : { id: need.goal.id, act },
      ...(confirm ? { confirm } : {}),
      done,
    })),
  }));
const proposed: TodayItem = {
  id: `goal:proposal:${PROPOSAL.id}`,
  kind: 'goal',
  project: { name: 'api' },
  title: `Claude Code proposes a goal: ${PROPOSAL.body.text}`,
  detail: `Done when pnpm test database passes. ${PROPOSAL.body.why}`,
  at: PROPOSAL.at,
  href: '#/board',
  words: PROPOSAL.body.text,
  actions: [
    {
      label: 'Put it on the board',
      route: 'goals/proposal',
      body: { id: PROPOSAL.id, put: true, text: PROPOSAL.body.text },
      confirm: 'Everyone in api sees it then.',
      done: 'It is on the board.',
    },
    {
      label: 'No',
      route: 'goals/proposal',
      body: { id: PROPOSAL.id, put: false },
      confirm: 'Drop it? Nobody else has seen it.',
      done: 'Dropped.',
    },
  ],
};
const FORM = '.board-form textarea';
/** The goal of the walk through PAGES, and the state its page is in there. */
export const GOAL = PAGE.id;
export const AT_GOAL = 'goal-at-work';
/** Made anew at each call, so what is "2 hours ago" is so when a page opens. */
export const boardStates = (): PageState[] => [
  {
    name: 'board',
    hash: '#/board',
    says: '4 at work, 2 to take',
    answers: on(board(ALL, { headsUp: [UP] }), { ...NO_RUNS, live: [OLD_RUN] }),
  },
  {
    // The picture of the design: nothing that came from an older computer.
    name: 'board-plain',
    hash: '#/board',
    says: '3 at work, 2 to take',
    answers: on(board(ALL, { headsUp: [UP] })),
  },
  {
    name: 'board-empty',
    hash: '#/board',
    says: 'Nobody works on a goal now.',
    answers: on(board([])),
  },
  {
    name: 'board-new',
    hash: '#/board',
    says: 'New goal',
    first: ['New goal'],
    then: 'Who looks',
    answers: on(board([IMPORTS])),
  },
  {
    name: 'board-refused',
    hash: '#/board',
    says: 'New goal',
    first: ['New goal', 'A command passes'],
    type: [FORM, 'Say why an import failed'],
    press: ['Someone looks at it', 'Put it on the board'],
    then: 'Your server cannot be reached now.',
    error: '/api/goals/add',
    answers: {
      ...on(board([IMPORTS])),
      'goals/add': refuse(
        'Your server cannot be reached now.',
        'Check your connection, then try again.',
      ),
    },
  },
  {
    name: 'board-asks',
    hash: '#/board',
    says: 'Heads-up:',
    first: [`Ask ${names.ben}`, 'Send'],
    then: `${names.ben}'s MyPi is not answering`,
    error: '/api/threads/ask',
    answers: {
      ...on(
        board(ALL, {
          headsUp: [
            UP,
            {
              ...UP,
              path: 'src/uploads/queue/retry-with-longer-waits.ts',
              user: CHEN,
              name: names.chen,
            },
          ],
        }),
      ),
      'threads/ask': refuse(
        `${names.ben}'s MyPi is not answering in this team yet. ${names.ben} turns it on with \`mypi team agent on\`.`,
      ),
    },
  },
  {
    name: 'board-proposed',
    hash: '#/board',
    says: 'Claude Code proposes a goal',
    answers: on(
      board([TESTS, UPLOADS, DRAFTS], {
        proposals: [
          PROPOSAL,
          { ...PROPOSAL, id: 'g_proposal0000000002', place: null },
          { ...PROPOSAL, id: 'g_proposal0000000003', private: true },
        ],
      }),
    ),
  },
  {
    name: 'board-switches',
    hash: '#/board',
    says: 'names of files that your agents are about to change',
    answers: {
      ...on(board([TESTS, UPLOADS, DRAFTS])),
      'files/state': {
        open: true,
        from: null,
        here: null,
        projects: [
          { id: 'p_api', name: 'api', yes: true, others: 2 },
          { id: 'p_web', name: 'web', yes: false, others: null },
        ],
      },
    },
  },
  {
    name: 'board-no-team',
    hash: '#/board',
    says: 'A board is for a team',
    answers: {
      'cloud/status': { ...cloud, board: false, workspaces: [], projects: [] },
      'goals/board': board([], { offered: false, places: [] }),
    },
  },
  {
    name: 'board-old-server',
    hash: '#/board',
    says: 'A board needs a newer version of your server.',
    answers: {
      'cloud/status': { ...cloud, board: false },
      'goals/board': board([], { offered: false, places: [] }),
    },
  },
  {
    name: 'board-no-project',
    hash: '#/board',
    says: 'Nothing is shared with your team yet',
    answers: on(board([], { places: [] })),
  },
  {
    name: 'board-older',
    hash: '#/board/older',
    says: 'A map on the start page',
    answers: on(board([...ALL, ASIDE])),
  },
  {
    name: 'board-results',
    hash: '#/board/results',
    says: 'flaky tests',
    answers: on(board(), RESULTS),
  },
  {
    name: 'goal-to-take',
    hash: at(TESTS),
    says: 'Take it and start',
    answers: opens(page(TESTS)),
  },
  {
    name: 'goal-without-sandbox',
    hash: at(IMPORTS),
    says: 'cannot isolate it',
    answers: opens(page(IMPORTS, [], { bare: true, tells: false }, true)),
  },
  {
    name: 'goal-check-it',
    hash: at(IMPORTS),
    says: 'in a fresh copy of your last commit',
    answers: opens(page({ ...IMPORTS, owner: ME, taken: ago(HOUR) }, [], {}, true)),
  },
  {
    name: 'goal-not-here',
    hash: at(IMPORTS),
    says: 'mypi board take',
    answers: opens(page(IMPORTS, [], { here: false }, true)),
  },
  {
    name: AT_GOAL,
    hash: at(PAGE),
    says: 'Load the fonts after the text',
    answers: opens(
      page(PAGE, [
        { at: ago(118 * MINUTE), what: 'run', who: null },
        { at: ago(70 * MINUTE), what: 'number', who: null, value: 389 },
        { at: ago(10 * MINUTE), what: 'number', who: null, value: 366 },
      ]),
      { ...NO_RUNS, live: [PAGE_RUN] },
    ),
  },
  {
    name: 'goal-mine-at-work',
    hash: at(OWN),
    says: 'Let teammates suggest directions',
    answers: opens(page(OWN, [{ at: ago(HOUR), what: 'run', who: null }], { task: 't_search' }), {
      ...NO_RUNS,
      live: [OWN_RUN],
    }),
  },
  {
    name: 'goal-run-ended',
    hash: at(INVOICES),
    says: 'The run ended.',
    answers: opens(
      page({ ...INVOICES, run: { uid: `${ME}:t_ended`, ended: true } }, [
        { at: ago(HOUR), what: 'run', who: null },
        { at: ago(20 * MINUTE), what: 'run-ended', who: null },
      ]),
    ),
  },
  {
    name: 'goal-offered',
    hash: at(OFFERED),
    says: 'offers you this goal',
    answers: opens(page(OFFERED, [{ at: ago(HOUR), what: 'offer', who: BEN, to: ME }])),
  },
  {
    name: 'goal-look',
    hash: at(LOOK),
    says: 'You are the one who looks at it.',
    answers: opens(page(LOOK, [{ at: ago(3 * HOUR), what: 'opened', who: null, pull: 221 }])),
  },
  {
    name: 'goal-checked',
    hash: at(DRAFTS),
    says: 'MyPi saw it pass in a session',
    first: ['Hand it over'],
    then: 'It stays yours until they take it.',
    answers: opens(
      page(DRAFTS, [
        { at: ago(4 * HOUR), what: 'passed', who: null },
        { at: ago(3 * HOUR), what: 'opened', who: null, pull: 214 },
      ]),
    ),
  },
  {
    name: 'goal-changed',
    hash: at(CHANGED),
    says: 'changed since it was checked',
    first: ['Done'],
    then: 'Say that it is done? Its check has not passed.',
    answers: opens(page(CHANGED, [{ at: ago(3 * HOUR), what: 'commit', who: null, pull: 219 }])),
  },
  { name: 'goal-done', hash: at(PRICES), says: 'merged', answers: opens(page(PRICES)) },
  {
    name: 'goal-aside',
    hash: at(ASIDE),
    says: 'Bring it back',
    answers: opens(page(ASIDE, [{ at: ago(DAY), what: 'aside', who: ME }])),
  },
  {
    name: 'goal-long',
    hash: at(LONG),
    says: 'Change it',
    answers: opens(page(LONG)),
  },
  {
    name: 'goal-edit',
    hash: at(LONG),
    says: 'Change it',
    first: ['Change it'],
    then: 'The command',
    answers: opens(page(LONG)),
  },
  {
    // Only a goal that MyPi found has a number, and what it has to come to can be changed.
    name: 'goal-edit-number',
    hash: at(TESTS),
    says: 'Change it',
    first: ['Change it'],
    then: 'What is measured',
    answers: opens(page({ ...TESTS, author: ME })),
  },
  {
    name: 'goal-gone',
    hash: '#/board/g_gone00000000000000',
    says: 'No such goal',
    error: '/api/goals/get',
    answers: {
      ...on(board()),
      'goals/get': refuse('No such goal, or it is in a project you are not in.'),
    },
  },
  {
    name: 'today-offered',
    hash: '#/',
    says: 'offers you a goal',
    answers: today(needs([OFFERED, LOOK])),
  },
  {
    name: 'today-goals',
    hash: '#/',
    says: 'Quiet for two weeks',
    first: ['Put it on the board'],
    then: 'Everyone in api sees it then.',
    answers: today([proposed, ...needs([QUIET, PRICES], [PRICES.id])]),
  },
];
