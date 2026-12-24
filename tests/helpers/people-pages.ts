// Every state of the pages of people, threads and Your MyPi (0.35), as canned answers of the background
// service: what `tests/e2e/pages.test.ts` opens at each width and in each scheme. The people and projects
// are made up. The answers have the types of the real ones, and tests/e2e/people-pages.test.ts goes the
// same ways with two real services.
import type {
  AnswerDone,
  ChatDetail,
  ChatView,
  MemoryStatus,
  MyPiAllowView,
  MyPiOpens,
  MyPiTeamView,
  MyPiView,
  PersonView,
  PlanView,
  RequestRun,
  RequestView,
  StartAnswer,
  ThreadDraft,
  ThreadItem,
  ThreadMessageView,
  ThreadPage,
  ThreadPeople,
  ThreadSource,
  TodayFeed,
  TodayItem,
} from '@mypi/shared';
import { refuse } from './chrome.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => Date.now() - ms;
export const ACME = { id: 't_acme', name: 'Acme' };
const BETA = { id: 't_beta', name: 'Beta Labs' };
const ANN = { id: 'u_ann', name: 'Ann' };
export const BEN = { id: 'u_ben', name: 'Ben' };
const CHEN = { id: 'u_chen', name: 'Chen' };
const DARA = { id: 'u_dara', name: 'Dara' };
const API = { key: 'github.com/acme/api', name: 'api' };
const WEB = { key: 'github.com/acme/web', name: 'web' };
const api = { ...API, scope: 'git:api' };
const web = { ...WEB, scope: 'git:web' };

/** Signed in, in one team or two. */
const cloud = (...teams: { id: string; name: string }[]) => ({
  server: 'https://mypi.example.com',
  name: 'MyPi Cloud',
  user: { name: 'Ann', email: 'ann@example.com' },
  state: 'ok',
  error: null,
  private: true,
  all: true,
  workspaces: teams.map((t) => ({ ...t, personal: false })),
  projects: [],
});
const IN_ACME = { 'cloud/status': cloud(ACME) };

const person = (who: { id: string; name: string }, on: boolean, work = true, you = false) => ({
  ...who,
  you,
  on,
  answers: on,
  work: on && work,
});
const people: ThreadPeople = {
  team: ACME,
  people: [
    person(ANN, true, true, true),
    person(BEN, true),
    person(CHEN, false),
    person(DARA, true, false),
  ],
};

// ─── Threads ────────────────────────────────────────────────────────────────────────────────────

const QUESTION = 'How often does the api retry an upload, and can I retry one after a day?';
const item = (patch: Partial<ThreadItem>): ThreadItem => ({
  id: 'th_example0000000001',
  kind: 'ask',
  state: 'answered',
  title: QUESTION,
  team: ACME,
  project: null,
  mine: true,
  with: BEN,
  created: ago(2 * HOUR),
  updated: ago(2 * HOUR),
  words: 'Answered.',
  needsYou: false,
  unread: false,
  sending: false,
  notSent: null,
  draft: null,
  ...patch,
});
let made = 0;
const said = (
  by: string,
  text: string,
  at: number,
  patch: Partial<ThreadMessageView> = {},
): ThreadMessageView => ({
  id: `tm_example${String(++made).padStart(10, '0')}`,
  mine: by === 'You' || by === 'Your MyPi',
  by,
  via: by.endsWith('MyPi') ? 'mypi' : 'person',
  text,
  sources: [],
  at,
  sending: false,
  canTakeBack: false,
  ...patch,
});
/** A thread Ann reads: she asked Ben. */
const asked = (patch: Partial<ThreadPage>): ThreadPage => ({
  ...item({}),
  messages: [said('You', QUESTION, ago(2 * HOUR))],
  quotes: [],
  keep: [],
  you: 'Ann',
  ...patch,
  draft: null,
});
/** A thread Ben reads: Ann asked him. */
const forBen = (patch: Partial<ThreadPage>): ThreadPage => ({
  ...item({
    mine: false,
    with: ANN,
    state: 'passed',
    words: 'Waiting for you.',
    needsYou: true,
    updated: ago(6 * MINUTE),
    created: ago(6 * MINUTE),
  }),
  messages: [said('Ann', QUESTION, ago(6 * MINUTE))],
  quotes: [],
  draft: null,
  keep: [API],
  you: 'Ben',
  ...patch,
});
const RETRY = 'Uploads are tried 5 times, with longer waits, for up to 6 hours.';
const NOTE: ThreadSource = {
  kind: 'note',
  uid: 'n_retry',
  project: 'api',
  text: RETRY,
  at: Date.UTC(2026, 10, 12),
};
const ANSWER =
  'An upload is tried 5 times, with longer waits, for up to 6 hours. After that it is marked failed, and nothing tries it again by itself. After a day, send the file again: the old upload is gone.';
const CODE = `const waits = [1, 5, 30, 120, 200];
for (const wait of waits) {
  if (await tryUpload(file)) return;
  await sleep(wait * 60_000);
}
await markFailed(file);`;
const LONG = `An upload is tried 5 times. The waits between the tries are 1, 5, 30, 120 and 200 minutes, so the last try is about 6 hours after the first one:

${CODE}

After that it is marked failed and stays so. Nothing tries it again by itself, and the button in the admin page only shows it. To retry one after a day, send the file again with the same name. The old upload was removed by then, so nothing is overwritten and nobody has to clean up. If you see many failed ones at once, look at the storage page first: last spring they all failed because the disk was full, and retrying made it worse.`;
const used = (
  id: number,
  text: string,
  patch: Partial<ThreadDraft['used'][number]> = {},
): ThreadDraft['used'][number] => ({
  kind: 'note',
  id,
  text,
  project: 'api',
  at: Date.UTC(2026, 10, 12),
  private: false,
  cited: true,
  ...patch,
});
const draft = (patch: Partial<ThreadDraft> = {}): ThreadPage['draft'] => ({
  state: 'ready',
  text: 'An upload is tried 5 times over about 6 hours, then marked failed. After a day, send the file again: the old upload is gone by then.',
  at: ago(4 * MINUTE),
  used: [
    used(1, RETRY),
    used(2, 'Failed uploads are removed after 12 hours.'),
    used(3, 'The upload queue moved to its own process in October.', { cited: false }),
  ],
  page: false,
  files: [],
  project: API,
  copied: [],
  private: false,
  names: [NOTE],
  keepIn: API,
  ...patch,
});
const privateDraft = draft({
  text: LONG,
  used: [
    used(1, RETRY),
    used(4, 'Last spring every upload failed because the disk was full. I fixed it at night.', {
      private: true,
      at: Date.UTC(2026, 4, 3),
    }),
    used(5, 'Uploads: chose five tries, so a short outage of the storage is never seen.', {
      kind: 'summary',
      private: true,
      at: Date.UTC(2026, 9, 28),
    }),
  ],
  page: true,
  files: ['src/uploads.ts'],
  copied: [{ path: 'src/uploads.ts', text: CODE }],
  private: true,
  names: [NOTE],
});
const thread = (page: ThreadPage) => ({
  ...IN_ACME,
  'threads/get': page,
  'threads/seen': { ok: true },
});

