// A team rule's three numbers (0.34, STEP2 R9) where a note is shown: the background service's
// `/memory/get` and `/memory/list`, and a project's notes, give each team rule its `use`; `mypi memory
// show` and the web app's rows say it in one line. The team's sums when its server gave some, else
// this computer's own counts "on this computer". Never on another note, never about a person.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory, projectHub, reachNote, recordCitations, setNoteUse } from '@mypi/memory';
import type { MemoryItem } from '@mypi/shared';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { itemDetail } from '../../apps/mypi/src/output.js';
import { ruleUseText } from '../../apps/web/src/memories/record.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let route: <T>(path: string, body: Record<string, unknown>) => T;
let repo: string;
let project: string;

/** A project row as sync leaves it: a team's (personal 0) or your private workspace's (1). */
const synced = (local: string, remote: string, personal: 0 | 1) =>
  memory.db
    .prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES (?, ?, ?, ?, 'member', 1, ?, 't_acme')`,
    )
    .run(`s_${local}`, local, local, remote, personal);
/** A teammate's note, as it arrives by sync. */
const theirs = (uid: string, where: string, text: string, type = 'convention') =>
  memory.items.applyRemote(
    uid,
    {
      project: where,
      text,
      type: type as MemoryItem['type'],
      status: 'active',
      supersededBy: null,
      held: false,
      author: 'u_ann',
      created: Date.now(),
    },
    'test',
  )!;
/** An own note, already sent to the team. */
const mine = (text: string, where = repo) => {
  const item = memory.remember(text, { cwd: where, kind: 'project', type: 'convention' });
  memory.db.prepare("UPDATE items SET share = 'shared' WHERE id = ?").run(item.id);
  return item;
};
const used = (id: number, session: string, cited = 0) => {
  reachNote(memory.db, session, id, 'edit');
  for (let i = 0; i < cited; i++) recordCitations(memory.db, session, [`m:${id}`]);
};
const get = (id: number) => route<MemoryItem>('/memory/get', { id });

beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  memory.db.prepare("INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann')").run();
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  project = memory.project(repo).id;
  synced(project, 'github.com/acme/api', 0);
  synced('handbook:t_acme', 'handbook:t_acme', 0);
  const routes = new Map<string, (body: Record<string, unknown>) => unknown>();
  const context = {
    memory,
    routes,
    jobs: { queue: async () => undefined, extractSoon: () => {} },
    events: { emit: () => {}, on: () => () => {} },
  } as unknown as DaemonContext;
  memoryRoutes(context);
  route = <T>(path: string, body: Record<string, unknown>) => routes.get(path)!(body) as T;
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});

describe("a team rule's three numbers", () => {
  it("are the team's sums where its server gave some, else this computer's own counts", () => {
    const summed = theirs('n_reset', project, 'Reset the database for each test file.');
    const counted = theirs('n_names', 'handbook:t_acme', 'Name each test after the behaviour.');
    const quiet = mine('Keep fixtures small.');
    setNoteUse(memory.db, 'n_reset', { reached: 14, cited: 3, again: 1 });
    used(counted, 'claude:s1', 1);
    used(counted, 'codex:s2');
    expect(get(summed).use).toEqual({ reached: 14, cited: 3, again: 1, here: false });
    expect(get(counted).use).toEqual({ reached: 2, cited: 1, again: null, here: true });
    // Nothing counted and no sums: nothing to show.
    expect(get(quiet.id).use).toBeNull();
    // The rows and `mypi memory show` say it in the same line.
    expect(ruleUseText(get(summed))).toBe('Reached 14 · Cited 3 · Said again 1');
    expect(ruleUseText(get(counted))).toBe('Reached 2 · Cited 1 on this computer');
    expect(itemDetail(get(summed))).toContain('  Reached 14 · Cited 3 · Said again 1');
    expect(itemDetail(get(counted))).toContain('  Reached 2 · Cited 1 on this computer');
    expect(itemDetail(get(quiet.id)).join('\n')).not.toContain('Reached');
    // The project's notes, its list, and all notes carry them too.
    const hub = projectHub(memory.db, project);
    const notes = hub.groups.flatMap((g) => g.notes);
    expect(notes.find((n) => n.id === summed)?.use).toMatchObject({ reached: 14 });
    const list = route<MemoryItem[]>('/memory/list', { everywhere: true });
    expect(list.find((n) => n.id === counted)?.use).toMatchObject({ reached: 2, here: true });
  });

  it('only a convention the team shares is a team rule', () => {
    const fact = theirs('n_port', project, 'The API listens on port 8080.', 'fact');
    // A private workspace's convention, one kept on this computer, and a note about you.
    synced('git:solo', 'github.com/ann/solo', 1);
    const solo = theirs('n_solo', 'git:solo', 'Keep commits small.');
    const kept = mine('Use the old flag on staging.');
    memory.db.prepare("UPDATE items SET share = 'private' WHERE id = ?").run(kept.id);
    const about = memory.remember('Ann prefers short answers.', { cwd: repo, kind: 'profile' });
    for (const id of [fact, solo, kept.id, about.id]) {
      used(id, 'claude:s1', 1);
      setNoteUse(memory.db, memory.items.require(id).uid!, { reached: 5, cited: 5, again: 5 });
      expect(get(id).use, `#${id}`).toBeUndefined();
      expect(ruleUseText(get(id))).toBeNull();
      expect(itemDetail(get(id)).join('\n')).not.toContain('Reached');
    }
  });
});
