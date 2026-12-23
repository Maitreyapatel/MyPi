// Ann with one or two computers, her teammate Ben, and a server that gives everyone a private workspace:
// where a text is, on the server and on a computer, whatever way it took (0.34.2).
import { join } from 'node:path';
import type { MemoryItem } from '@mypi/shared';
import { api, standInBackend } from './backend.js';
import { teamPerson, type TeamPersonOptions } from './team-person.js';
import { git, gitRepo, tempDir } from './tmp.js';

export type Computer = Awaited<ReturnType<typeof teamPerson>>;
export interface WorldOptions {
  /** `team`: Acme has the repository from the start. `private`: it is in Ann's private workspace. */
  start?: 'team' | 'private';
}
/** Everything a computer holds, each table as text. The full-text indexes repeat the tables. */
export function tables(who: Computer): { name: string; text: string }[] {
  const names = who.memory.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'")
    .all() as { name: string }[];
  return names.map(({ name }) => ({
    name,
    text: JSON.stringify(
      who.memory.db.prepare(`SELECT * FROM "${name}"`).all(),
      (_key, value: unknown) =>
        value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : value,
    ),
  }));
}

export async function keptWorld({ start = 'team' }: WorldOptions = {}) {
  const dir = await tempDir('mypi-kept-');
  const server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const a = await server.person('Ann', 'a@example.com');
  const b = await server.person('Ben', 'b@example.com');
  const call = async <T>(token: string, method: string, path: string, body?: unknown) =>
    (await api<T>(server.base, token, method, path, body, 3)).body;
  const team = await call<{ id: string; slug: string }>(b.token, 'POST', 'teams', { name: 'Acme' });
  await server.joinTeam!(team.id, a.id);
  /** A project of the team, made by Ben: Ann is in it too. */
  const teamProject = async (name: string) =>
    (
      await call<{ id: string }>(b.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        team: team.id,
      })
    ).id;
  const project = start === 'team' ? await teamProject('api') : '';
  const computers: Computer[] = [];
  /** One more computer of Ann's, or Ben's. */
  const computer = async (name: string, token = a.token, options: TeamPersonOptions = {}) => {
    const made = await teamPerson(dir.path, server.base, name, token, repo, options);
    computers.push(made);
    return made;
  };
  const add = (who: Computer, text: string, extra: Record<string, unknown> = {}): MemoryItem =>
    who.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project: who.memory.project(repo).id,
        text,
        source: 'user',
        ...extra,
      } as never,
      'user',
    );
  const about = (who: Computer, text: string) =>
    add(who, text, { kind: 'profile', type: 'preference', project: null });
  /** What waits goes now, not after its delay. */
  const due = (who: Computer) => who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  /** Everything goes that is going to, and everyone has it. */
  const settle = async (...who: Computer[]) => {
    for (let i = 0; i < 3; i++)
      for (const one of who.length ? who : computers) {
        due(one);
        await one.sync.sync();
      }
  };
  /** What stands in a project that teammates can read. */
  const teamRecords = () =>
    server.records().filter((r) => server.fake.projects.get(r.project)?.personal !== true);
  /** The project of the folder joins Ann's private workspace. */
  const join_ = async (who: Computer, cwd = repo) => {
    const had = who.sync.projects().length;
    await who.route('/session/start', { cwd, session: 's1' });
    await until(() => who.sync.projects().length > had, 'the project to join');
  };
  /** Where a text is that no teammate may have. Nothing: nowhere. */
  const leaks = (text: string, ben?: Computer) => [
    ...teamRecords()
      .filter((r) => JSON.stringify(r).includes(text))
      .map((r) => `the team's records: a ${r.deleted ? 'deleted ' : ''}${r.kind}`),
    ...[...server.fake.cards.values()]
      .filter((card) => JSON.stringify(card).includes(text))
      .map(() => 'a card on a pull request'),
    ...(ben
      ? tables(ben)
          .filter((t) => t.text.includes(text))
          .map((t) => `Ben's ${t.name}`)
      : []),
  ];
  const close = async () => {
    for (const one of computers) {
      one.sync.stop();
      one.memory.close();
    }
    await server.close();
    await dir.cleanup();
  };
  return {
    dir: dir.path,
    server,
    fake: server.fake,
    repo,
    a,
    b,
    team,
    project,
    computers,
    call,
    teamProject,
    computer,
    add,
    about,
    due,
    settle,
    teamRecords,
    join: join_,
    leaks,
    close,
  };
}
export type KeptWorld = Awaited<ReturnType<typeof keptWorld>>;
export const until = async (check: () => unknown, what: string) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  if (!check()) throw new Error(`timed out waiting for ${what}`);
};
/** The note of this text on a computer, the newest that is not replaced. */
export function noteOf(who: Computer, text: string): MemoryItem | undefined {
  const row = who.memory.db
    .prepare('SELECT id FROM items WHERE instr(text, ?) > 0 ORDER BY id DESC')
    .get(text) as { id: number } | undefined;
  return row && who.memory.items.get(row.id);
}
