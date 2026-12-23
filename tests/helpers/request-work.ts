// Ben's computer at work on what teammates request (0.35, STEP3 A9): the background service's own parts for
// research, plans and threads, his folder of acme/api with a remote to fetch from, and a stand-in model
// behind Pi that writes the plans, does the work and gives the opinions. A run goes through the real worker,
// in this process, so a test can see every program that is started.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { TaskStore, type TaskRecord } from '@mypi/research';
import type { DaemonEvent, RequestView, StartAnswer, ThreadView } from '@mypi/shared';
import { Answering, type AnsweringDeps } from '../../apps/mypi/src/daemon/answering.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { Requests, requestsPlugin } from '../../apps/mypi/src/daemon/requests.js';
import { chatReads, runReads } from '../../apps/mypi/src/daemon/run-reads.js';
import { evidenceRoutes } from '../../apps/mypi/src/daemon/evidence-route.js';
import { researchPlugin } from '../../apps/mypi/src/daemon/research.js';
import { agentRoutes } from '../../apps/mypi/src/daemon/agents.js';
import { Events, jsonServer } from '../../apps/mypi/src/daemon/server.js';
import type { ResolvedContext } from '../../apps/mypi/src/context.js';
import { researchWorker } from '../../apps/mypi/src/research-worker.js';
import { standInBackend } from './backend.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeRequest,
  type Reply,
} from './fake-openai.js';
import { git, gitRepo, tempDir } from './tmp.js';
import { API, twoProjects, until, type Computer } from './two-projects.js';

/** What a model hands in as a plan. */
export interface GivenPlan {
  goal: string;
  check: { command?: string; test?: { path: string; text: string; command: string } };
  files: string[];
  why?: string;
  unsure?: string;
}
type Call = NonNullable<Reply['toolCalls']>[number];
export interface Script {
  /** The plan for a request, from the whole of what the model was given. Null: it hands in none. */
  plan: (request: FakeRequest) => GivenPlan | null;
  /** What the agent of attempt N does, one call after the other; `prompt` is all it was told. */
  work: (n: number, prompt: string) => Call[];
  /** What the plan's model asks its tools first: called again with each answer it gets. */
  look?: () => Call[];
  /** Hears what the agent's tools answered it, and what it waits for before it does anything. */
  heard?: (text: string) => void;
  hold?: () => Promise<void>;
  /** What any other agent does, by the tools it has: a run's lead, one that investigates, a chat. */
  agent?: (tools: string[], request: FakeRequest) => Reply | null;
  /** Any other call: a review of the spec, an opinion, the lessons. */
  other?: (system: string, user: string) => string;
}
export const write = (path: string, content: string): Call => ({
  name: 'write',
  arguments: { path, content },
});
export const submit = (hypothesis: string, more: Record<string, unknown> = {}): Call => ({
  name: 'submit_experiment',
  arguments: { hypothesis, summary: hypothesis, ...more },
});

/** The project as its remote has it. `field()` is what the requests are about. */
export const PROJECT = {
  'src/orders.js': "exports.field = () => 'status';\n",
  'test/orders.test.js':
    "const { field } = require('../src/orders.js');\nif (!field()) throw new Error('no field');\n",
  'package.json': '{ "scripts": { "test": "node test/orders.test.js" } }\n',
  'package-lock.json': '{}\n',
  'README.md': '# api\n\nOrders have a status.\n',
};

/** Two copies of a project: its remote, and a clone with an address of the team's. */
export async function clone(dir: string, files: Record<string, string> = PROJECT, key = API) {
  const origin = await gitRepo(join(dir, 'origin'), files);
  const repo = join(dir, 'api');
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', `https://${key}.git`);
  // It is fetched from the folder beside it: nothing here reaches a network.
  git(repo, 'config', `url.${origin}.insteadOf`, `https://${key}.git`);
  return { origin, repo };
}

