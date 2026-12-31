// The shell's model on this computer (apps/web/src/shell/local.ts), from a store made up here: the
// projects and their dots, the counts, the chips, the open page, and what a frame adds.
import { expect, test } from 'vitest';
import type {
  MemoryStatus,
  PageTarget,
  QuestionView,
  TaskView,
  TodayFeed,
  TodayItem,
  TodayRunning,
} from '@mypi/shared';
import { localModel, type LocalParts } from '../../apps/web/src/shell/local.js';

const task = (id: string, project: string | null, state: string, openQuestions = 0) =>
  ({ id, project, state, openQuestions, error: null, stopReason: null }) as TaskView;
const projects = (...names: string[]) => names.map((name) => ({ scope: `git:${name}`, name }));
const learning = (model: string | null, pending = 0) =>
  ({ extraction: { enabled: true, model, pending } }) as unknown as MemoryStatus;
function parts(change: Partial<LocalParts> = {}): LocalParts {
  return {
    state: {
      tasks: [
        task('t1', 'git:api', 'running'),
        // A run that waits for an answer: its project needs the person, though another runs too.
        task('t2', 'git:web', 'baseline'),
        task('t3', 'git:web', 'running', 1),
        task('t4', 'git:docs', 'done'),
        task('t5', null, 'preparing'),
      ],
      // Two open questions: only their number counts here.
      inbox: [{}, {}] as QuestionView[],
      connected: true,
      rail: { open: false, chat: null, back: null },
      // Until Today has loaded, the open questions are what waits.
      today: null,
    },
    status: learning('openai/gpt-5-mini'),
    projects: projects('api', 'web', 'docs', 'site'),
    route: { page: 'home' },
    frame: {},
    ...change,
  };
}

test('projects come from the memory map, with a dot where a run is at work or waits', () => {
  const model = localModel(parts());
  expect(model.projects).toEqual([
    { name: 'api', href: '#/p/git%3Aapi', state: 'running' },
    { name: 'web', href: '#/p/git%3Aweb', state: 'needs you' },
    { name: 'docs', href: '#/p/git%3Adocs' },
    { name: 'site', href: '#/p/git%3Asite' },
  ]);
  expect(model.allProjects).toBeUndefined();
  // Before the map has loaded there are none, and nothing breaks.
  expect(localModel(parts({ projects: null })).projects).toEqual([]);
});

test('the rail lists eight projects, never leaving out one at work or the one open', () => {
  const names = Array.from({ length: 12 }, (_, i) => `p${i}`);
  const state = { ...parts().state, tasks: [task('t1', 'git:p10', 'running')] };
  const model = localModel(
    parts({
      state,
      projects: projects(...names),
      route: { page: 'project-page', scope: 'git:p11', tab: 'work' },
    }),
  );
  expect(model.projects.map((p) => p.name)).toEqual([
    ...['p0', 'p1', 'p2', 'p3', 'p4', 'p5'],
    ...['p10', 'p11'],
  ]);
  expect(model.allProjects).toBe('#/p');
  // A project's page marks its line in the rail, at any tab; it is in none of the places.
  expect(model.current).toEqual({ project: '#/p/git%3Ap11' });
});

test('a project the map keeps out of sight is in the rail only while work goes on there, or it is open', () => {
  const hidden = projects('tmp', 'scratch', 'runs-only');
  const state = { ...parts().state, tasks: [task('t1', 'git:tmp', 'running')] };
  const model = localModel(
    parts({ state, hidden, route: { page: 'project-page', scope: 'git:scratch' } }),
  );
  expect(model.projects.map((p) => p.name)).toEqual([
    ...['api', 'web', 'docs', 'site'],
    ...['tmp', 'scratch'],
  ]);
  expect(model.projects.at(-2)).toEqual({ name: 'tmp', href: '#/p/git%3Atmp', state: 'running' });
  // One more is not shown: the list of every project has it.
  expect(model.allProjects).toBe('#/p');
  expect(localModel(parts({ hidden: [] })).allProjects).toBeUndefined();
});

