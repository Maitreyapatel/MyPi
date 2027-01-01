import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { addEpisode, forgetIdentities, type Memory } from '@mypi/memory';
import type { TeamRecord } from '@mypi/protocol';
import { TeamError } from '@mypi/team';
import { startBackend, type Backend } from './backend.js';
import type { FakeTeamServer } from './fake-team-server.js';
import { teamPerson } from './team-person.js';
import { git, gitRepo, tempDir } from './tmp.js';

export type Computer = Awaited<ReturnType<typeof teamPerson>>;

/** Ann, who has a private workspace on a server, and her computers: each with folders and a memory of its own. */
export async function annsComputers() {
  const dir = await tempDir();
  forgetIdentities();
  const server: Backend & { fake?: FakeTeamServer } = await startBackend(dir.path, 'MyPi Cloud', {
    privateWorkspaces: true,
  });
  const ann = await server.person('Ann', 'ann@example.com');
  const computers: Computer[] = [];
  /** Each computer signs in once, and keeps its token. */
  const tokens = new Map<string, string>();
  const tokenOf = (name: string) => {
    const token = tokens.get(name) ?? (tokens.size ? server.signIn?.(ann.id) : null) ?? ann.token;
    tokens.set(name, token);
    return token;
  };
  const computer = async (
    name: string,
    before?: (memory: Memory) => void,
    token = tokenOf(name),
  ) => {
    const made = await teamPerson(dir.path, server.base, name, token, dir.path, {
      setup: (_routes, memory) => before?.(memory),
    });
    computers.push(made);
    return made;
  };
  const at = (...path: string[]) => join(dir.path, 'files', ...path);
  return {
    server,
    ann,
    computer,
    at,
    /** The token each computer signed in with. */
    tokens: () => [...tokens.values()],
    /** A plain folder. */
    folder: (...path: string[]) => {
      mkdirSync(at(...path), { recursive: true });
      return at(...path);
    },
    /** A repository, with this address when it is given one. */
    repository: async (remote: string | null, ...path: string[]) => {
      const made = await gitRepo(at(...path), { 'a.txt': path.join('/') });
      if (remote) git(made, 'remote', 'add', 'origin', `git@${remote.replace('/', ':')}.git`);
      return made;
    },
    /** A copy of a repository as another computer has it. */
    clone: (from: string, remote: string | null, ...path: string[]) => {
      git(dir.path, 'clone', '-q', from, at(...path));
      if (remote)
        git(at(...path), 'remote', 'set-url', 'origin', `git@${remote.replace('/', ':')}.git`);
      return at(...path);
    },
    /** This computer goes: what it has stays on its disk. */
    stop: (who: Computer) => {
      computers.splice(computers.indexOf(who), 1);
      who.sync.stop();
      who.memory.close();
    },
    close: async () => {
      for (const one of computers.splice(0)) {
        one.sync.stop();
        one.memory.close();
      }
      await server.close();
      await dir.cleanup();
    },
    /** The words of the notes that are on the server: hers, in any project, and those of `me:`. */
    words: (kind: TeamRecord['kind'] = 'note') =>
      server
        .records()
        .filter((r) => r.kind === kind && !r.deleted)
        .map((r) => String(r.data.text ?? r.data.summary))
        .sort(),
  };
}
export const note = (who: Computer, folder: string, text: string) =>
  who.memory.items.add(
    { kind: 'project', type: 'fact', project: who.memory.project(folder).id, text, source: 'user' },
    'user',
  );
export const notesIn = (who: Computer, folder: string) =>
  who.memory.items
    .list({ project: who.memory.project(folder).id, kind: 'project', limit: 50 })
    .map((n) => n.text)
    .sort();
/** The words of her notes that count at this computer: not those that were corrected, or marked wrong. */
export const inUse = (who: Computer) =>
  who.memory.db
    .prepare(
      `SELECT text FROM items WHERE kind = 'project' AND author IS NULL AND status IN ('active', 'pinned') ORDER BY text`,
    )
    .all()
    .map((row) => String(row.text));
/** Its lid is closed: what happens elsewhere does not reach it, until it looks (`settle`). */
export function asleep(who: Computer) {
  const inner = who.sync as unknown as { abort: AbortController; timer: NodeJS.Timeout };
  inner.abort.abort();
  clearInterval(inner.timer);
}
/** It has no network. Returns how it gets it back. */
export function offline(who: Computer) {
  const server = who.sync.api!;
  const { request } = server;
  server.request = (() => Promise.reject(new TeamError(0, 'offline'))) as never;
  return () => void (server.request = request);
}
/** What a session in this folder did, as an agent leaves it behind. */
export const session = (who: Computer, folder: string, did: string) =>
  addEpisode(who.memory.db, {
    project: who.memory.project(folder).id,
    session: `s-${did}`,
    source: 'extract',
    started: 1,
    ended: 2,
    goal: null,
    summary: did,
    decisions: [],
    openThreads: [],
    nextStep: null,
  });
/** An agent works there. Folders are looked at anew, as after a minute. */
export async function work(who: Computer, folder: string) {
  forgetIdentities();
  await who.route('/session/start', { cwd: folder });
}
/** Everything that waits goes, and everybody hears of it. */
export async function settle(...all: Computer[]) {
  for (let i = 0; i < 3; i++)
    for (const who of all) {
      who.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
      await who.sync.sync().catch(() => {});
    }
}
/** What MyPi told the person at this computer of projects that are off. */
export const told = (who: Computer) =>
  who.emitted
    .filter((e) => e.type === 'notify')
    .map((e) => String(e.message))
    .filter((message) =>
      /no longer syncs|does not sync|is off again|while it was off/.test(message),
    );
export const where = async (who: Computer, folder: string) =>
  (
    (await who.route('/cloud/status', { cwd: folder })) as {
      here: { synced: string | null; off: boolean; why: string | null; personal: boolean };
    }
  ).here;