// ─── A request for work, and its plan ───────────────────────────────────────────────────────────

const WANTED =
  'Add a “retry” button to the failed uploads.\n\nIt can be plain. The web page only needs POST /uploads/:id/retry.';
const TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../../../src/uploads/routes.js';

test('a failed upload can be tried again', async () => {
  const answer = await route('POST', '/uploads/42/retry');
  assert.equal(answer.status, 202);
  assert.equal(answer.body.state, 'waiting');
});
`;
const plan = (patch: Partial<PlanView> = {}): PlanView => ({
  goal: 'A failed upload can be sent again with `POST /uploads/:id/retry`. It goes back into the queue as if it were new, and the answer says that it waits. An upload that did not fail is refused with 409, and nothing else changes.',
  title: '',
  check: 'node --test .mypi/research/request-4f1c9a/retry.test.js',
  test: { name: 'retry.test.js', text: TEST },
  files: ['src/uploads/**', 'test/uploads.test.js'],
  tests: 'npm test',
  condition: '',
  network: false,
  pr: false,
  at: ago(4 * MINUTE),
  print: 'a1b2c3',
  project: API,
  base: { branch: 'main', commit: '5e1c0a7d9b', at: ago(3 * HOUR) },
  why: 'The queue has a function that puts an upload back, and no route calls it. The new route only has to check the state and call it.',
  unsure: '',
  trial: {
    state: 'fails',
    text: 'It fails today, as it should.',
    tail: '✖ a failed upload can be tried again\n  AssertionError: 404 !== 202',
  },
  stops: null,
  marks: [],
  repeatsRequest: false,
  keeps: [],
  used: [used(1, RETRY)],
  read: ['src/uploads/routes.js', 'src/uploads/queue.js', 'test/uploads.test.js'],
  ...patch,
});
const view = (patch: Partial<RequestView> = {}, of: Partial<PlanView> = {}): RequestView => ({
  state: 'ready',
  plan: plan(of),
  why: null,
  run: null,
  standards: ['Every change to an order has a test', 'No new package for one function'],
  limits: { attempts: 3, minutes: 30, attemptMinutes: 10 },
  sandbox: true,
  opinion: 'Codex',
  projects: [API],
  ...patch,
});
/** The thread of Ann's request as Ben reads it, with what his computer has of it. */
const wanted = (
  request: RequestView,
  patch: Partial<ThreadPage> = {},
  more: Record<string, unknown> = {},
) => ({
  ...thread(
    forBen({
      kind: 'work',
      title: 'Add a “retry” button to the failed uploads.',
      messages: [said('Ann', WANTED, ago(6 * MINUTE))],
      ...patch,
    }),
  ),
  'threads/plan': request,
  ...more,
});
const PASSES: Partial<PlanView> = {
  check: 'npm test',
  test: null,
  trial: {
    state: 'passes',
    text: 'It passes already, so it cannot say when the work is done.',
    tail: '✔ 42 tests passed',
  },
  stops: 'Change the check first. It passes already, so it cannot say when the work is done.',
};
const run = (
  line: string,
  ended: boolean,
  passed = false,
  pull: RequestRun['pull'] = null,
): RequestRun => ({ id: 'run-1', name: 'request-4f1c9a', line, ended, passed, pull });
const PULL = 'https://github.com/acme/api/pull/482';
const OFFER: StartAnswer = {
  started: false,
  offer: {
    branch: 'main',
    commit: '5e1c0a7d9b',
    at: Date.UTC(2026, 11, 3),
    why: 'The project’s remote could not be reached.',
  },
};

// ─── Your MyPi ──────────────────────────────────────────────────────────────────────────────────

const MY_PAGE = `I own
- The api: uploads, orders and the public routes
- Who is on call, from Monday to Wednesday

Now
- Moving the order history to its own table

How I answer
- Short, with the file or the command that shows it
- If I am not sure, I say so

My standards
- Every change to an order has a test
- No new package for one function