test('counts and chips: questions waiting, runs at work, the connection, learning', () => {
  const model = localModel(parts());
  expect(model.places.today).toEqual({ href: '#/', needs: 2 });
  // Four runs at work: one waits for an answer, and one has no project.
  expect(model.chips).toEqual({ running: 4 });
  expect(model.asking).toBe(false);
  expect(model.onAsk).toBeTypeOf('function');
  const worse = localModel(
    parts({
      state: {
        ...parts().state,
        tasks: [],
        inbox: [],
        connected: false,
        rail: { open: true, chat: null, back: null },
      },
      status: learning(null, 3),
    }),
  );
  expect(worse.places.today.needs).toBe(0);
  expect(worse.chips).toEqual({ reconnecting: true, noModel: { href: '#/settings' } });
  expect(worse.asking).toBe(true);
  // No model for learning, and nothing to learn from yet (0.32): a fresh install says nothing.
  expect(localModel(parts({ status: learning(null) })).chips).toEqual({ running: 4 });
});

test('a run that waits for its provider counts as at work, and its project has a dot (0.32)', () => {
  const waiting = { ...task('t1', 'git:api', 'paused'), resumeAt: Date.now() + 60_000 };
  const model = localModel(
    parts({ state: { ...parts().state, tasks: [waiting, task('t2', 'git:web', 'paused')] } }),
  );
  expect(model.chips).toEqual({ running: 1 });
  // Paused by the person, a run is stopped: no dot.
  expect(model.projects.slice(0, 2)).toEqual([
    { name: 'api', href: '#/p/git%3Aapi', state: 'running' },
    { name: 'web', href: '#/p/git%3Aweb' },
  ]);
});

test("once Today has loaded, its list is what waits; its sessions count as at work, and its items' projects need you", () => {
  const need = (id: string, project?: TodayItem['project']): TodayItem => ({
    id,
    kind: 'held',
    title: id,
    at: 1,
    href: '#/',
    actions: [],
    ...(project ? { project } : {}),
  });
  const session = (id: string, state: string, waiting?: TodayRunning['waiting']): TodayRunning => ({
    id,
    kind: 'session',
    title: id,
    state,
    at: 1,
    href: '#/',
    ...(waiting ? { waiting } : {}),
  });
  const today = {
    needs: [
      need('held:n_1', { name: 'docs', scope: 'git:docs' }),
      // A session's project comes by name only.
      need('approval:s1', { name: 'site' }),
      need('review:all'),
    ],
    running: [
      session('session:s1', 'waiting', { kind: 'approval', title: 'Allow bash: ls?' }),
      session('session:s2', 'thinking'),
      session('session:s3', 'idle'),
    ],
  } as TodayFeed;
  const model = localModel(parts({ state: { ...parts().state, today } }));
  expect(model.places.today.needs).toBe(3);
  // Four runs at work, and two sessions: one at work, one waiting (an idle one has done its turn).
  expect(model.chips).toEqual({ running: 6 });
  expect(model.projects).toEqual([
    { name: 'api', href: '#/p/git%3Aapi', state: 'running' },
    { name: 'web', href: '#/p/git%3Aweb', state: 'needs you' },
    { name: 'docs', href: '#/p/git%3Adocs', state: 'needs you' },
    { name: 'site', href: '#/p/git%3Asite', state: 'needs you' },
  ]);
});

test('the places, and the foot with Team, Settings and Help, each open on its own page', () => {
  const model = localModel(parts());
  expect(model.brand).toEqual({ href: '#/' });
  expect(model.places).toEqual({
    today: { href: '#/', needs: 2 },
    // Work is the one list; Research runs and Sessions under it are that list with a filter.
    work: { href: '#/work', runs: '#/work?kind=runs', sessions: '#/work?kind=sessions' },
    knowledge: { href: '#/knowledge' },
    // 0.38: Agents, with Your MyPi and the experts.
    more: [{ label: 'Agents', href: '#/agents' }],
  });
  expect(model.current).toEqual({ place: 'today' });
  const open = (route: PageTarget) =>
    Object.entries(localModel(parts({ route })).footer)
      .filter(([, link]) => (link as { current?: boolean }).current)
      .map(([key]) => key);
  expect(open({ page: 'home' })).toEqual([]);
  expect(open({ page: 'team' })).toEqual(['team']);
  // A result the team shared is one of the team's runs in Work (0.29), not the Team page.
  expect(open({ page: 'team-run', uid: 'u1:t1' })).toEqual([]);
  expect(localModel(parts({ route: { page: 'team-run', uid: 'u1:t1' } })).current).toEqual({
    place: 'work',
    work: 'runs',
  });
  expect(open({ page: 'settings' })).toEqual(['settings']);
  expect(open({ page: 'help', doc: 'memory' })).toEqual(['docs']);
  expect(localModel(parts()).footer).toEqual({
    team: { label: 'Team', href: '#/team' },
    settings: { label: 'Settings', href: '#/settings' },
    docs: { label: 'Help', href: '#/help' },
  });
});