export type Workplace = Awaited<ReturnType<typeof workplace>>;
/** `who` can do the work of requests. Their folder of the project is `repo`; null: they have none. */
export async function workplace(
  who: Computer,
  repo: string | null,
  script: Script,
  options: Partial<AnsweringDeps> & {
    checker?: () => Promise<string>;
    /** In place of the worker: a run is only counted. */
    spawn?: (task: TaskRecord) => void;
    /** The model that is there already: a service that starts again. */
    model?: Awaited<ReturnType<typeof fakeOpenAI>>;
  } = {},
) {
  const { checker = async () => 'off', spawn, model: given, ...deps } = options;
  const { memory, routes } = who;
  const row = who.sync.allProjects().find((p) => p.remote === API)!;
  memory.db.prepare('UPDATE projects SET root = ? WHERE id = ?').run(repo, row.project);
  /** How many of an attempt's calls were made. */
  const done = new Map<string, number>();
  const model =
    given ??
    (await fakeOpenAI(async (request) => {
      const tools = (request.tools ?? []).map((tool) => tool.function.name);
      const said = (role: string) =>
        messageText(request.messages.find((m) => m.role === role)?.content);
      if (tools.includes('submit_plan')) {
        const looks = script.look?.() ?? [];
        if (looks.length) return { toolCalls: looks };
        toldFolder = (JSON.parse(said('user')) as { folder: string }).folder;
        const given = script.plan(request);
        if (!given) return { text: 'I have no plan.' };
        const { check, why = '', unsure = '', ...plan } = given;
        return { toolCalls: [{ name: 'submit_plan', arguments: { ...plan, check, why, unsure } }] };
      }
      if (tools.includes('submit_experiment')) {
        await script.hold?.();
        for (const m of request.messages)
          if (m.role === 'tool') script.heard?.(messageText(m.content));
        const prompt = said('user');
        const n = Number(/Experiment (\d+) of/.exec(prompt)?.[1] ?? 1);
        const at = `${prompt.length} ${n}`;
        const next = script.work(n, prompt)[done.get(at) ?? 0];
        done.set(at, (done.get(at) ?? 0) + 1);
        return next ? { toolCalls: [next] } : { text: 'Done.' };
      }
      const did = tools.length ? script.agent?.(tools, request) : null;
      if (did) return did;
      return { text: script.other?.(said('system') || said('developer'), said('user')) ?? '{}' };
    }));
  const dir = join(who.root, 'service');
  const context = {
    id: 'test',
    name: 'Personal',
    vault: join(who.root, 'vault'),
    paths: { config: join(dir, 'config'), data: join(dir, 'data') },
    dirs: {
      root: dir,
      state: join(dir, 'state'),
      research: join(dir, 'state', 'research'),
      worktrees: join(dir, 'state', 'worktrees'),
      sessions: join(dir, 'sessions'),
      agent: join(dir, 'pi'),
      socket: join(dir, 'd.sock'),
    },
  } as unknown as ResolvedContext;
  await mkdir(context.dirs.state, { recursive: true });
  await configureAgent(context.dirs.agent, model.url);
  const events = new Events();
  const stops: (() => void)[] = [];
  /** Every event the service told, as its alerts and its pages hear them. */
  const told: DaemonEvent[] = [];
  events.on((event) => void told.push(event));
  const d = {
    memory,
    routes,
    events,
    context,
    log: (line: string) => void who.logged.push(line),
    heardModel: () => {},
    llm: async () => null,
    jobs: { queue: async () => {}, extractSoon: () => {} },
    addAlive: () => {},
    addBusy: () => {},
    lead: (start: () => void) => start(),
    onStop: () => {},
  } as unknown as DaemonContext;
  // What the service has beside the team's own routes, which are there already.
  const own = new Map<string, (b: Record<string, unknown>) => unknown>();
  memoryRoutes({ ...d, routes: own });
  agentRoutes({ ...d, routes: own } as DaemonContext);
  for (const route of ['/memory/search', '/memory/save', '/memory/used', '/rules/lane'])
    routes.set(route, own.get(route)!);
  const workers = new Set<Promise<void>>();
  // Not the lead of the memory: no watchdog and no pump of its own runs on after a test.
  // What is set on `d` later (`runReads`) is there for research too, as in the service.
  const same = Object.assign(Object.create(d) as DaemonContext, { lead: () => {} });
  const research = researchPlugin(same, {
    spawnWatch: () => null,
    spawnRun:
      spawn ??
      ((task) => {
        const run = researchWorker(context, task.id);
        workers.add(run);
        void run.finally(() => workers.delete(run));
      }),
  });
  const http: Server = jsonServer(routes, events, () => {}, d.log);
  await new Promise<void>((resolve) => http.listen(context.dirs.socket, resolve));
  const answering = new Answering({
    threads: who.threads,
    agentDir: context.dirs.agent,
    worktrees: context.dirs.worktrees,
    llm: async () => null,
    leaveMs: 0,
    ...deps,
  });
  const requests: Requests = requestsPlugin(d, {
    threads: who.threads,
    plan: answering.planDeps,
    checker,
    ...research,
  });
  evidenceRoutes(d);
  runReads(d, who.sync, research.store);
  d.runReads = chatReads(d, who.sync, research.store);
  answering.start();
  // The worker writes its events for the service to tell. Here they are told at once, not each second.
  const store = new TaskStore(memory.db);
  const pump = setInterval(() => events.emit('research.state', {}), 100);
  stops.push(() => clearInterval(pump));
  const plan = (id: string) => who.route<RequestView>('/threads/plan', { id });
  return {
    d,
    told,
    context,
    dir,
    model,
    store,
    requests,
    answering,
    research,
    plan,
    /** The plan of a request, once it is there to be read. */
    ready: (id: string) =>
      until(async () => {
        const view = await plan(id).catch(() => null);
        return view?.state === 'ready' && view;
      }, 15_000),
    /** Press Start on the plan as it is read now. */
    async start(id: string, body: Record<string, unknown> = {}) {
      const { plan: read } = await plan(id);
      return who.route<StartAnswer>('/threads/start', { id, print: read?.print, ...body });
    },
    /** The run of a request, once it has ended. */
    ended: (id: string) =>
      until(() => {
        const task = store.forRequest(id);
        return (
          !!task && ['done', 'failed', 'stopped'].includes(task.state) && !workers.size && task
        );
      }, 60_000),
    async close(keepModel = false) {
      await answering.stop();
      for (const task of store.list(20))
        if (!['done', 'failed', 'stopped'].includes(task.state))
          store.update(task.id, { stopRequested: true });
      await Promise.allSettled(workers);
      for (const stop of stops) stop();
      await new Promise((resolve) => (http.close(resolve), http.closeAllConnections()));
      if (!keepModel) await model.close();
    },
  };
}
/** What Ann asks for, and the plan a model writes for it: with a test of its own, since there is none. */
export const ASKED = 'Please call the field `state` in place of `status` in the orders route.';
/** The folder the model was told for the test of its newest plan, and the one of each request. */
let toldFolder = '';
const folders = new Map<string, string>();
export const CHECK = (id: string) => `node ${folders.get(id)}/state.test.js`;
export const planFor = (id: string): GivenPlan => {
  folders.set(id, toldFolder);
  return {
    goal: 'The orders route names its field `state` in place of `status`.',
    check: {
      test: {
        path: 'state.test.js',
        text: "const { field } = require('../../../src/orders.js');\nif (field() !== 'state') throw new Error(field());\n",
        command: CHECK(id),
      },
    },
    files: ['src/**', 'test/**'],
    why: 'The field is set in one place.',
    unsure: '',
  };
};
export const DONE = write('src/orders.js', "exports.field = () => 'state';\n");
/** Ann, and Ben with his folder of the project, his MyPi on. `at` puts his computer to work. */
export async function annAndBen(name: string, files?: Record<string, string>) {
  const dir = await tempDir(name);
  const server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const acme = await twoProjects(dir.path, server);
  await acme.on(acme.ben);
  const { repo, origin } = await clone(dir.path, files);
  let work: Workplace | null = null;
  /** The request that came last, by its thread's id. */
  const last = () => [...server.fake.threads.threads.values()].at(-1)!.id;
  const script = (patch: Partial<Script> = {}): Script => ({
    plan: () => planFor(last()),
    work: () => [DONE, submit('Name the field state')],
    ...patch,
  });
  return {
    dir: dir.path,
    server,
    acme,
    ann: acme.ann,
    ben: acme.ben,
    repo,
    origin,
    last,
    script,
    async at(
      patch: Partial<Script> = {},
      options: Parameters<typeof workplace>[3] & { folder?: string | null } = {},
    ) {
      const { folder = repo, ...rest } = options;
      return (work = await workplace(acme.ben, folder, script(patch), rest));
    },
    current: () => work!,
    view: async (id: string) => (await work!.plan(id)).plan!,
    /** His MyPi stops, and starts again with the same memory. */
    async again(options: Parameters<typeof workplace>[3] = {}) {
      const { model } = work!;
      await work!.close(true);
      return (work = await workplace(acme.ben, repo, script(), { ...options, model }));
    },
    async close() {
      await work?.close();
      await acme.close();
      await server.close();
      await dir.cleanup();
    },
  };
}
/** What a call was refused with. */
export const refusal = (call: Promise<unknown>) =>
  call.then(
    (value) => `it was taken: ${JSON.stringify(value)}`,
    (error: Error) => error.message,
  );
export const runsOf = (who: Computer) =>
  Number((who.memory.db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n);
/** A thread as this person reads it, once it is in one of these states. */
export const inState = (who: Computer, id: string, ...states: string[]) =>
  until(async () => {
    const t = await who.route<ThreadView>('/threads/read', { id });
    return states.includes(t.state) && t;
  }, 60_000);
export const request = async (who: Computer, text: string, body: Record<string, unknown> = {}) =>
  (await who.route<{ id: string }>('/threads/request', { person: 'Ben', text, ...body })).id;
