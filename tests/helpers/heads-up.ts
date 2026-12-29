// Two people whose agents change files of one project (0.36, STEP4 A5): Ben and Chen, both in acme/api, each with a computer
// and a clone of it. All that leaves a computer is written down, and an answer can be held back. `headsUpWorld()` in a
// test file makes it anew for each test.
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { TeamError, type AgentEdit, type FilesPlace, type FilesState } from '@mypi/team';
import { startBackend, type Backend } from './backend.js';
import { git, gitRepo, tempDir } from './tmp.js';
import { twoProjects, until, type Computer, type TwoProjects } from './two-projects.js';

export let dir: Awaited<ReturnType<typeof tempDir>>;
export let server: Backend;
export let acme: TwoProjects;
export let ben: Computer;
export let chen: Computer;
/** Each call that left a computer, as it was sent. */
export const calls: { method: string; url: string; body: string }[] = [];
/** The answers to these calls arrive when a test lets them (`METHOD path`). */
export const late: { which: RegExp; until: Promise<void> }[] = [];
/** Hold such answers back, until what it returns is called. */
export function hold(which: RegExp): () => void {
  let go = () => {};
  late.push({ which, until: new Promise((resolve) => (go = resolve)) });
  return go;
}
export const repos = new Map<Computer, string>();
export const ORDERS = 'src/orders.ts';

export function headsUpWorld() {
  beforeEach(async () => {
    moved = 0;
    // It is noon here, whatever the time is: what is said once a day is not said twice around midnight.
    move(new Date().setHours(12, 0, 0, 0) - Date.now());
    dir = await tempDir('mypi-files-');
    server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
    acme = await twoProjects(dir.path, server);
    ({ ben, chen } = acme);
    await here(ben, 'ben-api');
    await here(chen, 'chen-api');
    calls.length = late.length = 0;
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const call = {
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : 'an object',
        body: typeof init?.body === 'string' ? init.body : '',
      };
      calls.push(call);
      const waits = late.find(({ which }) => which.test(`${call.method} ${call.url}`));
      if (waits) late.splice(late.indexOf(waits), 1);
      const answer = await real(url, init);
      await waits?.until;
      return answer;
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await acme.close();
    await server.close();
    await dir.cleanup();
  });
}

/** Someone's clone of a project. */
export async function here(who: Computer, name: string, project = 'api', files = {}) {
  const repo = await gitRepo(join(dir.path, name), { 'README.md': '# acme\n', ...files });
  git(repo, 'remote', 'add', 'origin', `git@github.com:acme/${project}.git`);
  repos.set(who, repo);
  // Names go as soon as they are written down, where a test does not say otherwise.
  who.sync.files!.everyMs = 0;
  return repo;
}
/** An agent of theirs is about to change a file: what it hears. `ago`: it did so that long ago. */
export function edit(
  who: Computer,
  paths: string | string[],
  more: Partial<AgentEdit> = {},
  ago = 0,
) {
  const repo = repos.get(who)!;
  const names = [paths].flat();
  const heard = who.sync.files!.atEdit({
    session: 'claude:one',
    project: who.memory.project(repo).id,
    top: repo,
    paths: names,
    paused: false,
    ...more,
  });
  if (ago)
    for (const path of names)
      who.memory.db.prepare('UPDATE file_names SET at = at - ? WHERE path = ?').run(ago, path);
  return heard;
}
export const yes = (who: Computer, on = true) =>
  who.route<FilesPlace>('/files/yes', { project: acme.api, on });
export const state = async (who: Computer) => {
  const { projects, ...rest } = await who.route<FilesState>('/files/state');
  return { ...rest, api: projects.find((place) => place.id === acme.api)! };
};
export const rows = (who: Computer, table: string) =>
  (
    who.memory.db.prepare(`SELECT path FROM ${table} ORDER BY path`).all() as { path: string }[]
  ).map((row) => row.path);
/** Someone's computer has heard that a teammate changed these files, and no other. */
export const knows = (who: Computer, ...paths: string[]) =>
  until(() => JSON.stringify(rows(who, 'teammate_files')) === JSON.stringify([...paths].sort()));
/** The calls that carried the names of files, as the server read them. */
export const named = () =>
  calls
    .filter(({ method, url }) => method === 'POST' && url.endsWith('/files'))
    .map(({ body }) => JSON.parse(body) as { files: { path: string }[]; goal?: string });
/** All that could still go has gone, or stays. */
export async function settled(who: Computer) {
  await who.sync.sync().catch(() => {});
  await who.sync.files!.flush();
}
export const says = (path: string, when: string, goal = '') =>
  `Heads-up: Chen's agent changed ${path} ${when}${goal ? `, for "${goal}"` : ''}. ` +
  `To ask: mypi team ask Chen "Are you done with ${path}?"`;
export const MINUTES = 60_000;
/** The clocks of all computers and of the server move on. */
export const move = (ms: number) => {
  moved += ms;
  vi.spyOn(Date, 'now').mockImplementation(() => clock() + moved);
};
const clock = Date.now;
let moved = 0;
/** The server is gone for one computer. */
export function cut(who: Computer) {
  const spy = vi
    .spyOn(who.sync.api!, 'request')
    .mockRejectedValue(new TeamError(0, "Can't reach the team server."));
  return () => spy.mockRestore();
}