test('a frame adds the page around it: its brand, places, computers and account, and where it keeps teams and guides', () => {
  const laptop = { label: 'laptop', href: '/app/computer/l1#/', online: true, current: true };
  const model = localModel(
    parts({
      route: { page: 'team' },
      frame: {
        brand: { label: 'MyPi Cloud', href: '/app#/' },
        places: [{ label: 'Projects', href: '/app#/projects' }],
        footer: {
          computers: [laptop, { label: 'desk', href: '/app/computer/d1#/', online: false }],
          other: [{ label: 'Operator', href: '/app#/operator' }],
          account: { label: 'Account', href: '/app#/account' },
        },
        team: '/app#/teams',
        docs: '/docs',
      },
    }),
  );
  expect(model.brand).toEqual({ label: 'MyPi Cloud', href: '/app#/' });
  expect(model.places.more).toEqual([
    { label: 'Agents', href: '#/agents' },
    { label: 'Projects', href: '/app#/projects' },
  ]);
  expect(model.footer).toEqual({
    computers: [laptop, { label: 'desk', href: '/app/computer/d1#/', online: false }],
    // Teams and guides open in the page around: not this page's, so never the open one.
    team: { label: 'Team', href: '/app#/teams' },
    settings: { label: 'Settings', href: '#/settings' },
    docs: { label: 'Help', href: '/docs' },
    other: [{ label: 'Operator', href: '/app#/operator' }],
    account: { label: 'Account', href: '/app#/account' },
  });
});

test('People is at the foot for a person in a team, and marked on each of its pages (0.35)', () => {
  const people = (change: Partial<LocalParts>) => localModel(parts(change)).footer.people;
  // In no team there is nobody to ask.
  expect(people({})).toBeUndefined();
  expect(people({ inTeam: true })).toEqual({ label: 'People', href: '#/people' });
  const open = { label: 'People', href: '#/people', current: true };
  for (const route of [
    { page: 'people' },
    { page: 'person', person: 'u_ben' },
    { page: 'thread', thread: 'th_1' },
    { page: 'your-mypi', tab: 'did' },
  ] satisfies PageTarget[])
    expect(people({ inTeam: true, route }), route.page).toEqual(open);
  // An address opened before it is known whether you are in a team.
  expect(people({ route: { page: 'people' } })).toEqual(open);
  // Where the page around MyPi keeps people, they open there.
  const frame = { people: '/app#/people' };
  expect(people({ inTeam: true, frame, route: { page: 'people' } })).toEqual({
    label: 'People',
    href: '/app#/people',
  });
});

test('Agents opens where the page around MyPi keeps your experts, else here (0.39)', () => {
  const agents = (change: Partial<LocalParts>) => localModel(parts(change)).places.more?.[0];
  expect(agents({ route: { page: 'agents' } })).toEqual({
    label: 'Agents',
    href: '#/agents',
    current: true,
  });
  // MyPi Cloud keeps them in the middle: a computer's page leads there, and is never the place you are in.
  expect(agents({ frame: { agents: '/app#/agents' }, route: { page: 'agents' } })).toEqual({
    label: 'Agents',
    href: '/app#/agents',
  });
});

test('the board is under Work for a person in a team whose server has one (0.36)', () => {
  const work = (change: Partial<LocalParts>) => localModel(parts(change)).places.work.board;
  expect(work({})).toBeUndefined();
  // An older server has none: its team's runs stand there, which the board has elsewhere.
  expect(work({ inTeam: true })).toBeUndefined();
  const results = (change: Partial<LocalParts>) => localModel(parts(change)).places.work.results;
  expect(results({ inTeam: true })).toBe('#/board/results');
  expect(results({ inTeam: true, hasBoard: true })).toBeUndefined();
  expect(results({})).toBeUndefined();
  // A server may have one, and the person be in no team there.
  expect(work({ hasBoard: true })).toBeUndefined();
  expect(work({ inTeam: true, hasBoard: true })).toBe('#/board');
  // MyPi Cloud has the board of its people, whatever this computer knows of it.
  const frame = { board: '/app#/board' };
  expect(work({ inTeam: true, frame })).toBe('/app#/board');
  expect(work({ frame })).toBeUndefined();
  for (const route of [{ page: 'board' }, { page: 'goal', goal: 'g_1' }] satisfies PageTarget[])
    expect(localModel(parts({ route })).current).toEqual({ place: 'work', work: 'board' });
});
