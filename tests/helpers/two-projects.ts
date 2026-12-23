// The case every decision of threads is held against (0.35, STEP3): Ann does UI in acme/web, Ben does
// backend in acme/api. They are in one team and share no project. Chen works with Ben in acme/api, and
// Dara owns the team. Each has a computer with the team plugin of the background service.
import type { Threads } from '@mypi/team';
import type { ThreadItem, ThreadPage, ThreadView } from '@mypi/shared';
import { api, type Backend } from './backend.js';
import { pushAll } from './push.js';
import { teamPerson } from './team-person.js';

export const API = 'github.com/acme/api';
export const WEB = 'github.com/acme/web';
export type Computer = Awaited<ReturnType<typeof teamPerson>> & { threads: Threads };
type Who = 'ann' | 'ben' | 'chen' | 'dara';

export async function twoProjects(dir: string, server: Backend) {
  const made: Computer[] = [];
  /** A computer of someone, signed in with one of their tokens. */
  const computer = async (name: string, token: string): Promise<Computer> => {
    const person = await teamPerson(dir, server.base, name, token, dir);
    const one: Computer = {
      ...person,
      threads: person.sync.threads!,
      // A route that refuses at once is a refusal like any other here.
      route: (path, body) => Promise.resolve().then(() => person.route(path, body)),
    };
    made.push(one);
    return one;
  };
  const accounts = {} as Record<Who, { token: string; id: string }>;
  for (const name of ['Dara', 'Ann', 'Ben', 'Chen'])
    accounts[name.toLowerCase() as Who] = await server.person(
      name,
      `${name.toLowerCase()}@example.com`,
    );
  const as = <T>(who: Who, method: string, path: string, body?: unknown) =>
    api<T>(server.base, accounts[who].token, method, path, body, 3).then((r) => r.body);
  const team = (await as<{ id: string }>('dara', 'POST', 'teams', { name: 'Acme' })).id;
  for (const who of ['ann', 'ben', 'chen'] as const) await server.joinTeam!(team, accounts[who].id);
  const project = async (who: Who, name: string, without: Who[]) => {
    const { id } = await as<{ id: string }>(who, 'POST', 'projects', {
      name,
      remote: `github.com/acme/${name}`,
      team,
    });
    // An open team gives everyone each project: these leave it again.
    for (const other of without)
      await as(other, 'DELETE', `projects/${id}/members/${accounts[other].id}`, {});
    return id;
  };
  const web = await project('ann', 'web', ['ben', 'chen', 'dara']);
  const apiProject = await project('ben', 'api', ['ann', 'dara']);
  const people = {} as Record<Who, Computer>;
  for (const who of ['ann', 'ben', 'chen', 'dara'] as const)
    people[who] = await computer(who, accounts[who].token);
  return {
    ...people,
    accounts,
    team,
    web,
    api: apiProject,
    as,
    computer,
    /** Turn someone's MyPi on for the team, and wait until the server has their rules. */
    async on(who: Computer, patch: Record<string, unknown> = {}) {
      await who.route('/team/agent/switch', { on: true, ...patch });
      await who.sync.sync();
    },
    /** Someone shares a note in a project of theirs. */
    async share(who: Computer, text: string, key = API) {
      const row = who.sync.allProjects().find((p) => p.remote === key)!;
      const item = who.memory.items.add(
        { kind: 'project', type: 'fact', project: row.project, text, source: 'user' },
        'user',
      );
      who.memory.db.prepare("UPDATE items SET share = 'shared' WHERE id = ?").run(item.id);
      who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
      await pushAll(who.sync);
      return item.id;
    },
    /** A note someone keeps to their own computers. */
    keepBack(who: Computer, text: string, key = API) {
      const row = who.sync.allProjects().find((p) => p.remote === key)!;
      const item = who.memory.items.add(
        { kind: 'project', type: 'fact', project: row.project, text, source: 'user' },
        'user',
      );
      return who.memory.items.update(
        item.id,
        { share: 'private', privateTo: 'me' } as never,
        'private',
        'user',
      ).id;
    },
    async close() {
      for (const one of made.splice(0)) {
        one.sync.stop();
        one.memory.close();
      }
    },
  };
}
export type TwoProjects = Awaited<ReturnType<typeof twoProjects>>;

export const list = async (who: Computer, body: Record<string, unknown> = { all: true }) =>
  (await who.route<{ threads: ThreadItem[] }>('/threads/list', body)).threads;
export const page = (who: Computer, id: string) => who.route<ThreadPage>('/threads/get', { id });
export const read = (who: Computer, id: string) =>
  who.route<ThreadView>('/threads/read', { id, agent: 'claude-code' });
/** What someone hears of when a call fails. */
export const refusal = (call: Promise<unknown>) =>
  call.then(
    () => 'it was taken',
    (error: Error) => error.message,
  );
/** Wait until something holds, by asking again: the live channel brings most of it in milliseconds. */
export async function until<T>(
  what: () => T | Promise<T>,
  ms = 8000,
): Promise<NonNullable<Exclude<T, false>>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await what();
    if (value) return value as NonNullable<Exclude<T, false>>;
    if (Date.now() > end) throw new Error(`It did not happen in ${ms} ms: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
