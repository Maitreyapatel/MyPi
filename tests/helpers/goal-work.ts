// The board and a run, or a session, on one computer (0.36, STEP4 A3): Ben has the repository, and Chen writes goals for it.
import { afterEach, beforeEach } from 'vitest';
import { recordCalls, recordResults } from '@mypi/memory';
import type { GoalCard, GoalCheck } from '@mypi/shared';
import type { LocalGoalPage } from '@mypi/team';
import { forgetFolders, snapshotChecks } from '../../apps/mypi/src/daemon/evidence.js';
import { goalWorkPlugin, type GoalWork } from '../../apps/mypi/src/daemon/goal-work.js';
import { annAndBen } from './request-work.js';
import { until, type Computer } from './two-projects.js';

const FILES = {
  'src/orders.js': "exports.field = () => 'status';\n",
  'test/state.test.js':
    "const { field } = require('../src/orders.js');\nif (field() !== 'state') { console.log('SECRETWORD ' + field()); process.exit(1); }\n",
  'test/orders.test.js': "require('../src/orders.js');\n",
  'package.json': '{ "scripts": { "test": "node test/orders.test.js" } }\n',
};
export const CHECK: GoalCheck = { kind: 'command', command: 'node test/state.test.js' };
export let team: Awaited<ReturnType<typeof annAndBen>>;
export let ben: Computer;
export let chen: Computer;
export let work: GoalWork;
let telling: ReturnType<typeof setInterval> | undefined;
/** Two computers for each test. */
export function goalWorld() {
  beforeEach(async () => {
    forgetFolders();
    team = await annAndBen('mypi-goal-work-', FILES);
    ben = team.acme.ben;
    chen = team.acme.chen;
  }, 30_000);
  afterEach(() => {
    clearInterval(telling);
    return team.close();
  });
}
/** Ben's computer at work, with the board. */
export async function begin(...at: Parameters<typeof team.at>) {
  const place = await team.at(...at);
  // Which of his agents is ready: Pi, with the stand-in model.
  ben.routes.set('/sessions/models', () => ({
    agents: [
      {
        agent: 'pi',
        label: 'Pi',
        ready: true,
        models: [{ id: 'fixture/fixture' }],
        default: 'fixture/fixture',
      },
    ],
  }));
  ben.memory.updateSettings({ researchModel: null } as never);
  work = goalWorkPlugin(place.d, { goals: ben.sync.goals!, ...place.research });
  // What the service tells of each run, as its worker writes it.
  clearInterval(telling);
  telling = setInterval(() => {
    for (const task of place.store.list(20))
      place.d.events.emit('research.experiment', { task: task.id });
  }, 50);
  return place;
}
export const writes = async (who: Computer, text: string, check: GoalCheck = CHECK, more = {}) => {
  const { id } = await who.route<LocalGoalPage>('/goals/add', {
    project: team.acme.api,
    text,
    check,
    ...more,
  });
  await until(() => ben.sync.goals!.get(id) && chen.sync.goals!.get(id));
  return id;
};
export const card = async (who: Computer, id: string) =>
  (await who.route<{ cards: GoalCard[] }>('/goals/board', { all: true })).cards.find(
    (one) => one.id === id,
  )!;
export const events = async (id: string) =>
  (await chen.route<LocalGoalPage>('/goals/get', { id })).events.map(
    ({ parts }) => (parts[0] as { text: string }).text,
  );
/** Ben presses Start, with what his screen showed him. */
export const starts = async (id: string, more: Record<string, unknown> = {}) => {
  const { check, bare } = await ben.route<LocalGoalPage>('/goals/get', { id });
  return ben.route<LocalGoalPage>('/goals/start', {
    id,
    ...(check.kind === 'command' ? { saw: check.command } : {}),
    ...(bare ? { unsandboxed: true } : {}),
    ...more,
  });
};
let n = 0;
/** Ben's agent runs a command in his folder: MyPi reads it in the session, as it does each few seconds. */
export const ran = async (
  command: string,
  ok: boolean,
  {
    cwd = team.repo,
    session = 's1',
    branch = null,
    at = null,
    printed,
  }: {
    cwd?: string;
    session?: string;
    branch?: string | null;
    at?: string | null;
    /** What the line printed, as its agent's session has it. */
    printed?: string;
  } = {},
) => {
  const call = `c${++n}`;
  const now = Date.now();
  recordCalls(
    ben.memory.db,
    session,
    [{ call, tool: 'shell', command, at: now, ...(at ? { cwd: at } : {}) } as never],
    { cwd, branch },
  );
  recordResults(ben.memory.db, session, [{ call, ok, at: now, printed } as never]);
  return snapshotChecks(ben.memory.db);
};
/** What the server was told of goals. */
export const told = () => team.server.fake.goals.told;
/** Everything that was said by now has arrived. */
export const quiet = () => ben.sync.sync();
