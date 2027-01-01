import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  contextDirs,
  ipc,
  mypiPaths,
  pickContext,
  type MemoryMap,
  type SessionView,
} from '@mypi/shared';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.29: a session says which project it is in (`scope`, with merged projects followed), and
// `sessions/list {project}` returns one project's sessions. Two repositories, each with a
// recorded Claude Code session, as tests/sessions/agents.test.ts seeds them.
const FIXTURE = join(
  import.meta.dirname,
  '..',
  'fixtures',
  'agents',
  'claude-code-2.1.327',
  'transcript-approvals.jsonl',
);
const RECORDED = '11111111-2222-4333-8444-555555555557';
const IN_API = RECORDED;
const IN_WEB = '33333333-2222-4333-8444-555555555557';
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let api: string;
let web: string;
let socket: string;
interface List {
  live: SessionView[];
  recent: SessionView[];
}
const call = <T>(route: string, body: Record<string, unknown> = {}) =>
  ipc<T>(socket, route, body, { timeout: 5000 });
const list = (body: Record<string, unknown> = {}) => call<List>('/sessions/list', body);
const ids = (l: List) => l.recent.map((s) => s.id).sort();
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read().catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(200);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}`);
}
/** The recorded transcript, as if Claude Code had worked in `repo` in a session of that id. */
function transcript(repo: string, id: string) {
  const folder = join(env.HOME, '.claude', 'projects', repo.replaceAll('/', '-'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `${id}.jsonl`),
    readFileSync(FIXTURE, 'utf8').replaceAll('/work/repo', repo).replaceAll(RECORDED, id),
  );
}
beforeAll(async () => {
  dir = await tempDir('mypi-project-sessions-');
  env = testEnv(dir.path);
  api = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  web = await gitRepo(join(dir.path, 'web'), { 'README.md': '# web\n' });
  await mypi(env, api, 'setup', '--local');
  await mypi(env, api, 'settings', 'learn-from-claude-code', 'on');
  // A note in each makes each a project MyPi knows before its session is read.
  await mypi(env, api, 'remember', 'The api tests run with pnpm test');
  await mypi(env, web, 'remember', 'The web app builds with vite');
  transcript(api, IN_API);
  transcript(web, IN_WEB);
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  await mypi(env, api, 'daemon', 'stop').catch(() => {});
  await dir?.cleanup();
});

describe('sessions by project', () => {
  it('each session names its project; the list takes one project, and follows a merge', async () => {
    const map = await call<MemoryMap>('/memory/map');
    const scope = (name: string) => map.projects.find((p) => p.name === name)!.scope;
    const [apiId, webId] = [scope('api'), scope('web')];
    expect(apiId).not.toBe(webId);

    // Without the filter the reply is as before, and each session also names its project.
    const all = await until(list, (l) => l.recent.length >= 2);
    expect(Object.keys(all).sort()).toEqual(['limits', 'live', 'recent', 'remote', 'v']);
    expect(ids(all)).toEqual([`claude:${IN_API}`, `claude:${IN_WEB}`]);
    const inApi = all.recent.find((s) => s.id === `claude:${IN_API}`)!;
    expect(inApi).toMatchObject({
      agent: 'claude-code',
      via: 'terminal',
      live: false,
      state: 'ended',
      title: expect.stringContaining('touch first.txt'),
      project: { name: 'api', root: api },
      cwd: api,
      terminal: `cd '${api}' && claude --resume ${IN_API}`,
      can: { send: false, steer: false, stop: false, approvals: false, continue: true },
      scope: apiId,
    });
    expect(all.recent.find((s) => s.id === `claude:${IN_WEB}`)).toMatchObject({
      project: { name: 'web', root: web },
      scope: webId,
    });
    // One session's own page says the same.
    const one = await call<{ view: SessionView }>('/sessions/get', {
      session: `claude:${IN_API}`,
    });
    expect(one.view.scope).toBe(apiId);

    // One project's sessions, also together with the agent filter; an unknown project has none.
    expect(ids(await list({ project: apiId }))).toEqual([`claude:${IN_API}`]);
    expect(ids(await list({ project: webId }))).toEqual([`claude:${IN_WEB}`]);
    expect(ids(await list({ project: webId, agent: 'claude-code' }))).toEqual([`claude:${IN_WEB}`]);
    expect(ids(await list({ project: webId, agent: 'codex' }))).toEqual([]);
    expect(await list({ project: 'git:nowhere' })).toMatchObject({ live: [], recent: [] });
    // A filter that is no project id is ignored, as a computer before 0.29 ignores it.
    expect(ids(await list({ project: 7 }))).toEqual(ids(all));

    // api is merged into web: web's list has both, and the id from before the merge leads there.
    await call('/memory/project/change', { action: 'merge', from: apiId, into: webId });
    const both = [`claude:${IN_API}`, `claude:${IN_WEB}`];
    const merged = await list({ project: webId });
    expect(ids(merged)).toEqual(both);
    expect(merged.recent.map((s) => s.scope)).toEqual([webId, webId]);
    expect(ids(await list({ project: apiId }))).toEqual(both);
    expect((await list()).recent.map((s) => s.scope)).toEqual([webId, webId]);
    // The folder it ran in is still what it was.
    expect(merged.recent.find((s) => s.id === `claude:${IN_API}`)!.cwd).toBe(api);
  }, 90_000);

  it('a conversation an import brought (0.40) is for search, not in the list of sessions', async () => {
    const paths = mypiPaths(env);
    const vault = pickContext(paths)!.vault;
    const file = join(dir.path, 'kept.jsonl');
    writeFileSync(
      file,
      '{"type":"mypi-conversation","version":1,"id":"chatgpt:c1","agent":"chatgpt"}\n',
    );
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(vault, 'mypi.sqlite'));
    db.exec('PRAGMA busy_timeout=5000;');
    db.prepare(
      `INSERT INTO sessions(id, file, agent, indexed_offset, extracted_offset, started, last_activity)
       VALUES ('chatgpt:c1', ?, 'chatgpt', 80, 80, ?, ?)`,
    ).run(file, Date.now(), Date.now());
    db.close();
    const all = await list();
    expect(ids(all)).not.toContain('chatgpt:c1');
    expect(ids(all).length).toBeGreaterThan(0);
    await expect(call('/sessions/get', { session: 'chatgpt:c1' })).rejects.toThrow(
      'No such session on this computer.',
    );
  }, 30_000);
});
