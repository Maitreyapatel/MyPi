// People and computers on which only the test makes something sync: no timer runs, and the live channel says nothing. And a
// look at all that the stand-in server holds of a word. For what goes to a team, and when (`TeamSync.goes`).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { forgetIdentities } from '@mypi/memory';
import { deleteToken, readLink, removeLink, saveToken, writeLink, type TeamLink } from '@mypi/team';
import type { MemoryItem } from '@mypi/shared';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { memoryMapPlugin } from '../../apps/mypi/src/daemon/memory-map.js';
import { api, standInBackend } from './backend.js';
import { teamPerson } from './team-person.js';
import { git, gitRepo, tempDir } from './tmp.js';

export type Computer = Awaited<ReturnType<typeof teamPerson>>;
export const REMOTE = 'git@github.com:acme/api.git';
export const DAY = 86_400_000;

export async function stillWorld({ cloud = false }: { cloud?: boolean } = {}) {
  const dir = await tempDir('mypi-still-');
  forgetIdentities();
  const server = await standInBackend(cloud ? 'MyPi Cloud' : 'Acme', { privateWorkspaces: cloud });
  server.fake.holdEvents = true;
  server.fake.epoch = 'one';
  const a = await server.person('Ann', 'a@example.com');
  const b = await server.person('Ben', 'b@example.com');
  const call = async <T>(token: string, method: string, path: string, body?: unknown) =>
    (await api<T>(server.base, token, method, path, body, 3)).body;
  const computers: Computer[] = [];
  const repo = async (name: string, remote: string | null = REMOTE) => {
    const path = await gitRepo(join(dir.path, name), { 'a.txt': name });
    if (remote) git(path, 'remote', 'add', 'origin', remote);
    return path;
  };
  const folder = (name: string) => {
    const path = join(dir.path, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  /** No timer, and no word from the server in between. */
  const still = (who: Computer) => {
    const inner = who.sync as unknown as { timer?: NodeJS.Timeout; abort?: AbortController };
    clearInterval(inner.timer);
    inner.abort?.abort();
    return who;
  };
  const computer = async (
    name: string,
    token: string,
    before?: (memory: Computer['memory']) => void,
  ) => {
    const made = await teamPerson(dir.path, server.base, name, token, dir.path, {
      setup: (routes, memory) => {
        const d = {
          memory,
          routes,
          events: { emit: () => undefined, on: () => undefined },
          log: () => undefined,
          jobs: { queue: async () => undefined, extractSoon: () => undefined },
          addBusy: () => undefined,
          lead: () => undefined,
          llm: async () => null,
        } as unknown as DaemonContext;
        memoryRoutes(d);
        memoryMapPlugin(d);
        before?.(memory);
      },
    });
    computers.push(made);
    return still(made);
  };
  const note = (
    who: { memory: Computer['memory'] },
    cwd: string,
    text: string,
    extra: Record<string, unknown> = {},
  ): MemoryItem =>
    who.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project: who.memory.project(cwd).id,
        text,
        source: 'user',
        ...extra,
      } as never,
      'user',
    );
  /** What waits goes now, whatever time it was given. */
  const due = (who: Computer) => who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  const settle = async (...who: Computer[]) => {
    for (let i = 0; i < 3; i++)
      for (const one of who.length ? who : computers) {
        due(one);
        await one.sync.sync();
      }
  };
  /** What the server holds of a word where teammates can read it, deleted or not. */
  const teamHas = (word: string) =>
    server
      .records()
      .filter((r) => server.fake.projects.get(r.project)?.personal !== true)
      .filter((r) => JSON.stringify(r).includes(word))
      .map(
        (r) =>
          `${r.deleted ? 'deleted ' : ''}${r.kind} by ${r.author === a.id ? 'Ann' : r.author === b.id ? 'Ben' : r.author}: ${JSON.stringify(r.data)}`,
      );
  /** All the server holds of a word, private workspaces too. */
  const serverHas = (word: string) =>
    server
      .records()
      .filter((r) => JSON.stringify(r).includes(word))
      .map((r) => {
        const p = server.fake.projects.get(r.project);
        return `${p?.personal ? 'private' : 'TEAM'} ${p?.remote ?? r.project}: ${r.deleted ? 'deleted ' : ''}${JSON.stringify(r.data)}`;
      });
  /** The notes with a word on a computer, their state, and what waits to go of them. */
  const state = (who: Computer, word: string) =>
    (
      who.memory.db
        .prepare(
          `SELECT i.id, i.uid, i.text, i.status, i.superseded_by, i.share, i.private_to, i.project, i.author,
             (SELECT group_concat(o.team || ' in ' || ((o.due - ?) / 1000) || 's') FROM team_outbox o
               WHERE o.kind = 'note' AND o.uid = i.uid) AS waits,
             (SELECT group_concat(r.team || ' v' || r.version || CASE r.deleted WHEN 1 THEN ' deleted' ELSE '' END)
               FROM team_records r WHERE r.kind = 'note' AND r.uid = i.uid) AS known
           FROM items i WHERE instr(i.text, ?) > 0 ORDER BY i.id`,
        )
        .all(Date.now(), word) as Record<string, unknown>[]
    ).map(
      (r) =>
        `#${String(r.id)} "${String(r.text)}" ${String(r.status)}${r.superseded_by ? `→#${String(r.superseded_by)}` : ''} share=${String(r.share)}${r.private_to ? `/${String(r.private_to)}` : ''} project=${String(r.project)} waits=[${String(r.waits ?? '')}] known=[${String(r.known ?? '')}]${r.author ? ` author=${String(r.author)}` : ''}`,
    );
  const share = (who: Computer, id: number) =>
    who.memory.items.get(id)?.share as string | undefined;
  /** Each project this computer syncs. */
  const places = (who: Computer) =>
    who.sync
      .allProjects()
      .map((p) => `${p.remote}=${p.id} ${p.personal ? 'private' : 'TEAM'} (${p.project})`);
  const texts = (who: Computer, cwd: string) =>
    who.memory.items
      .list({ project: who.memory.project(cwd).id, kind: 'project', limit: 100 })
      .map((n) => n.text)
      .sort();
  const until = async (check: () => unknown, what: string) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 15));
    if (!check()) throw new Error(`timed out waiting for ${what}`);
  };
  /** Until nothing more is asked of the server (a project may be joining on its own). */
  const quiet = async () => {
    for (let same = 0, seen = -1; same < 5; ) {
      const now = server.fake.seen.length;
      same = now === seen ? same + 1 : 0;
      seen = now;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const close = async () => {
    for (const one of computers) {
      one.sync.stop();
      one.memory.close();
    }
    await server.close();
    await dir.cleanup();
  };
  /** `mypi logout`, and `mypi login` as the same person. */
  const links = new Map<Computer, { link: TeamLink; token: string }>();
  const signOut = async (who: Computer, token: string) => {
    const [state, config] = [join(who.root, 'state'), join(who.root, 'config')];
    const link = (await readLink(state))!;
    links.set(who, { link, token });
    await deleteToken(config, link.server);
    await removeLink(state);
    await who.route('/team/reload');
  };
  const signIn = async (who: Computer) => {
    const [state, config] = [join(who.root, 'state'), join(who.root, 'config')];
    const { link, token } = links.get(who)!;
    await saveToken(config, link.server, token);
    await writeLink(state, link);
    await who.route('/team/reload');
    still(who);
  };
  return {
    dir: dir.path,
    server,
    fake: server.fake,
    a,
    b,
    call,
    repo,
    folder,
    computer,
    still,
    note,
    due,
    settle,
    teamHas,
    serverHas,
    state,
    share,
    places,
    texts,
    signOut,
    signIn,
    until,
    quiet,
    close,
    computers,
  };
}
export type StillWorld = Awaited<ReturnType<typeof stillWorld>>;

/** MyPi Cloud: Ann and Ben are in the team Acme. `api`: Ben made github.com/acme/api a project of the team. */
export async function cloudWorld({ api: withApi = false }: { api?: boolean } = {}) {
  const w = await stillWorld({ cloud: true });
  const team = await w.call<{ id: string; slug: string }>(w.b.token, 'POST', 'teams', {
    name: 'Acme',
  });
  await w.server.joinTeam!(team.id, w.a.id);
  const teamProject = async (name = 'api') =>
    (
      await w.call<{ id: string }>(w.b.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        team: team.id,
      })
    ).id;
  const project = withApi ? await teamProject() : '';
  return { ...w, team, teamProject, project };
}
/** A team's own server: nobody has a private workspace. Ben shared github.com/acme/api, and Ann is in it. */
export async function ownWorld({ joined = true }: { joined?: boolean } = {}) {
  const w = await stillWorld();
  const project = (
    await w.call<{ id: string }>(w.b.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
    })
  ).id;
  const join = () => w.fake.addMember(project, w.a.id);
  if (joined) join();
  return { ...w, project, join };
}
