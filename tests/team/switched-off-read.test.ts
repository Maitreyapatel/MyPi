import { TeamError } from '@mypi/team';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '../helpers/backend.js';
import { git } from '../helpers/tmp.js';
import {
  annsComputers,
  asleep,
  inUse,
  note,
  notesIn,
  offline,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// `mypi cloud off` deletes the copy on the server, and she reads "Your notes stay on them" (0.35.8). So this computer reads
// all of that copy first: some of it may be on no computer yet, or on one that is gone.
let ann: Awaited<ReturnType<typeof annsComputers>>;
let desk: Computer;
let at = '';
const SITE = 'github.com/acme/site';
const HERE = 'Written at the desk';
const PHONE = 'Written on the phone';
beforeEach(async () => {
  ann = await annsComputers();
  desk = await ann.computer('desk');
  at = await ann.repository(SITE, 'desk', 'site');
  note(desk, at, HERE);
  await work(desk, at);
  await settle(desk);
  asleep(desk);
});
afterEach(() => ann.close());

/** She writes a note in the browser. */
async function onThePhone(project = desk.sync.projects()[0]!.id) {
  const patch = { type: 'fact', status: 'active', supersededBy: null, source: 'manual' };
  const { body } = await api<{ results: { ok: boolean }[] }>(
    ann.server.base,
    ann.ann.token,
    'POST',
    'push',
    {
      ops: [
        {
          opId: 'op-from-the-browser',
          kind: 'note',
          uid: 'n_fromthebrowser',
          project,
          patch: { ...patch, text: PHONE, learned: 1 },
        },
      ],
    },
    3,
  );
  expect(body.results[0]).toMatchObject({ ok: true });
  expect(ann.words()).toEqual([HERE, PHONE]);
}

it('a note from the browser, that no computer has yet', async () => {
  await onThePhone();
  // The first thing that she says at the desk, which was closed until now.
  await desk.route('/cloud/off', { cwd: at });
  expect(ann.words()).toEqual([]);
  expect(inUse(desk)).toEqual([HERE, PHONE]);
  await desk.route('/cloud/on', { cwd: at });
  await settle(desk);
  expect(ann.words()).toEqual([HERE, PHONE]);
});

it('what she keeps, and the summary of a session, from a laptop that is gone', async () => {
  const lap = await ann.computer('lap');
  const copy = ann.clone(at, SITE, 'lap', 'site');
  await work(lap, copy);
  const kept = note(lap, copy, 'Kept at the laptop');
  await lap.route('/memory/private', { id: kept.id });
  session(lap, copy, 'A session at the laptop');
  await settle(lap);
  expect(ann.words('summary')).toEqual(['A session at the laptop']);
  ann.stop(lap);
  await desk.route('/cloud/off', { cwd: at });
  expect([...ann.words(), ...ann.words('summary')]).toEqual([]);
  expect(inUse(desk)).toEqual(['Kept at the laptop', HERE]);
  await desk.route('/cloud/on', { cwd: at });
  await settle(desk);
  expect(ann.words()).toEqual(['Kept at the laptop', HERE]);
  expect(ann.words('summary')).toEqual(['A session at the laptop']);
});

it('where it cannot be read, it is off here, and the server keeps its copy until it was', async () => {
  await onThePhone();
  const { request } = desk.sync.api!;
  desk.sync.api!.request = (async (method: string, path: string, ...more: []) => {
    if (path.startsWith('pull')) throw new TeamError(502, 'The line is bad.');
    return request.call(desk.sync.api, method, path, ...more);
  }) as never;
  expect(await desk.route('/cloud/off', { cwd: at })).toMatchObject({ later: true });
  expect(await where(desk, at)).toMatchObject({ off: true, synced: null });
  expect(ann.words()).toEqual([HERE, PHONE]);
  desk.sync.api!.request = request;
  await settle(desk);
  expect(ann.words()).toEqual([]);
  expect(inUse(desk)).toEqual([HERE, PHONE]);
});

it('said without a network: it is read when the server hears of it', async () => {
  await onThePhone();
  const online = offline(desk);
  expect(await desk.route('/cloud/off', { cwd: at })).toMatchObject({ later: true });
  // Nothing of it goes meanwhile, and nothing is lost.
  note(desk, at, 'Written on the train');
  online();
  await settle(desk);
  expect(ann.words()).toEqual([]);
  expect(await where(desk, at)).toMatchObject({ off: true, synced: null });
  expect(inUse(desk)).toEqual([HERE, PHONE, 'Written on the train']);
});

it('on the day of the upgrade, when MyPi before 0.35.8 had switched it off, and the laptop brought it back', async () => {
  const [project] = desk.sync.projects();
  const { id } = desk.memory.project(at);
  ann.stop(desk);
  await onThePhone(project!.id);
  desk = await ann.computer('desk', (memory) => {
    memory.db
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('cloud.off', ?)")
      .run(JSON.stringify([id]));
    memory.db.exec('DELETE FROM team_projects; DELETE FROM team_records;');
  });
  await settle(desk);
  expect(ann.words()).toEqual([]);
  expect(inUse(desk)).toEqual([HERE, PHONE]);
});

it('a folder that became a repository here, and that the laptop, which is gone, had brought back as the folder', async () => {
  const at = ann.folder('desk', 'draft');
  note(desk, at, 'Written in the folder');
  await work(desk, at);
  await settle(desk);
  const lap = await ann.computer('lap');
  const copy = ann.folder('lap', 'draft');
  await work(lap, copy);
  await lap.route('/cloud/link', { cwd: copy });
  await settle(lap, desk);
  expect(inUse(lap)).toContain('Written in the folder');
  await desk.route('/cloud/off', { cwd: at });
  await settle(lap);
  git(at, 'init', '-q');
  git(at, 'config', 'user.email', 'a@b.c');
  git(at, 'config', 'user.name', 'a');
  git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(at, 'remote', 'add', 'origin', 'git@github.com:acme/draft.git');
  await work(desk, at);
  await settle(desk);
  await desk.route('/cloud/on', { cwd: at });
  await settle(desk, lap, desk);
  // The laptop has the plain folder still. She works there, and MyPi says that it syncs.
  await work(lap, copy);
  note(lap, copy, 'Written at the laptop');
  await settle(lap, desk);
  expect(ann.words()).toContain('Written at the laptop');
  ann.stop(lap);
  await desk.route('/cloud/off', { cwd: at });
  expect(ann.words()).toEqual([HERE]);
  // It is with the others of the project.
  expect(notesIn(desk, at)).toEqual(['Written at the laptop', 'Written in the folder']);
});

it('a note that comes in between: the server deletes nothing unread, and this computer reads once more', async (ctx) => {
  const { fake } = ann.server;
  if (!fake) return ctx.skip();
  let late = true;
  fake.cut = (_, path) => {
    if (path === 'switches' && late) {
      late = false;
      const first = [...fake.records.values()].find((r) => r.data.text === HERE)!;
      const next = {
        ...first,
        uid: 'n_late',
        seq: first.seq + 1000,
        data: { ...first.data, text: PHONE },
      };
      fake.records.set(`${first.project}/note/n_late`, next);
      (fake as unknown as { seq: number }).seq += 1000;
    }
    return null;
  };
  expect(await desk.route('/cloud/off', { cwd: at })).toEqual({ name: 'site', deleted: true });
  const says = fake.seen.filter((call) => call.path === 'switches');
  expect(says).toHaveLength(2);
  expect(ann.words()).toEqual([]);
  expect(inUse(desk)).toEqual([HERE, PHONE]);
});

it('the result of a run, of a laptop that is gone, comes back with "on"', async () => {
  const project = desk.sync.projects()[0]!.id;
  const run = {
    name: 'speed',
    kind: 'explore',
    state: 'done',
    goal: 'Fast',
    report: 'Twice as fast',
  };
  const ops = [
    { opId: 'op-of-the-laptop', kind: 'run', uid: `${ann.ann.id}:r1`, project, patch: run },
  ];
  await api(ann.server.base, ann.ann.token, 'POST', 'push', { ops }, 3);
  await settle(desk);
  const results = () =>
    ann.server.records().flatMap((r) => (r.kind === 'run' && !r.deleted ? [r.data.report] : []));
  expect(results()).toEqual(['Twice as fast']);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk);
  expect(results()).toEqual([]);
  await desk.route('/cloud/on', { cwd: at });
  await settle(desk);
  expect(results()).toEqual(['Twice as fast']);
});