Bring to me
- Anything about prices
- A change that needs a new column`;
const project = (
  p: { key: string; name: string },
  use: MyPiTeamView['projects'][number]['use'],
  chosen = true,
) => ({ ...p, use, chosen });
const BOOK = { key: 'handbook:t_acme', name: 'Acme handbook' };
const NOTES = { key: 'github.com/ben/notes', name: 'notes' };
const allow = (patch: Partial<MyPiAllowView> = {}): MyPiAllowView => ({
  person: DARA.id,
  name: 'Dara',
  project: API.key,
  projectName: 'api',
  notes: true,
  about: false,
  holds: true,
  at: ago(3 * DAY),
  ...patch,
});
const acme = (patch: Partial<MyPiTeamView> = {}): MyPiTeamView => ({
  ...ACME,
  slug: 'acme',
  on: true,
  answers: true,
  code: true,
  work: true,
  projects: [project(BOOK, 'team'), project(API, 'people', false), project(WEB, 'ask')],
  allow: [allow()],
  people: [ANN, CHEN, DARA],
  ...patch,
});
const READY = {
  ok: true,
  lines: [
    { ok: true, text: 'Your page and rules are here.' },
    { ok: true, text: 'It answers with openai/gpt-6.1-sol.' },
    { ok: true, text: 'The server reaches it at once.' },
  ],
};
const wrong = (text: string, fix: string) => ({
  ok: false,
  lines: [READY.lines[0]!, { ok: false, text, fix }, READY.lines[2]!],
});
const CLOCK = {
  text: 'The clock of this computer is ahead, so your last change of the rules waits here.',
  fix: 'Set the clock right. Then the change goes by itself.',
};
const mypi = (patch: Partial<MyPiView> = {}): MyPiView => ({
  page: { text: MY_PAGE, at: ago(2 * DAY) },
  synced: true,
  stamp: 1,
  teams: [acme()],
  own: [project(NOTES, 'ask', false)],
  ready: READY,
  atLogin: true,
  ...patch,
});
const OFF = acme({ on: false, allow: [] });
const note = (id: number, text: string, days: number) => ({
  id,
  type: 'fact' as const,
  text,
  created: ago(days * DAY),
});
const OPENS: MyPiOpens = {
  notes: [
    note(11, 'The storage key is changed by hand in March and September.', 3),
    note(12, 'I tried to send uploads in parts. It was slower for files under 20 MB.', 9),
    note(13, 'The old order export still runs on Sundays. Nobody reads it, I think.', 16),
    note(14, 'Order 0 is the test order. Never delete it.', 30),
    note(15, 'The queue stops when a file name has a slash in it.', 41),
    note(16, 'Ask the storage people before a file grows over 5 GB.', 55),
    note(17, 'The first try is not counted in the log, so it reads as 4 tries.', 70),
  ],
  summaries: [
    {
      id: 21,
      at: ago(5 * DAY),
      goal: 'Find why uploads fail at night',
      summary:
        'The backup fills the disk at 02:00. Uploads fail until it is done, about 20 minutes.',
      decisions: ['Move the backup to its own disk'],
      openThreads: ['Who pays for the disk?'],
      nextStep: 'Ask Dara about the disk',
    },
    {
      id: 22,
      at: ago(12 * DAY),
      goal: 'Make the order list faster',
      summary: 'An index on the customer made it 4 times faster.',
      decisions: [],
      openThreads: [],
      nextStep: null,
    },
  ],
  about: [],
  personal: 2,
  shared: 14,
};
const opened = (uid: string, title: string, at: number): TodayItem => ({
  ...{ id: `opened:${uid}`, kind: 'opened', here: true, project: api, title, at },
  detail: 'It was set on another computer.',
  href: '#/you/agent/projects',
  actions: [
    { label: 'Dismiss', route: 'team/agent/opened', body: { dismiss: uid }, done: 'Dismissed.' },
  ],
});
const OPENED = [
  opened('u_ann:allow:1', 'Chen gets more from api now.', ago(2 * MINUTE)),
  opened('u_ann:project:2', 'Anyone in Acme gets answers from api now.', ago(3 * HOUR)),
];
const DID: AnswerDone[] = [
  {
    thread: 'th_example0000000001',
    message: 'tm_did1',
    asker: ANN,
    team: ACME,
    question: QUESTION,
    answer: ANSWER,
    at: ago(2 * HOUR),
    used: [{ ...used(1, RETRY) }, { kind: 'page' }],
  },
  {
    thread: 'th_example0000000002',
    message: 'tm_did2',
    asker: DARA,
    team: ACME,
    question: 'Which file names break the queue?',
    answer: 'One with a slash in it. The queue stops there until someone removes the file.',
    at: ago(26 * HOUR),
    used: [
      {
        ...used(15, 'The queue stops when a file name has a slash in it.'),
        private: true,
        at: ago(41 * DAY),
      },
    ],
  },
  {
    thread: 'th_example0000000003',
    message: 'tm_did3',
    asker: CHEN,
    team: ACME,
    question: 'Where are the public routes listed?',
    answer: 'In docs/routes.md, made by `npm run routes`.',
    at: ago(5 * DAY),
    used: null,
  },
];

// ─── A teammate ─────────────────────────────────────────────────────────────────────────────────

const ben = (patch: Partial<PersonView> = {}): PersonView => ({
  ...BEN,
  you: false,
  teams: [{ team: ACME, on: true, answers: true, work: true, projects: [api] }],
  shared: [
    { id: 1, type: 'fact', text: RETRY, at: ago(39 * DAY), project: api },
    {
      id: 2,
      type: 'convention',
      text: 'Every change to an order has a test.',
      at: ago(45 * DAY),
      project: api,
    },
    {
      id: 3,
      type: 'command',
      text: 'Run `npm run routes` after you change a route.',
      at: ago(60 * DAY),
      project: api,
    },
  ],
  more: true,
  areas: [
    {
      path: 'docs/routes.md',
      project: api,
      rule: false,
      note: 4,
      text: 'The list of routes in docs/routes.md is made by a script.',
    },
    {
      path: 'src/orders/**',
      project: api,
      rule: true,
      note: 2,
      text: 'Every change to an order has a test.',
    },
  ],
  ...patch,
});
const withBen = [
  item({ id: 'th_a', unread: true, updated: ago(3 * MINUTE), project: API }),
  item({
    id: 'th_b',
    kind: 'work',
    state: 'passed',
    title: 'Add a “retry” button to the failed uploads',
    updated: ago(20 * HOUR),
    project: API,
  }),
  item({
    id: 'th_c',
    title: 'Does the api send a mail when an order changes?',
    updated: ago(6 * DAY),
  }),
  item({
    id: 'th_d',
    mine: false,
    draft: 'ready',
    title: 'Which colours does the header use?',
    updated: ago(8 * DAY),
  }),
];

// ─── Today ──────────────────────────────────────────────────────────────────────────────────────

const todayItem = (patch: Partial<TodayItem> & Pick<TodayItem, 'id' | 'kind' | 'title'>) =>
  ({ at: ago(5 * MINUTE), href: '#/threads/th_a', actions: [], ...patch }) as TodayItem;
const TODAY: TodayFeed = {
  needs: [
    todayItem({
      id: 'ask:th_a',
      kind: 'ask',
      project: { name: 'api' },
      title: `Ann asks: ${QUESTION}`,
      detail:
        'Only you see this draft: An upload is tried 5 times over about 6 hours, then marked failed. After a day, send the file again: the old upload is gone by then.',
      actions: [
        {
          label: 'Send',
          route: 'threads/send',
          body: { id: 'th_a' },
          confirm: 'Send this draft to Ann as your answer?',
        },
        {
          label: 'Drop',
          route: 'threads/drop',
          body: { id: 'th_a' },
          confirm: 'Drop this draft? The question stays.',
        },
      ],
    }),
    todayItem({
      id: 'ask:th_d',
      kind: 'ask',
      title: 'Dara asks: Who may read the backups?',
      detail: 'Your MyPi wrote a draft. Open it to see what it used.',
      at: ago(40 * MINUTE),
      actions: [{ label: 'Drop', route: 'threads/drop', body: { id: 'th_d' }, confirm: 'Drop?' }],
    }),
    // A second look at an answer that went by itself (STEP3 A3b): that there is more, and none of it.
    todayItem({
      id: 'look:th_e',
      kind: 'ask',
      title: 'Your MyPi answered Ann. You may want to add something.',
      detail: `Ann asked: ${QUESTION}`,
      at: ago(50 * MINUTE),
      actions: [
        {
          label: 'Drop',
          route: 'threads/drop',
          body: { id: 'th_e' },
          confirm: 'Drop this? The answer stays as it is.',
        },
      ],
    }),
    todayItem({
      id: 'answer:th_b',
      kind: 'answer',
      title: 'Chen answered: Where do I change the colour of a button?',
      detail: 'In web/theme/colours.css. Each colour is named for what it is used for.',
      at: ago(2 * HOUR),
      actions: [{ label: 'Dismiss', route: 'threads/seen', body: { id: 'th_b' } }],
    }),
  ],
  running: [],
  since: {
    at: ago(DAY),
    summary: null,
    runs: [],
    findings: [],
    memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
  },
  start: null,
};

// ─── Models that were refused, and Ask MyPi ─────────────────────────────────────────────────────

const STATUS: MemoryStatus = {
  command: 'mypi',
  context: 'Personal',
  vault: '~/MyPi/Personal',
  items: { active: 312, pinned: 4, retired: 20, superseded: 11 },
  episodes: 90,
  sessions: 120,
  archived: 5400,
  extraction: {
    enabled: true,
    model: 'openai/gpt-6.1-sol',
    callsToday: 3,
    dailyLimit: 50,
    pending: 2,
  },
  embeddings: 'on',
  lastRecall: null,
  troubles: [
    {
      agent: 'pi',
      ref: 'openai',
      kind: 'login',
      at: ago(2 * HOUR),
      text: "openai refused Pi's sign-in.",
      fix: 'Start `mypi` and type /login to sign in again.',
    },
    {
      agent: 'codex',
      ref: 'codex/default',
      kind: 'model',
      at: ago(DAY),
      text: "Your account may not use Codex's default model.",
      fix: 'Change `model` in ~/.codex/config.toml to one your account has.',
    },
  ],
};
/** A chat in which Ask MyPi wrote a question for Ben, and what the click answers. */
export const ASKING = {
  question: `${QUESTION}\nI need it for the upload page.`,
  answers: () => {
    const chat: ChatView = {
      id: 'c_1',
      scope: 'global',
      ref: null,
      title: 'Ask Ben about uploads',
      state: 'idle',
      turns: 1,
      tokensIn: 1200,
      tokensOut: 90,
      created: ago(MINUTE),
      updated: ago(MINUTE),
    };
    const detail: ChatDetail = {
      chat,
      messages: [
        { at: ago(MINUTE), turn: 1, role: 'user', text: 'Ask Ben how often uploads are retried' },
        {
          at: ago(MINUTE),
          turn: 1,
          role: 'assistant',
          text: 'I wrote the question for Ben. It goes when you press Ask.',
        },
      ],
      actions: [
        {
          id: 1,
          chat: 'c_1',
          turn: 1,
          at: ago(MINUTE),
          kind: 'team.ask',
          summary: "Ask Ben's MyPi about api",
          status: 'proposed',
          undoable: false,
          detail: ASKING.question,
        },
      ],
      live: null,
      queued: 0,
    };
    return {
      ...thread(asked({ state: 'passed' })),
      'threads/people': { teams: [people] },
      'threads/list': { threads: [] },
      'chat/list': { chats: [chat] },
      'chat/get': detail,
      'chat/decide': { action: detail.actions[0], task: null, thread: 'th_example0000000001' },
    };
  },
};

export interface PeopleState {
  name: string;
  hash: string;
  answers: Record<string, unknown>;
  /** What the page says once it shows this state. */
  says: string;
  /** Pressed before anything is typed, by their words. */
  first?: string[];
  /** Typed first: into the field this selector finds. */
  type?: [field: string, text: string];
  /** Pressed in turn, by their words, to come to the state; then it must say `then`. */
  press?: string[];
  then?: string;
  /** An error the browser logs in this state: the service refused something. */
  error?: string;
}
const T = '#/threads/th_example0000000001';
const NO_THREADS = 'This server does not have threads yet.';
/** Made anew at each call, so what is "8 seconds ago" is so when a page opens. */
/** Ben's MyPi answered Ann, and a second look found a private note that changes the answer (STEP3 A3b). */
const secondLook = (): Omit<PeopleState, 'name'> => ({
  hash: T,
  says: 'You may want to add:',
  answers: thread(
    forBen({
      state: 'answered',
      needsYou: false,
      words: 'Answered.',
      messages: [
        said('Ann', QUESTION, ago(2 * HOUR)),
        said('Your MyPi', ANSWER, ago(2 * HOUR - MINUTE), { canTakeBack: true, sources: [NOTE] }),
      ],
      draft: draft({
        text: 'The waits change next month: it will be 8 tries over 2 days.',
        used: [
          used(6, 'From January uploads are tried 8 times over 2 days. Not announced yet.', {
            private: true,
          }),
          used(7, 'Goal: Clean up failed uploads | Moved the clean-up to a nightly job.', {
            kind: 'summary',
            private: true,
            cited: false,
          }),
        ],
        page: false,
        files: [],
        private: true,
        names: [],
      }),
    }),
  ),
});
export const peopleStates = (): PeopleState[] => [
  {
    name: 'people',
    hash: '#/people',
    says: 'You: Your MyPi',
    answers: {
      ...IN_ACME,
      'threads/people': { teams: [people] },
      'threads/list': {
        threads: [
          item({
            id: 'th_n',
            mine: false,
            needsYou: true,
            draft: 'ready',
            with: DARA,
            state: 'passed',
            title: 'Who may read the backups?',
            updated: ago(40 * MINUTE),
          }),
          ...withBen.slice(0, 2),
        ],
      },
    },
  },
  {
    name: 'people-two-teams',
    hash: '#/people',
    says: 'Beta Labs',
    answers: {
      'cloud/status': cloud(ACME, BETA),
      'threads/people': {
        teams: [people, { team: BETA, people: [person(ANN, false, true, true)] }],
      },
      'threads/list': { threads: [] },
    },
  },
  {
    name: 'people-no-team',
    hash: '#/people',
    says: 'You are not in a team yet.',
    answers: { 'cloud/status': cloud() },
  },
  {
    name: 'people-old-server',
    hash: '#/people',
    says: NO_THREADS,
    error: '/api/threads/people',
    answers: {
      ...IN_ACME,
      'threads/people': refuse(NO_THREADS, 'Ask the people who run it to update it.'),
      'threads/list': { threads: [] },
    },
  },
  {
    name: 'person',
    hash: `#/people/${BEN.id}`,
    says: 'Areas Ben knows',
    answers: { ...IN_ACME, 'team/person': ben(), 'threads/list': { threads: withBen } },
  },
  {
    name: 'person-typed',
    hash: `#/people/${BEN.id}`,
    says: 'Areas Ben knows',
    type: ['.ask-box textarea', QUESTION],
    then: 'When you request work, Ben decides before anything starts.',
    answers: { ...IN_ACME, 'team/person': ben(), 'threads/list': { threads: withBen } },
  },
  {
    name: 'person-refused',
    hash: `#/people/${BEN.id}`,
    says: 'Areas Ben knows',
    type: ['.ask-box textarea', QUESTION],
    press: ['Ask'],
    // The command in it is shown as code.
    then: "Ben's MyPi is not answering in this team yet. Ben turns it on with mypi team agent on.",
    error: '/api/threads/ask',
    answers: {
      ...IN_ACME,
      'team/person': ben(),
      'threads/list': { threads: withBen },
      'threads/ask': refuse(
        "Ben's MyPi is not answering in this team yet. Ben turns it on with `mypi team agent on`.",
      ),
    },
  },
  {
    name: 'person-no-project',
    hash: `#/people/${BEN.id}`,
    says: 'You and Ben are in no project together.',
    answers: {
      ...IN_ACME,
      'team/person': ben({
        teams: [{ team: ACME, on: true, answers: true, work: true, projects: [] }],
        shared: [],
        more: false,
        areas: [],
      }),
      'threads/list': { threads: [] },
    },
  },
  {
    name: 'person-not-answering',
    hash: `#/people/${CHEN.id}`,
    says: "Chen's MyPi is not answering yet.",
    answers: {
      ...IN_ACME,
      'team/person': ben({
        ...CHEN,
        teams: [{ team: ACME, on: false, answers: false, work: false, projects: [web] }],
        shared: [
          {
            id: 5,
            type: 'fact',
            text: 'Each colour is named for what it is used for.',
            at: ago(20 * DAY),
            project: web,
          },
        ],
        more: false,
        areas: [],
      }),
      'threads/list': { threads: [] },
    },
  },
  {
    name: 'thread-asking',
    hash: T,
    says: "Asking Ben's MyPi…",
    answers: thread(
      asked({
        state: 'waiting',
        created: ago(8000),
        updated: Date.now() + HOUR,
        messages: [said('You', QUESTION, ago(8000))],
      }),
    ),
  },
  {
    name: 'thread-answered',
    hash: T,
    says: "One of Ben's own notes",
    answers: thread(
      asked({
        project: API,
        messages: [
          said('You', QUESTION, ago(2 * HOUR)),
          said("Ben's MyPi", ANSWER, ago(2 * HOUR - MINUTE), {
            sources: [NOTE, { kind: 'own' }, { kind: 'page' }],
          }),
        ],
      }),
    ),
  },
  {
    name: 'thread-passed',
    hash: T,
    says: "I've passed this to Ben.",
    answers: thread(asked({ state: 'passed' })),
  },
  {
    name: 'thread-person-answered',
    hash: T,
    says: 'The file src/uploads.ts',
    answers: thread(
      asked({
        messages: [
          said('You', QUESTION, ago(5 * HOUR)),
          said(
            'Ben',
            'Five times over 6 hours, see src/uploads.ts. After a day just send the file again.',
            ago(3 * HOUR),
            { sources: [NOTE, { kind: 'file', path: 'src/uploads.ts' }] },
          ),
          said('You', 'Thanks! Is there a page that lists the failed ones?', ago(2 * HOUR), {
            canTakeBack: true,
          }),
          said("Ben's MyPi", 'Yes: the storage page in the admin area.', ago(2 * HOUR - MINUTE), {
            sources: [{ kind: 'page' }],
          }),
        ],
      }),
    ),
  },
  {
    name: 'thread-waiting-computer',
    hash: T,
    says: 'Ben wrote these, which may answer it',
    answers: thread(
      asked({
        state: 'waiting',
        created: ago(5 * MINUTE),
        updated: ago(5 * MINUTE),
        messages: [said('You', QUESTION, ago(5 * MINUTE))],
        quotes: [
          { id: 1, text: RETRY, project: 'api', at: Date.UTC(2026, 10, 12) },
          {
            id: 2,
            text: 'Failed uploads are removed after 12 hours.',
            project: 'api',
            at: Date.UTC(2026, 9, 2),
          },
        ],
      }),
    ),
  },
  {
    name: 'thread-not-sent',
    hash: T,
    says: 'Not sent.',
    answers: thread(
      asked({
        notSent: {
          text: 'And who can see that page?',
          why: "Ben's MyPi is not answering in this team now.",
          at: ago(MINUTE),
          whole: false,
        },
      }),
    ),
  },
  {
    name: 'thread-never-sent',
    hash: T,
    says: 'Not sent.',
    answers: thread(
      asked({
        state: 'waiting',
        notSent: {
          text: QUESTION,
          why: 'You started many threads in a short time. Wait a while, then try again.',
          at: ago(MINUTE),
          whole: true,
        },
      }),
    ),
  },
  {
    name: 'thread-asked-for-work',
    hash: T,
    says: "I've passed this to Ben.",
    answers: thread(
      asked({
        kind: 'work',
        state: 'passed',
        project: API,
        messages: [
          said(
            'You',
            'Add a “retry” button to the failed uploads.\n\nIt can be plain. The web page only needs POST /uploads/:id/retry.',
            ago(HOUR),
          ),
        ],
      }),
    ),
  },
  {
    name: 'thread-delete',
    hash: T,
    says: 'Delete thread',
    press: ['Delete thread'],
    then: 'Delete this thread for you and Ben? It cannot be undone.',
    answers: thread(asked({ state: 'passed' })),
  },
  {
    name: 'draft',
    hash: T,
    says: 'Only you see this',
    answers: thread(forBen({ draft: draft(), project: API })),
  },
  {
    name: 'draft-private',
    hash: T,
    says: 'lines copied from',
    answers: thread(forBen({ draft: privateDraft })),
  },
  {
    name: 'draft-private-kept',
    hash: T,
    says: 'Only you see this',
    press: ['Keep this for the project api'],
    then: 'Everyone in the project will read what you keep.',
    answers: thread(forBen({ draft: privateDraft })),
  },
  { ...secondLook(), name: 'draft-second-look' },
  {
    ...secondLook(),
    name: 'draft-second-look-drop',
    press: ['Drop'],
    then: 'Drop this? The answer stays as it is.',
  },
  {
    name: 'draft-drop',
    hash: T,
    says: 'Only you see this',
    press: ['Drop'],
    then: 'Drop this draft? The question stays.',
    answers: thread(forBen({ draft: draft() })),
  },
  {
    name: 'draft-writing',
    hash: T,
    says: 'Your MyPi is writing a draft.',
    answers: thread(forBen({ draft: { state: 'writing' } })),
  },
  {
    name: 'thread-no-draft',
    hash: T,
    says: 'Your answer',
    answers: thread(forBen({})),
  },
  {
    name: 'thread-own-words',
    hash: T,
    says: 'Your answer',
    type: ['#own-words', 'Five times over about 6 hours. After a day, send the file again.'],
    then: 'Keep this for the project api',
    answers: thread(forBen({ project: API })),
  },
  {
    name: 'request-plan-writing',
    hash: T,
    says: 'Your MyPi is writing a plan.',
    answers: wanted(view({ state: 'writing', plan: null })),
  },
  {
    name: 'request-plan',
    hash: T,
    says: 'It fails today, as it should.',
    answers: wanted(view()),
  },
  {
    name: 'request-plan-asks',
    hash: T,
    says: 'Decide first:',
    answers: wanted(
      view(
        {},
        {
          goal: 'A failed upload can be sent again until the storage moves in March. The web page only needs POST /uploads/:id/retry.',
          unsure: 'The storage moves in March. Is it worth a route now, or after the move?',
          repeatsRequest: true,
          stops:
            'Say it in your own words first. The plan has a sentence of Ann’s request in it, and others will read it.',
          marks: [
            {
              part: 'goal',
              source: used(6, 'The storage moves to another company in March.', { private: true }),
            },
          ],
          used: [
            used(1, RETRY),
            used(6, 'The storage moves to another company in March.', { private: true }),
          ],
          check: 'node --test test/uploads.test.js',
          test: null,
          keeps: ['test/uploads.test.js'],
          files: ['src/uploads/**'],
          condition: 'Do not touch the queue itself: only call what is there.',
          pr: true,
        },
      ),
    ),
  },
  {
    name: 'request-plan-check-passes',
    hash: T,
    says: 'It passes already',
    answers: wanted(view({}, PASSES)),
  },
  {
    name: 'request-plan-no-sandbox',
    hash: T,
    says: 'This computer cannot isolate the work.',
    answers: wanted(
      view(
        { sandbox: false, opinion: null },
        { trial: { state: 'later', text: 'It is tried when you press Start.', tail: '' } },
      ),
    ),
  },
  {
    name: 'request-plan-change',
    hash: T,
    says: 'It fails today, as it should.',
    press: ['Change'],
    then: 'Back to the text',
    answers: wanted(view()),
  },
  {
    name: 'request-plan-condition',
    hash: T,
    says: 'It fails today, as it should.',
    press: ['Add a condition'],
    then: 'Neither is in a commit',
    answers: wanted(view()),
  },
  {
    name: 'request-plan-changed',
    hash: T,
    says: 'It fails today, as it should.',
    first: ['Change'],
    type: [
      '.plan .plan-part textarea',
      'A failed upload can be sent again with `POST /uploads/:id/retry`, by its own person only.',
    ],
    then: 'Save your changes first.',
    answers: wanted(view()),
  },
  {
    name: 'request-plan-offer',
    hash: T,
    says: 'It fails today, as it should.',
    press: ['Start'],
    then: 'Start from that one',
    answers: wanted(view(), {}, { 'threads/start': OFFER }),
  },
  {
    name: 'request-plan-refused',
    hash: T,
    says: 'It fails today, as it should.',
    press: ['Start'],
    then: 'The plan changed since you read it',
    error: '/api/threads/start',
    answers: wanted(
      view(),
      {},
      {
        'threads/start': refuse(
          'The plan changed since you read it, so nothing started.',
          'Read it again, then start it.',
        ),
      },
    ),
  },
  {
    name: 'request-starting',
    hash: T,
    says: 'Starting: MyPi fetches the project',
    answers: wanted(view({ state: 'starting' })),
  },
  {
    name: 'request-not-now',
    hash: T,
    says: 'It fails today, as it should.',
    press: ['Not now'],
    then: 'Say not now',
    answers: wanted(view()),
  },
  {
    name: 'request-no-plan',
    hash: T,
    says: 'No plan yet',
    answers: wanted(
      view({
        state: 'none',
        plan: null,
        why: 'No folder of the project it is about is on this computer. Choose a project below, or answer yourself.',
        projects: [API, WEB],
      }),
    ),
  },
  {
    name: 'request-own-plan',
    hash: T,
    says: 'No plan yet',
    press: ['Write one yourself'],
    then: 'Save the plan first.',
    answers: wanted(
      view({
        state: 'none',
        plan: null,
        why: 'No model can run here, so there is no plan. Write one yourself, or answer.',
      }),
    ),
  },
  {
    name: 'request-working',
    hash: T,
    says: 'The work goes on',
    answers: wanted(
      view({
        state: 'started',
        run: run('The work goes on: 1 of 3 attempts are done.', false),
      }),
      { state: 'working', needsYou: false, words: 'Your MyPi is working on it.' },
    ),
  },
  {
    name: 'request-checked',
    hash: T,
    says: 'The check passed 3 of 3 times.',
    answers: wanted(
      view({ run: run('The check passed 3 of 3 times. A second opinion agrees.', true, true) }),
      { state: 'checked', needsYou: false, words: 'The work passed its check.' },
    ),
  },
  {
    name: 'request-checked-no-test',
    hash: T,
    says: 'The change brings no test.',
    answers: wanted(
      view({ run: run('The check passed 3 of 3 times.', true, true, { noTest: true }) }),
      { state: 'checked', needsYou: false, words: 'The work passed its check.' },
    ),
  },
  {
    name: 'request-checked-push-failed',
    hash: T,
    says: 'You may not push to this repository',
    answers: wanted(
      view({
        run: run('The check passed 3 of 3 times. A second opinion agrees.', true, true, {
          problem: {
            text: 'You may not push to this repository, so nothing was pushed.',
            fix: 'Ask for write access to it, then try again.',
            at: ago(MINUTE),
          },
        }),
      }),
      { state: 'checked', needsYou: false, words: 'The work passed its check.' },
    ),
  },
  {
    // The pull request is open, and the server did not take its address.
    name: 'request-checked-unheard',
    hash: T,
    says: 'Ann has not heard of it yet',
    answers: wanted(
      view({
        run: run('The check passed 3 of 3 times. A second opinion agrees.', true, true, {
          ...{ url: PULL, number: 482, at: ago(MINUTE) },
          unheard: {
            text: 'Ann has not heard of it yet: your MyPi is off in Acme.',
            fix: 'Turn it on again, and MyPi tells them.',
          },
        }),
      }),
      { state: 'checked', needsYou: false, words: 'The work passed its check.' },
    ),
  },
  {
    name: 'request-proposed',
    hash: T,
    says: 'github.com/acme/api #482',
    answers: wanted(
      view({
        run: run('The check passed 3 of 3 times. A second opinion agrees.', true, true, {
          ...{ url: PULL, number: 482, at: ago(MINUTE) },
        }),
      }),
      {
        ...{ state: 'proposed', needsYou: false, words: 'The pull request is open.' },
        messages: [
          said('Ann', WANTED, ago(2 * HOUR)),
          said('Your MyPi', `The pull request is open: ${PULL}`, ago(MINUTE)),
        ],
      },
    ),
  },
  {
    name: 'request-again',
    hash: T,
    says: 'None of 3 attempts passed the check.',
    press: ['The plan, to start it again'],
    then: 'Start again',
    answers: wanted(view({ run: run('None of 3 attempts passed the check.', true) }), {
      state: 'failed',
      needsYou: false,
      words: 'The work did not pass its check.',
    }),
  },
  {
    name: 'request-failed',
    hash: T,
    says: 'None of 3 attempts passed the check.',
    answers: wanted(view({ run: run('None of 3 attempts passed the check.', true) }), {
      state: 'failed',
      needsYou: false,
      words: 'The work did not pass its check.',
    }),
  },
  {
    name: 'request-declined',
    hash: T,
    says: 'After the release, please.',
    answers: wanted(view(), {
      state: 'declined',
      needsYou: false,
      words: 'You said: not now.',
      messages: [
        said('Ann', WANTED, ago(2 * HOUR)),
        said('You', 'After the release, please.', ago(HOUR), { canTakeBack: true }),
      ],
    }),
  },
  {
    name: 'request-asker-working',
    hash: T,
    says: 'MyPi is working on it',
    answers: thread(
      asked({
        kind: 'work',
        state: 'working',
        project: API,
        words: "Ben's MyPi is working on it.",
        messages: [said('You', WANTED, ago(HOUR))],
      }),
    ),
  },
  {
    name: 'request-asker-proposed',
    hash: T,
    says: 'github.com/acme/api #482',
    answers: thread(
      asked({
        kind: 'work',
        state: 'proposed',
        project: API,
        words: "Ben's MyPi opened a pull request for you.",
        messages: [
          said('You', WANTED, ago(2 * HOUR)),
          said("Ben's MyPi", `The pull request is open: ${PULL}`, ago(MINUTE)),
        ],
      }),
    ),
  },
  {
    name: 'request-asker-failed',
    hash: T,
    says: 'did not pass its check',
    answers: thread(
      asked({
        kind: 'work',
        state: 'failed',
        project: API,
        words: 'The work did not pass its check.',
        messages: [
          said('You', WANTED, ago(3 * HOUR)),
          said('Ben', 'I will look at it myself tomorrow.', ago(HOUR)),
        ],
      }),
    ),
  },
  {
    name: 'thread-gone',
    hash: T,
    says: 'No such thread.',
    error: '/api/threads/get',
    answers: {
      ...IN_ACME,
      'threads/get': refuse(
        'No such thread. It may be gone.',
        'See yours with `mypi team threads --all`.',
      ),
    },
  },
  {
    name: 'thread-your-mypi-answered',
    hash: T,
    says: 'answered by itself',
    answers: thread(
      forBen({
        state: 'answered',
        needsYou: false,
        messages: [
          said('Ann', QUESTION, ago(2 * HOUR)),
          said('Your MyPi', ANSWER, ago(2 * HOUR - MINUTE), {
            canTakeBack: true,
            sources: [NOTE, { kind: 'page' }],
          }),
        ],
      }),
    ),
  },
  {
    name: 'thread-take-back',
    hash: T,
    says: 'answered by itself',
    press: ['Take back'],
    then: 'Take this back? Ann will no longer see it.',
    answers: thread(
      forBen({
        state: 'answered',
        needsYou: false,
        messages: [
          said('Ann', QUESTION, ago(2 * HOUR)),
          said('Your MyPi', ANSWER, ago(2 * HOUR - MINUTE), {
            canTakeBack: true,
            sources: [NOTE],
          }),
        ],
      }),
    ),
  },
  {
    name: 'your-mypi',
    hash: '#/you/agent',
    says: "Teammates' answers can use this page.",
    answers: { ...IN_ACME, 'team/agent': mypi() },
  },
  {
    name: 'your-mypi-new',
    hash: '#/you/agent',
    says: 'No page yet',
    answers: { ...IN_ACME, 'team/agent': mypi({ page: null, teams: [OFF], ready: null }) },
  },
  {
    name: 'your-mypi-too-long',
    hash: '#/you/agent',
    says: "Teammates' answers can use this page.",
    type: ['.my-page textarea', `${MY_PAGE}\n${'- One more thing I own, in detail\n'.repeat(115)}`],
    then: 'characters too many',
    answers: { ...IN_ACME, 'team/agent': mypi() },
  },
  {
    name: 'your-mypi-replace',
    hash: '#/you/agent',
    says: "Teammates' answers can use this page.",
    type: ['.my-page textarea', `${MY_PAGE}\n- A customer who is angry`],
    press: ['Write a first draft for me'],
    then: 'Replace what you wrote? It is not saved.',
    answers: { ...IN_ACME, 'team/agent': mypi() },
  },
  {
    name: 'your-mypi-team',
    hash: '#/you/agent/team',
    says: 'Ready on this computer',
    answers: { ...IN_ACME, 'team/agent': mypi({ atLogin: false }) },
  },
  {
    name: 'your-mypi-team-off',
    hash: '#/you/agent/team',
    says: 'Off. When on, it answers from notes you shared',
    answers: { ...IN_ACME, 'team/agent': mypi({ teams: [OFF], ready: null }) },
  },
  {
    name: 'your-mypi-clock',
    hash: '#/you/agent/team',
    says: 'The clock of this computer is ahead',
    answers: {
      ...IN_ACME,
      'team/agent': mypi({ unsent: CLOCK, ready: wrong(CLOCK.text, CLOCK.fix) }),
    },
  },
  {
    // Turned off everywhere, and the server does not know it yet.
    name: 'your-mypi-clock-off',
    hash: '#/you/agent/team',
    says: 'The clock of this computer is ahead',
    answers: { ...IN_ACME, 'team/agent': mypi({ teams: [OFF], ready: null, unsent: CLOCK }) },
  },
  {
    name: 'your-mypi-codex',
    hash: '#/you/agent/team',
    says: 'It cannot answer by itself now',
    answers: {
      'cloud/status': cloud(ACME, BETA),
      'team/agent': mypi({
        teams: [acme(), acme({ ...BETA, slug: 'beta', on: false, projects: [], allow: [] })],
        ready: wrong(
          'Codex adds your own AGENTS.md to every call, so it only writes drafts for you.',
          'Choose another model to answer: `mypi settings chat-model`.',
        ),
      }),
    },
  },
  {
    name: 'your-mypi-refused-model',
    hash: '#/you/agent/team',
    says: 'It cannot answer by itself now',
    answers: {
      ...IN_ACME,
      'team/agent': mypi({
        ready: wrong(
          "openai refused Pi's sign-in. Until that works, every question comes to you without a draft.",
          'Start `mypi` and type /login to sign in again.',
        ),
      }),
    },
  },
  {
    name: 'your-mypi-projects',
    hash: '#/you/agent/projects',
    says: 'Who gets more',
    answers: { ...IN_ACME, 'team/agent': mypi() },
  },
  {
    name: 'your-mypi-allow',
    hash: '#/you/agent/projects',
    says: 'Who gets more',
    press: ['Let someone get more'],
    then: 'Nothing is opened yet.',
    answers: { ...IN_ACME, 'team/agent': mypi() },
  },
  {
    name: 'your-mypi-did',
    hash: '#/you/agent/did',
    says: 'Dara asked',
    answers: { ...IN_ACME, 'team/agent': mypi(), 'threads/answers': { answers: DID } },
  },
  {
    name: 'your-mypi-did-nothing',
    hash: '#/you/agent/did',
    says: 'Nothing yet.',
    answers: { ...IN_ACME, 'team/agent': mypi(), 'threads/answers': { answers: [] } },
  },
  {
    name: 'settings-refused-models',
    hash: '#/settings',
    says: "Your account may not use Codex's default model.",
    answers: { ...IN_ACME, status: STATUS },
  },
  {
    name: 'about-you',
    hash: '#/memories/you',
    says: 'Your team does not see these notes.',
    answers: IN_ACME,
  },
  {
    // Rules that open more and came from another computer.
    name: 'today-opened',
    hash: '#/',
    says: 'Chen gets more from api now.',
    answers: { ...IN_ACME, today: { ...TODAY, needs: OPENED } },
  },
  {
    name: 'today-threads',
    hash: '#/',
    says: 'Ann asks:',
    answers: { ...IN_ACME, today: TODAY },
  },
];
/** What a rule for Ann about api opens, and the answers its page needs. */
export const ALLOW = {
  hash: '#/you/agent/projects',
  person: ANN.id,
  project: API.key,
  answers: {
    ...IN_ACME,
    'team/agent': mypi({ teams: [acme({ allow: [] })] }),
    'team/agent/allow': {
      rule: allow({ person: ANN.id, name: 'Ann' }),
      opens: OPENS,
      saved: false,
      use: 'people',
      team: 'Acme',
      on: true,
    },
  },
};
