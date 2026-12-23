import { describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addEpisode,
  consolidateWithModel,
  curateScope,
  forgetIdentities,
  keptOf,
  mergeProjects,
} from '@mypi/memory';
import { mergeOp, type PushOp } from '@mypi/protocol';
import type { MemoryItem, UserError } from '@mypi/shared';
import { onceKeptLine, toHerself } from '@mypi/team';
import { fakeLlm } from '../helpers/fake-llm.js';
import {
  keptWorld,
  noteOf,
  until,
  type Computer,
  type KeptWorld,
  type WorldOptions,
} from '../helpers/kept-world.js';
import { assistantMsg, git, gitRepo, userMsg, writeSession } from '../helpers/tmp.js';
import { evidenceRoutes } from '../../apps/mypi/src/daemon/evidence-route.js';
import { readRoutes } from '../../apps/mypi/src/daemon/research-read.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { memoryTool } from '../../packages/assistant/src/tools-memory.js';
import { Actions } from '../../packages/assistant/src/actions.js';

// A note Ann keeps from her team, or one about her, reaches Ben by no way (0.34.2): not in the team's
// records, not on a card, and not on his computer, his history included. Each case is one way a note
// changes place, owner or form. F1 to F14 are the names of the review that found them.
type Run = (w: KeptWorld) => Promise<void>;
const cases =
  (test: typeof it.concurrent) =>
  (name: string, run: Run, options: WorldOptions = {}) =>
    test(
      name,
      async () => {
        const w = await keptWorld(options);
        try {
          await run(w);
        } finally {
          await w.close();
        }
      },
      60_000,
    );
const holds = cases(it.concurrent);
const PRIVATE: WorldOptions = { start: 'private' };
const WAYS = [
  ['to her computers', '/memory/private', 'me'],
  ['on this computer', '/memory/here', 'here'],
] as const;

const state = (who: Computer, id: number) => {
  const item = who.memory.items.get(id);
  return item ? keptOf(item) : 'gone';
};
const batchOf = (who: Computer, item: number, op: string) =>
  who.memory.items.journal(200).find((j) => j.item === item && j.op === op)!.batch;
const share = (w: KeptWorld, who: Computer) =>
  who.route('/team/share', { cwd: w.repo, team: w.team.slug });
/** The daemon's own memory routes, as agents and the command line reach them. */
const withMemoryRoutes = {
  setup: (routes: Map<string, (b: Record<string, unknown>) => unknown>, memory: unknown) =>
    memoryRoutes({
      memory,
      routes,
      events: { emit: () => undefined, on: () => undefined },
      log: () => undefined,
      jobs: { queue: async () => undefined, extractSoon: () => undefined },
    } as unknown as DaemonContext),
};
const withEvidence = {
  setup: (routes: Map<string, (b: Record<string, unknown>) => unknown>, memory: unknown) =>
    evidenceRoutes(
      {
        memory,
        routes,
        log: () => undefined,
        jobs: { queue: async (_name: string, work: () => Promise<unknown>) => work() },
        resolveSession: () => undefined,
      } as unknown as DaemonContext,
      { freshMs: 15_000 },
    ),
};
/** One session is learned from, and the model answers with these changes. */
async function learn(w: KeptWorld, who: Computer, turns: [string, string], ops: object[]) {
  await writeSession(join(who.root, 'sessions'), 's1', w.repo, [
    userMsg(turns[0]),
    assistantMsg(turns[1]),
  ]);
  await who.memory.index();
  return who.memory.extract(
    's1',
    fakeLlm([() => JSON.stringify({ ops, episode: { summary: 'Worked on it.' } })]),
  );
}
/** What MyPi 0.33 and 0.34 send for a note they changed while it was kept elsewhere. */
const olderPush = (w: KeptWorld, uid: string, text: string, more: Record<string, unknown> = {}) =>
  w.call(w.a.token, 'POST', 'push', {
    ops: [
      {
        opId: `older-${uid.slice(-8)}`,
        kind: 'note',
        uid,
        project: w.project,
        patch: {
          text,
          type: 'fact',
          status: 'active',
          supersededBy: null,
          source: 'manual',
          learned: Date.now(),
          ...more,
        },
        before: null,
        unkeep: true,
      },
    ],
  });

describe('a project of the private workspace goes to a team', () => {
  /** Ann's desktop has an open note and one she kept to her computers. */
  const kept = async (w: KeptWorld, route = '/memory/private') => {
    const desk = await w.computer('desk');
    w.add(desk, 'Open note');
    const note = w.add(desk, 'QUARTZ is sold in March');
    await w.join(desk);
    await w.settle();
    await desk.route(route, { id: note.id });
    await w.settle();
    return { desk, note };
  };
  const hidden = (w: KeptWorld, ben: Computer, ...words: string[]) => {
    for (const word of words) expect(w.leaks(word, ben), word).toEqual([]);
    expect(noteOf(ben, 'Open note')).toBeTruthy();
  };

  holds(
    'F2: a note kept to her computers stands in her own project only, not in that of the folder',
    async (w) => {
      const { desk, note } = await kept(w);
      const places = w.server
        .records()
        .filter((r) => JSON.stringify(r).includes('QUARTZ'))
        .map((r) => w.fake.projects.get(r.project)?.remote);
      expect(places).toEqual(['me:']);
      expect(state(desk, note.id)).toBe('me');
    },
    PRIVATE,
  );
  holds(
    'F2: what an older MyPi left standing there moves once, quietly, at the first sync',
    async (w) => {
      const desk = await w.computer('desk');
      const note = w.add(desk, 'QUARTZ is sold in March');
      await w.join(desk);
      await w.settle();
      desk.memory.db.prepare("UPDATE items SET private_to = 'me' WHERE id = ?").run(note.id);
      await w.settle();
      const places = w.server
        .records()
        .filter((r) => JSON.stringify(r).includes('QUARTZ'))
        .map((r) => w.fake.projects.get(r.project)?.remote);
      expect(places).toEqual(['me:']);
    },
    PRIVATE,
  );
  holds(
    'F2: kept on the desktop, moved from the laptop',
    async (w) => {
      const { desk, note } = await kept(w);
      const lap = await w.computer('lap');
      await lap.sync.sync();
      const preview = await lap.route<{ groups: { shared: { text: string }[] } }>(
        '/team/share/preview',
        { cwd: w.repo },
      );
      expect(preview.groups.shared.map((n) => n.text)).toEqual(['Open note']);
      await share(w, lap);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
      expect(state(desk, note.id)).toBe('me');
      expect(keptOf(noteOf(lap, 'QUARTZ')!)).toBe('me');
    },
    PRIVATE,
  );
  holds(
    'F2: pinned on the laptop since, moved from the desktop',
    async (w) => {
      const { desk, note } = await kept(w);
      const lap = await w.computer('lap');
      await lap.sync.sync();
      lap.memory.items.pin(noteOf(lap, 'QUARTZ')!.id, true, 'user');
      await w.settle(lap, desk);
      expect(state(desk, note.id)).toBe('me');
      expect(desk.memory.items.get(note.id)!.status).toBe('pinned');
      await share(w, desk);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
    },
    PRIVATE,
  );
  holds(
    'F2: kept notes that were corrected or retired since',
    async (w) => {
      const { desk, note } = await kept(w);
      const retired = w.add(desk, 'BASALT is retired');
      await desk.route('/memory/private', { id: retired.id });
      desk.memory.items.supersede(note.id, 'GRANITE is the new wording', 'user correction');
      desk.memory.items.update(retired.id, { status: 'retired' }, 'retire', 'user');
      await w.settle();
      await share(w, desk);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ', 'BASALT', 'GRANITE');
    },
    PRIVATE,
  );
  holds(
    'F2: a removal that fails stops the move, and says so',
    async (w) => {
      const desk = await w.computer('desk');
      w.add(desk, 'Open note');
      const note = w.add(desk, 'I sell QUARTZ in March', { type: 'preference' });
      await w.join(desk);
      await w.settle();
      w.fake.cut = (_method, path) => (path === 'push' ? 'before' : null);
      await expect(share(w, desk)).rejects.toThrow(/Nothing went to the team/);
      w.fake.cut = null;
      expect(w.fake.projects.get(desk.sync.projects()[0]!.id)?.personal).toBe(true);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      await share(w, desk);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
      expect(state(desk, note.id)).toBe('me');
    },
    PRIVATE,
  );
  holds(
    'F2: merged into a project of the team, from the laptop',
    async (w) => {
      const { desk, note } = await kept(w);
      await w.teamProject('web');
      const lap = await w.computer('lap');
      await lap.sync.sync();
      const [from, into] = [true, false].map(
        (personal) => lap.sync.projects().find((p) => p.personal === personal)!.project,
      );
      await lap.route('/team/merge', { from, into });
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
      expect(state(desk, note.id)).toBe('me');
    },
    PRIVATE,
  );
  holds(
    'F2: merged with everything she kept, corrected too',
    async (w) => {
      const { desk } = await kept(w);
      const here = w.add(desk, 'BASALT here only');
      const old = w.add(desk, 'GRANITE old words');
      await desk.route('/memory/here', { id: here.id });
      await desk.route('/memory/private', { id: old.id });
      await w.settle();
      desk.memory.items.supersede(old.id, 'MARBLE new words', 'user correction');
      await w.teamProject('web');
      await w.settle();
      const [from, into] = [true, false].map(
        (personal) => desk.sync.projects().find((p) => p.personal === personal)!.project,
      );
      await desk.route('/team/merge', { from, into });
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ', 'BASALT', 'GRANITE', 'MARBLE');
    },
    PRIVATE,
  );
  /** A result as the desktop put it into the private workspace, with words its agents read. */
  const RESULT = {
    name: 'speed',
    goal: 'Make the export faster',
    metric: 'seconds',
    baseline: 9,
    best: 4,
    verdict: null,
    playbook: [
      { section: 'worked', text: 'Sort before the export' },
      { section: 'note', text: 'QUARTZ is sold in March, so skip its export' },
    ],
    findings: ['The export reads twice', 'QUARTZ is sold in March'],
    report: '# speed\nThe export reads twice.\nQUARTZ is sold in March.\n',
  };
  const ran = (w: KeptWorld, who: Computer) => {
    who.memory.db
      .prepare(
        `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
         VALUES ('t1', 'speed', ?, ?, 'speed.md', 'h', '{}', 'loop', 'done', 'worktree', 1)`,
      )
      .run(who.memory.project(w.repo).id, w.repo);
    who.sync.put('run', `${who.id}:t1`, who.sync.projects()[0]!.id, toHerself(RESULT));
  };
  const runThere = (w: KeptWorld) =>
    w.teamRecords().find((r) => r.kind === 'run' && !r.deleted)?.data;
  holds(
    'F2: the result of a run in the private workspace stays, since the run read all her notes',
    async (w) => {
      const { desk } = await kept(w);
      ran(w, desk);
      await w.settle();
      await share(w, desk);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
      expect(runThere(w)).toBeUndefined();
    },
    PRIVATE,
  );
  holds(
    'F2: so does that of a run that another computer did',
    async (w) => {
      // Kept on the desktop only, so the laptop cannot tell whose words these are.
      const { desk } = await kept(w, '/memory/here');
      ran(w, desk);
      const lap = await w.computer('lap');
      await w.settle();
      await share(w, lap);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
      expect(runThere(w)).toBeUndefined();
    },
    PRIVATE,
  );
  holds(
    'a lesson that a run saved with words of a kept note stays, and what was made of it',
    async (w) => {
      const { desk } = await kept(w);
      // Saved by MyPi before 0.34.2, which did not look at it.
      const lesson = w.add(desk, 'speed: skip the QUARTZ export', { source: 'research:t1' });
      w.add(desk, 'speed: sort before the export', { source: 'research:t1' });
      const better = desk.memory.items.supersede(lesson.id, 'speed: skip it in March', 'extract');
      await w.settle();
      await share(w, desk);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      // All it learned stays (0.35): it read all her notes.
      hidden(w, ben, 'QUARTZ', 'skip', 'sort before');
      for (const note of [lesson, better]) expect(state(desk, note.id)).toBe('me');
    },
    PRIVATE,
  );
  holds(
    'a lesson of a run stays too when her other computer moves the project',
    async (w) => {
      const { desk } = await kept(w);
      const lesson = w.add(desk, 'speed: sort before the export', { source: 'research:t1' });
      const lap = await w.computer('lap');
      await w.settle();
      const there = noteOf(lap, 'sort before')!;
      const groups = await lap.route<{ groups: Record<string, { id: number }[]> }>(
        '/team/share/preview',
        { cwd: w.repo, team: w.team.slug },
      );
      expect(groups.groups.private!.map((note) => note.id)).toContain(there.id);
      await share(w, lap);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'sort before');
      expect([state(desk, lesson.id), state(lap, there.id)]).toEqual(['me', 'me']);
    },
    PRIVATE,
  );
  holds(
    'a kept note is on her other computer once its folder is known there',
    async (w) => {
      const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
      // Projects do not join by themselves here, so the folder has no key at first.
      desk.memory.updateSettings({ cloudSyncAll: false } as never);
      const folder = join(w.dir, 'notes');
      mkdirSync(folder);
      const note = w.add(desk, 'QUARTZ is sold in March', {
        project: desk.memory.project(folder).id,
      });
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      expect(noteOf(lap, 'QUARTZ')).toBeUndefined();
      await desk.route('/cloud/on', { cwd: folder });
      await w.settle();
      expect(noteOf(lap, 'QUARTZ')?.privateTo).toBe('me');
    },
    PRIVATE,
  );
  holds(
    'a note kept on this computer stays there when its project moves',
    async (w) => {
      const { desk, note } = await kept(w, '/memory/here');
      await share(w, desk);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
      expect(state(desk, note.id)).toBe('here');
    },
    PRIVATE,
  );
  holds(
    'F3: kept on this computer, then switched off and on, then shared with the team',
    async (w) => {
      const { desk, note } = await kept(w, '/memory/here');
      const lap = await w.computer('lap');
      await w.settle();
      await desk.route('/cloud/off', { cwd: w.repo });
      await desk.route('/cloud/on', { cwd: w.repo });
      await w.settle();
      expect(state(desk, note.id)).toBe('here');
      expect(JSON.stringify(w.server.records())).not.toContain('QUARTZ');
      expect(noteOf(lap, 'QUARTZ')).toBeUndefined();
      await share(w, desk);
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      hidden(w, ben, 'QUARTZ');
    },
    PRIVATE,
  );
  holds(
    'F3: a teammate makes the team project of the same repository',
    async (w) => {
      const { desk, note } = await kept(w, '/memory/here');
      const mine = w.add(desk, 'BASALT is hers');
      await desk.route('/memory/private', { id: mine.id });
      await w.settle();
      await w.teamProject('api');
      await w.settle();
      await desk.route('/team/share', { cwd: w.repo });
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
      expect(state(desk, note.id)).toBe('here');
      expect(state(desk, mine.id)).toBe('me');
    },
    PRIVATE,
  );
  holds(
    "F3: a repository without a remote gets that of a team's project",
    async (w) => {
      const desk = await w.computer('desk');
      const dir = await gitRepo(join(w.dir, 'plain'), { 'x.txt': 'x' });
      const project = desk.memory.project(dir).id;
      const here = w.add(desk, 'QUARTZ here', { project });
      const mine = w.add(desk, 'BASALT hers', { project });
      await desk.route('/memory/here', { id: here.id });
      await desk.route('/memory/private', { id: mine.id });
      w.add(desk, 'Open note', { project });
      await w.join(desk, dir);
      await w.settle();
      await w.teamProject('plain');
      await w.settle();
      git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/plain.git');
      forgetIdentities();
      await desk.route('/session/start', { cwd: dir });
      await until(() => desk.sync.projects().every((p) => !p.personal), 'the key to change');
      await w.settle();
      await desk.route('/team/share', { cwd: dir });
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
      expect(state(desk, here.id)).toBe('here');
    },
    PRIVATE,
  );
});

describe('a project the team has', () => {
  for (const [way, route, how] of WAYS) {
    holds(`F3: kept ${way}, she leaves the project and comes back`, async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const note = w.add(desk, 'QUARTZ is sold in March');
      await desk.route(route, { id: note.id });
      await w.settle();
      w.fake.projects.get(w.project)!.members.delete(w.a.id);
      await w.settle();
      expect(state(desk, note.id)).toBe(how);
      w.fake.addMember(w.project, w.a.id);
      await w.settle();
      desk.memory.items.pin(note.id, true, 'user');
      await w.settle();
      await desk.route('/team/share', { cwd: w.repo });
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      expect(state(desk, note.id)).toBe(how);
    });
    holds(`F5: corrected, then the new words kept ${way}`, async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const [soon, late] = [w.add(desk, 'QUARTZ old words'), w.add(desk, 'GRANITE old words')];
      await w.settle();
      const next = desk.memory.items.supersede(late.id, 'MARBLE new words', 'user correction');
      await w.settle();
      expect(noteOf(ben, 'GRANITE')).toBeTruthy();
      const more = desk.memory.items.supersede(soon.id, 'BASALT new words', 'user correction');
      await desk.route(route, { id: next.id });
      await desk.route(route, { id: more.id });
      await w.settle();
      for (const word of ['QUARTZ', 'BASALT', 'GRANITE', 'MARBLE'])
        expect(w.leaks(word, ben), word).toEqual([]);
      for (const { id } of [soon, late, next, more]) expect(state(desk, id)).toBe(how);
    });
    for (const change of ['pin', 'update', 'retire'] as const)
      holds(`F8: kept ${way}, then an older ${change} undone`, async (w) => {
        const desk = await w.computer('desk');
        const ben = await w.computer('ben', w.b.token);
        const note = w.add(desk, 'QUARTZ is sold in March');
        if (change === 'pin') desk.memory.items.pin(note.id, true, 'user');
        else if (change === 'update')
          desk.memory.items.update(note.id, { text: 'QUARTZ goes in March' }, 'update', 'extract');
        else desk.memory.items.update(note.id, { status: 'retired' }, 'retire', 'extract');
        await desk.route(route, { id: note.id });
        await w.settle();
        desk.memory.items.undo(batchOf(desk, note.id, change));
        await w.settle();
        expect(w.leaks('QUARTZ', ben)).toEqual([]);
        expect(state(desk, note.id)).toBe(how);
        expect(desk.memory.items.get(note.id)).toMatchObject({
          text: 'QUARTZ is sold in March',
          status: 'active',
        });
      });
    holds(`F10: kept ${way}, shared by mistake, undone`, async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const note = w.add(desk, 'QUARTZ is sold in March');
      await desk.route(route, { id: note.id });
      await w.settle();
      await desk.route('/memory/share', { id: note.id });
      await w.settle();
      expect(noteOf(ben, 'QUARTZ')).toBeTruthy();
      expect(state(desk, note.id)).toBe(null);
      desk.memory.items.undo();
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      expect(state(desk, note.id)).toBe(how);
    });
    holds(`F8: undo of "keep ${way}" gives back what was before it`, async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const note = w.add(desk, 'QUARTZ is sold in March');
      await w.settle();
      await desk.route(route, { id: note.id });
      await w.settle();
      expect(noteOf(ben, 'QUARTZ')).toBeUndefined();
      desk.memory.items.undo();
      await w.settle();
      expect(state(desk, note.id)).toBe(null);
      expect(noteOf(ben, 'QUARTZ')).toMatchObject({ status: 'active' });
    });
    holds(`kept ${way}, forgotten, and brought back by undo`, async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const note = w.add(desk, 'QUARTZ is sold in March');
      await desk.route(route, { id: note.id });
      await w.settle();
      desk.memory.items.forget(note.id, 'user');
      await w.settle();
      desk.memory.items.undo();
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      expect(desk.memory.items.get(note.id)).toMatchObject({ share: 'private' });
    });
    for (const change of ['pin', 'update', 'supersede'] as const)
      holds(
        `F4: kept ${way} while her laptop makes a change (${change}) without a network`,
        async (w) => {
          const desk = await w.computer('desk');
          const lap = await w.computer('lap');
          const ben = await w.computer('ben', w.b.token);
          const note = w.add(desk, 'QUARTZ is sold in March');
          await w.settle();
          lap.sync.stop();
          const there = noteOf(lap, 'QUARTZ')!.id;
          if (change === 'pin') lap.memory.items.pin(there, true, 'user');
          else if (change === 'update')
            lap.memory.items.update(
              there,
              { text: 'QUARTZ is sold in April' },
              'update',
              'extract',
            );
          else lap.memory.items.supersede(there, 'QUARTZ is sold in May', 'user correction');
          // What stop() took away: the change waits, as it does while the laptop is out of reach.
          const item = lap.memory.items.get(there)!;
          await desk.route(route, { id: note.id });
          await w.settle(desk, ben);
          lap.sync.queue('note', item.uid!, w.project, 0);
          for (const row of lap.memory.db
            .prepare("SELECT uid FROM items WHERE share = 'local' AND author IS NULL")
            .all() as { uid: string }[])
            lap.sync.queue('note', row.uid, w.project, 0);
          await lap.sync.reload();
          await lap.sync.ready;
          await w.settle();
          await w.settle();
          expect(w.leaks('QUARTZ', ben)).toEqual([]);
          expect(state(desk, note.id)).toBe(how);
          for (const text of lap.memory.items.list({ query: 'QUARTZ', limit: 9 }))
            expect(keptOf(text)).toBe(how);
          // Her change is not lost: it is in the kept note, on the computer that made it at least.
          const now = noteOf(lap, 'QUARTZ')!;
          if (change === 'pin') expect(now.status).toBe('pinned');
          else expect(now.text).toMatch(/April|May/);
        },
      );
  }
  holds(
    'F4: an older MyPi brings back a note she kept: it goes again, with its change',
    async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const [hers, here] = [w.add(desk, 'QUARTZ is hers'), w.add(desk, 'BASALT is here')];
      await w.settle();
      await desk.route('/memory/private', { id: hers.id });
      await desk.route('/memory/here', { id: here.id });
      await w.settle();
      await olderPush(w, hers.uid!, 'QUARTZ is hers', { status: 'pinned' });
      await olderPush(w, here.uid!, 'BASALT is here, since May');
      await w.settle();
      for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
      expect(desk.memory.items.get(hers.id)).toMatchObject({ status: 'pinned', privateTo: 'me' });
      expect(state(desk, here.id)).toBe('here');
      expect(noteOf(desk, 'since May')).toBeTruthy();
    },
  );
  holds('F4: new words that MyPi 0.33 gave a kept note are kept too, once they come', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'QUARTZ is sold in March');
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    const me = desk.sync.allProjects().find((p) => p.remote === 'me:')!;
    const next = 'n_0123456789abcdef';
    await olderPush(w, next, 'BASALT is sold in May');
    await w.call(w.a.token, 'POST', 'push', {
      ops: [
        {
          opId: 'older-replaced',
          kind: 'note',
          uid: `${note.uid}.me`,
          project: me.id,
          patch: { status: 'superseded', supersededBy: next },
          before: { status: 'active', supersededBy: null },
        },
      ],
    });
    await w.settle();
    expect(w.leaks('BASALT', ben)).toEqual([]);
    expect(noteOf(desk, 'BASALT')?.privateTo).toBe('me');
  });
  holds(
    'F4: with notes about her off, a change on the laptop does not share a kept note',
    async (w) => {
      const desk = await w.computer('desk');
      const lap = await w.computer('lap');
      const ben = await w.computer('ben', w.b.token);
      const note = w.add(desk, 'QUARTZ is sold in March');
      await w.settle();
      await desk.route('/cloud/me', { on: false });
      lap.memory.items.pin(noteOf(lap, 'QUARTZ')!.id, true, 'user');
      await desk.route('/memory/private', { id: note.id });
      await w.settle(desk, ben);
      await w.settle(lap);
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      expect(state(desk, note.id)).toBe('me');
    },
  );
  holds('F4: a note taken back leaves a teammate who has a change of theirs waiting', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'QUARTZ is sold in March');
    await w.settle();
    ben.memory.items.pin(noteOf(ben, 'QUARTZ')!.id, true, 'user');
    await desk.route('/memory/private', { id: note.id });
    await w.settle(desk);
    await ben.sync.pull();
    expect(noteOf(ben, 'QUARTZ')).toBeUndefined();
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds('F4: taken back and shared with other words, it leaves no old ones with him', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'QUARTZ is sold in March');
    await w.settle();
    // Ben pinned it, and is away while she takes it back and shares it again.
    ben.memory.items.pin(noteOf(ben, 'QUARTZ')!.id, true, 'user');
    ben.sync.stop();
    await desk.route('/memory/private', { id: note.id });
    await w.settle(desk);
    desk.memory.items.update(note.id, { text: 'MARBLE is sold in May' }, 'edit', 'user');
    await desk.route('/memory/share', { id: note.id });
    await w.settle(desk);
    expect(noteOf(ben, 'QUARTZ')).toMatchObject({ status: 'pinned' });
    await ben.sync.start();
    await ben.sync.ready;
    expect(noteOf(ben, 'MARBLE')).toMatchObject({ status: 'pinned' });
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(noteOf(desk, 'MARBLE')).toMatchObject({ status: 'pinned' });
  });
  holds('shared while its project does not sync, it goes when the project does', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const lone = await gitRepo(join(w.dir, 'lone'), { 'a.txt': 'a' });
    const project = desk.memory.project(lone).id;
    const add = (text: string) =>
      desk.memory.items.add(
        { kind: 'project', project, text, type: 'fact', source: 'manual' },
        'x',
      );
    const [note, kept] = [add('QUARTZ is sold in March'), add('BASALT is sold in March')];
    await w.settle();
    await desk.route('/cloud/off', { cwd: lone });
    for (const one of [note, kept]) await desk.route('/memory/private', { id: one.id });
    await desk.route('/memory/share', { id: note.id });
    expect(desk.memory.items.get(note.id)).toMatchObject({ share: 'local' });
    await desk.route('/team/share', { cwd: lone, team: w.team.slug });
    await w.settle();
    expect(w.teamRecords().some((r) => r.uid === note.uid && !r.deleted)).toBe(true);
    expect(w.leaks('BASALT', ben)).toEqual([]);
  });
  holds(
    'F4: shared again on one computer, it is shared on the other too, and stays so',
    async (w) => {
      const desk = await w.computer('desk');
      const lap = await w.computer('lap');
      const ben = await w.computer('ben', w.b.token);
      for (const [word, route] of [
        ['QUARTZ', '/memory/private'],
        ['BASALT', '/memory/here'],
      ] as const) {
        const note = w.add(desk, `${word} is sold in March`);
        await w.settle();
        await desk.route(route, { id: note.id });
        await w.settle();
        expect(w.leaks(word, ben)).toEqual([]);
        const there = noteOf(lap, word)!.id;
        await lap.route('/memory/share', { id: there });
        await w.settle();
        await w.settle();
        expect(state(lap, there)).toBe(null);
        expect(state(desk, note.id)).toBe(null);
        expect(noteOf(ben, word)).toMatchObject({ status: 'active' });
      }
    },
  );
  holds('F13: the server is restored from a copy made before the note was kept', async (w) => {
    w.fake.epoch = 'one';
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'QUARTZ is sold in March');
    const here = w.add(desk, 'BASALT is here');
    await w.settle();
    const copy = w.fake.copy();
    await desk.route('/memory/private', { id: note.id });
    await desk.route('/memory/here', { id: here.id });
    await w.settle();
    w.fake.restore(copy);
    await w.settle();
    await w.settle();
    for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
    expect(state(desk, note.id)).toBe('me');
    expect(JSON.stringify(w.server.records())).toContain('QUARTZ');
  });
  holds('F9: "memory team-wide", undone, is gone from the handbook', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    await w.settle();
    const note = w.add(desk, 'QUARTZ is sold in March');
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    desk.memory.updateSettings({ teamPublishDelay: 10 } as never);
    await desk.route('/memory/team-wide', { id: note.id });
    desk.memory.items.undo();
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(desk.memory.items.get(note.id)).toMatchObject({ status: 'active' });
    expect(state(desk, note.id)).toBe('me');
  });
  holds('F9: a note about her does not go to the handbook', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    await w.settle();
    const about = w.about(desk, 'QUARTZ answers, please');
    await expect(async () => desk.route('/memory/team-wide', { id: about.id })).rejects.toThrow(
      'about you',
    );
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds('a note kept in another folder stays hers when that is merged in, and after', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    desk.memory.updateSettings({ cloudSyncAll: false } as never);
    const dir = join(w.dir, 'old');
    mkdirSync(dir);
    const project = desk.memory.project(dir).id;
    const here = w.add(desk, 'BASALT here', { project });
    const mine = w.add(desk, 'QUARTZ hers', { project });
    await desk.route('/memory/here', { id: here.id });
    await desk.route('/memory/private', { id: mine.id });
    mergeProjects(desk.memory.db, project, desk.memory.project(w.repo).id, 'user');
    for (const { id } of [here, mine]) desk.memory.items.pin(id, true, 'user');
    desk.memory.items.supersede(mine.id, 'QUARTZ again', 'user correction');
    await w.settle();
    for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
  });
});

describe('what is said of a note', () => {
  /** Ann works on a branch, her agent relies on these notes, the tests pass, and the card is posted. */
  const post = async (w: KeptWorld, desk: Computer, notes: number[], project: string) => {
    const now = new Date().toISOString();
    git(w.repo, 'checkout', '-q', '-b', 'ann/due');
    writeFileSync(join(w.repo, 'a.txt'), 'b');
    git(w.repo, 'commit', '-qam', 'the fix');
    await writeSession(join(desk.root, 'sessions'), 's-ann', w.repo, [
      {
        type: 'message',
        id: 'a-1',
        timestamp: now,
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'pnpm test' } },
          ],
        },
      },
      {
        type: 'message',
        id: 'r-1',
        timestamp: now,
        message: {
          role: 'toolResult',
          toolCallId: 'c1',
          toolName: 'bash',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
        },
      },
    ]);
    await desk.memory.index();
    const refs = notes.map((id) => `m:${id}`);
    desk.memory.db
      .prepare('INSERT INTO recalls(session, at, refs, tokens, why) VALUES (?, ?, ?, 10, ?)')
      .run('s-ann', Date.now(), JSON.stringify(refs), '[]');
    desk.memory.used('s-ann', refs);
    await desk.route('/evidence/choose', { cwd: w.repo, post: 'always' });
    w.fake.openPull(project, 'ann/due', 7, git(w.repo, 'rev-parse', 'HEAD'));
    const sent = await desk.route<{ state: string }>('/evidence/post', { cwd: w.repo });
    expect(sent.state).toBe('posted');
    const shown = await desk.route<{ card: string }>('/evidence/get', { cwd: w.repo });
    return { card: [...w.fake.cards.values()][0]!, shown: shown.card };
  };
  holds(
    'F1: a card names the notes the team has, in its words, and counts the others',
    async (w) => {
      const desk = await w.computer('desk', w.a.token, withEvidence);
      const about = w.about(desk, 'QUARTZ I am off on Fridays');
      const mine = w.add(desk, 'BASALT the contract ends in March');
      const here = w.add(desk, 'GRANITE here only');
      const open = w.add(desk, 'The export runs at two');
      await desk.route('/memory/private', { id: mine.id });
      await desk.route('/memory/here', { id: here.id });
      await w.settle();
      const { card, shown } = await post(
        w,
        desk,
        [about, mine, here, open].map((n) => n.id),
        w.project,
      );
      for (const word of ['QUARTZ', 'BASALT', 'GRANITE']) {
        expect(w.leaks(word)).toEqual([]);
        expect(shown).not.toContain(word);
      }
      expect(card.evidence.relied).toMatchObject({
        shared: [{ text: 'The export runs at two' }],
        private: 3,
        shown: 4,
      });
    },
  );
  holds(
    'F1: a card from the private workspace quotes nothing kept there',
    async (w) => {
      const desk = await w.computer('desk', w.a.token, withEvidence);
      const mine = w.add(desk, 'BASALT the contract ends in March');
      const only = w.add(desk, 'MARBLE only in my workspace');
      await w.join(desk);
      await desk.route('/memory/private', { id: mine.id });
      await w.settle();
      const { card, shown } = await post(w, desk, [mine.id, only.id], desk.sync.projects()[0]!.id);
      for (const word of ['BASALT', 'MARBLE']) {
        expect(JSON.stringify(card)).not.toContain(word);
        expect(shown).not.toContain(word);
      }
      expect(card.evidence.relied).toMatchObject({ shared: [], private: 2 });
    },
    PRIVATE,
  );
  holds(
    'F14: a card names no rule of hers that the team never got',
    async (w) => {
      const desk = await w.computer('desk', w.a.token, withEvidence);
      desk.sync.stop();
      const rule = w.add(desk, 'QUARTZ I never touch a.txt after lunch', {
        type: 'convention',
        paths: ['*.txt'],
      });
      desk.memory.db
        .prepare('UPDATE items SET created = created - 86400000 WHERE id = ?')
        .run(rule.id);
      const project = await w.teamProject('api');
      await desk.sync.reload();
      await desk.sync.ready;
      const { card, shown } = await post(w, desk, [], project);
      expect(JSON.stringify(card)).not.toContain('QUARTZ');
      expect(shown).not.toContain('QUARTZ');
    },
    PRIVATE,
  );
  holds("F6: why MyPi thinks a teammate's note is out of date stays with her", async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    w.add(ben, 'The export runs every night at two');
    await w.settle();
    const mine = w.add(desk, 'QUARTZ the contract ends in March');
    await desk.route('/memory/private', { id: mine.id });
    w.about(desk, 'BASALT I leave in April');
    await w.settle();
    const done = await learn(
      w,
      desk,
      ['Is the export that runs every night at two still needed?', 'Your notes say it stops.'],
      [
        {
          op: 'retire',
          id: noteOf(desk, 'The export runs')!.id,
          reason: 'QUARTZ ends in March and BASALT leaves in April',
          quote: 'still needed',
        },
      ],
    );
    expect(done).toMatchObject({ retired: 1 });
    await w.settle();
    expect(w.teamRecords().filter((r) => r.kind === 'comment')).toHaveLength(1);
    for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
  });
  holds('the report of a run goes into a pull request without her words', async (w) => {
    const desk = await w.computer('desk');
    const mine = w.add(desk, 'QUARTZ is sold in March');
    await desk.route('/memory/private', { id: mine.id });
    const artifacts = join(desk.root, 'artifacts');
    mkdirSync(join(artifacts, 't1'), { recursive: true });
    const text = '# speed\nThe export reads twice.\nQUARTZ is sold in March.\n';
    writeFileSync(join(artifacts, 't1', 'report.md'), text);
    const task = { id: 't1', name: 'speed', goal: null, project: mine.project };
    readRoutes({
      routes: desk.routes,
      db: desk.memory.db,
      artifacts,
      require: () => task,
    } as unknown as Parameters<typeof readRoutes>[0]);
    const report = (more: object = {}) =>
      desk.route<{ text: string }>('/research/report', { task: 't1', ...more });
    expect((await report()).text).toBe(text);
    expect((await report({ team: true })).text).toBe('# speed\nThe export reads twice.\n');
  });
  holds('the preview of sharing a project says what the push then does', async (w) => {
    const desk = await w.computer('desk');
    const add = (text: string, type = 'fact') => w.add(desk, text, { type });
    const open = add('The export runs at two');
    const looks = add('I like QUARTZ better', 'preference');
    const anyway = add('I like basalt better', 'preference');
    await desk.route('/memory/share', { id: anyway.id });
    const shown = await desk.route<{ groups: Record<string, { id: number }[]> }>(
      '/team/share/preview',
      { cwd: w.repo },
    );
    expect(shown.groups.shared!.map((n) => n.id).sort()).toEqual([open.id, anyway.id].sort());
    await share(w, desk);
    const ben = await w.computer('ben', w.b.token);
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(state(desk, looks.id)).toBe('me');
    for (const word of ['two', 'basalt']) expect(noteOf(ben, word), word).toBeTruthy();
  });
  holds('F11: a hand-off sends the summary that was shown, or nothing', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    await w.settle();
    const project = desk.memory.project(w.repo).id;
    addEpisode(desk.memory.db, {
      project,
      session: 's1',
      source: 'extract',
      ended: Date.now() - 1000,
      summary: 'Fixed the export.',
    });
    const shown = await desk.route<{ done: string }>('/team/handoff/preview', { cwd: w.repo });
    expect(shown.done).toBe('Fixed the export.');
    addEpisode(desk.memory.db, {
      project,
      session: 's2',
      source: 'extract',
      ended: Date.now(),
      summary: 'QUARTZ wrote the letter of notice.',
    });
    await desk.route('/team/handoff', { cwd: w.repo }).catch(() => undefined);
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds(
    'small: a teammate does not get the id of the kept note that replaced an open one',
    async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const old = w.add(desk, 'The export runs at two');
      await w.settle();
      const mine = w.add(desk, 'QUARTZ the export stops in March');
      await desk.route('/memory/private', { id: mine.id });
      desk.memory.items.update(
        old.id,
        { status: 'superseded', supersededBy: mine.id },
        'supersede',
        'user:review',
      );
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      expect(w.leaks(mine.uid!, ben)).toEqual([]);
      expect(noteOf(ben, 'The export runs')).toMatchObject({ status: 'superseded' });
    },
  );
  holds('small: a vote, or a comment, on a kept note tells nobody that there is one', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const mine = w.add(desk, 'QUARTZ the export stops in March');
    await desk.route('/memory/private', { id: mine.id });
    await w.settle();
    await desk.route('/memory/feedback', { id: mine.id, helpful: true });
    await w.settle();
    expect(w.leaks(mine.uid!, ben)).toEqual([]);
  });
});

describe('what a model writes', () => {
  holds(
    'F7: Ask MyPi saves and corrects with the words of a kept note: they stay hers',
    async (w) => {
      const desk = await w.computer('desk');
      const ben = await w.computer('ben', w.b.token);
      const shared = w.add(desk, 'The export runs every night at two');
      const mine = w.add(desk, 'QUARTZ the acme contract ends in March');
      await desk.route('/memory/private', { id: mine.id });
      await w.settle();
      const scope = desk.memory.project(w.repo).id;
      const actions = new Actions(desk.memory.db);
      const tool = memoryTool(
        {
          db: desk.memory.db,
          items: desk.memory.items,
          search: async (query: string) =>
            (await desk.memory.search(query, { project: scope })).items,
          changed: () => undefined,
        },
        () => ({ chat: 'c1', turn: 1, actions, opens: 0, page: { scope } }),
      );
      const ask = async (p: object) =>
        (
          (await (tool.execute as unknown as (id: string, p: object) => Promise<unknown>)(
            'x',
            p,
          )) as {
            content: { text: string }[];
          }
        ).content[0]!.text;
      const saved = await ask({
        op: 'save',
        text: 'The export stops in March: QUARTZ',
        type: 'fact',
      });
      expect(saved).toContain('It has words of a note that is only yours, so it stays yours.');
      const edited = await ask({
        op: 'edit',
        id: shared.id,
        text: 'The export runs every night at two, until the contract ends in March',
      });
      expect(edited).toContain('mypi memory share');
      await w.settle();
      for (const word of ['QUARTZ', 'contract']) expect(w.leaks(word, ben)).toEqual([]);
    },
  );
  holds('F7: so do Claude Code and Codex, through the routes they call', async (w) => {
    const desk = await w.computer('desk', w.a.token, withMemoryRoutes);
    const ben = await w.computer('ben', w.b.token);
    const shared = w.add(desk, 'The export runs at two');
    const mine = w.add(desk, 'QUARTZ the acme contract ends in March');
    const lake = w.about(desk, 'BASALT prefers holidays by the lake');
    // The brief of its session had the note about her.
    desk.memory.db
      .prepare("INSERT INTO recalls(session, at, refs, tokens, why) VALUES ('s1', 1, ?, 1, '[]')")
      .run(JSON.stringify([`m:${lake.id}`]));
    await desk.route('/memory/private', { id: mine.id });
    await w.settle();
    const saved = await desk.route<{ id: number; note?: string }>('/memory/save', {
      text: 'Stop the export in March, QUARTZ',
      cwd: w.repo,
      source: 'tool:claude-code',
      kind: 'project',
      type: 'decision',
    });
    expect(saved.note).toContain('It has words of a note that is only yours');
    await desk.route('/memory/edit', {
      id: shared.id,
      text: 'The export runs at two until the BASALT holidays',
      agent: 'claude-code',
      session: 's1',
    });
    await w.settle();
    for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben)).toEqual([]);
    expect(state(desk, saved.id)).toBe('me');
  });
  holds('F7: and Pi, whose searches are in the log too', async (w) => {
    const desk = await w.computer('desk', w.a.token, withMemoryRoutes);
    const ben = await w.computer('ben', w.b.token);
    w.about(desk, 'BASALT prefers holidays by the lake');
    const save = (session: string) =>
      desk.route<{ id: number }>('/memory/save', {
        text: 'The export stops until the BASALT holidays',
        cwd: w.repo,
        source: 'tool',
        kind: 'project',
        type: 'fact',
        session,
      });
    await desk.route('/memory/search', { query: 'BASALT holidays', cwd: w.repo, session: 's1' });
    expect(state(desk, (await save('s1')).id)).toBe('me');
    await w.settle();
    expect(w.leaks('BASALT', ben)).toEqual([]);
  });
  holds("F7: words the person typed in that session are not a note's", async (w) => {
    const desk = await w.computer('desk', w.a.token, withMemoryRoutes);
    const mine = w.add(desk, 'QUARTZ the acme contract ends in March');
    await desk.route('/memory/private', { id: mine.id });
    await writeSession(join(desk.root, 'sessions'), 's1', w.repo, [
      userMsg('Remember that the export stops in March, because of the QUARTZ contract with acme.'),
      assistantMsg('I will.'),
    ]);
    await desk.memory.index();
    const save = (session?: string) =>
      desk.route<{ id: number; note?: string }>('/memory/save', {
        text: 'The export stops in March, because of the QUARTZ contract',
        cwd: w.repo,
        source: 'tool:claude-code',
        kind: 'project',
        ...(session ? { session } : {}),
      });
    // Without the session nobody can tell. A person who saves it is never asked.
    expect((await save()).note).toContain('To share it: `mypi memory share');
    const known = await save('s1');
    expect([state(desk, known.id), known.note]).toEqual([null, undefined]);
    const own = await desk.route<{ id: number }>('/memory/save', {
      text: 'The export stops in March, QUARTZ',
      cwd: w.repo,
    });
    expect(state(desk, own.id)).toBeNull();
  });
  holds('F7: what was typed a moment ago counts, at the end of a long session too', async (w) => {
    const desk = await w.computer('desk', w.a.token, withMemoryRoutes);
    const mine = w.add(desk, 'QUARTZ the acme contract ends in March');
    await desk.route('/memory/private', { id: mine.id });
    const talk = Array.from({ length: 600 }, () => [
      userMsg(`Go on with the next file please. ${'It is a long one. '.repeat(50)}`),
      assistantMsg('Done.'),
    ]).flat();
    const folder = join(desk.root, 'sessions');
    const file = await writeSession(folder, 's1', w.repo, talk);
    await desk.memory.index();
    // Not indexed yet.
    const text = 'The export stops in March, because of the QUARTZ contract';
    appendFileSync(String(file), `${JSON.stringify(userMsg(`Remember for the team: ${text}`))}\n`);
    const saved = await desk.route<{ id: number }>('/memory/save', {
      text,
      cwd: w.repo,
      source: 'tool',
      kind: 'project',
      session: 's1',
    });
    expect(state(desk, saved.id)).toBeNull();
  });
  holds("F7: an agent's words of hers do not replace a teammate's note", async (w) => {
    const desk = await w.computer('desk', w.a.token, withMemoryRoutes);
    const ben = await w.computer('ben', w.b.token);
    w.add(ben, 'The export runs at two');
    const mine = w.add(desk, 'QUARTZ the acme contract ends in March');
    await desk.route('/memory/private', { id: mine.id });
    await w.settle();
    const theirs = noteOf(desk, 'at two')!;
    const next = await desk.route<{ id: number }>('/memory/edit', {
      id: theirs.id,
      text: 'The export runs at two until QUARTZ ends',
      agent: 'codex',
    });
    await w.settle();
    expect(state(desk, next.id)).toBe('me');
    expect(noteOf(ben, 'at two')?.status).toBe('active');
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds('small: the tidy reads no note that looks personal beside an open one', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const open = w.add(desk, 'The export runs every night at two');
    w.add(desk, 'I leave the company in April, QUARTZ');
    const llm = fakeLlm([
      (_system, user) =>
        JSON.stringify({
          actions: user.includes('QUARTZ')
            ? [{ action: 'rewrite', id: open.id, text: 'The export runs at two until QUARTZ' }]
            : [],
        }),
    ]);
    await consolidateWithModel(desk.memory.db, desk.memory.items, llm);
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds('nor beside one that looks so and that her other computer shared', async (w) => {
    const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
    const ben = await w.computer('ben', w.b.token);
    const shared = w.add(desk, 'I like MARBLE better');
    // Before it went anywhere: nothing tells the laptop that this was an act.
    await desk.route('/memory/share', { id: shared.id });
    await w.settle();
    const there = noteOf(lap, 'MARBLE')!;
    const mine = w.add(lap, 'I leave the company in April, QUARTZ');
    const text = 'I like MARBLE better, I leave in April, QUARTZ';
    const llm = fakeLlm([
      (_system, user) =>
        JSON.stringify({
          actions:
            user.includes('QUARTZ') && user.includes('MARBLE')
              ? [{ action: 'merge', ids: [there.id, mine.id], text }]
              : [],
        }),
    ]);
    await consolidateWithModel(lap.memory.db, lap.memory.items, llm);
    await w.settle();
    await w.settle();
    expect(noteOf(ben, 'MARBLE')).toBeTruthy();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds('what is learned into a shared note has no words of hers', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const shared = w.add(desk, 'The export runs every night at two');
    const mine = w.add(desk, 'QUARTZ the acme contract ends in March');
    await desk.route('/memory/private', { id: mine.id });
    await learn(
      w,
      desk,
      ['Is the export that runs every night at two still needed?', 'Your notes say it stops.'],
      [
        {
          op: 'supersede',
          id: shared.id,
          text: 'The export runs at two until QUARTZ ends in March',
          quote: 'still needed',
        },
      ],
    );
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
});

describe('her own computers', () => {
  holds(
    'small: a kept note of a folder with no key does not become a note about her',
    async (w) => {
      const desk = await w.computer('desk');
      const lap = await w.computer('lap');
      desk.memory.updateSettings({ cloudSyncAll: false } as never);
      const dir = join(w.dir, 'plain');
      mkdirSync(dir);
      const note = w.add(desk, 'QUARTZ is sold in March', { project: desk.memory.project(dir).id });
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      expect(desk.memory.items.get(note.id)).toMatchObject({ kind: 'project', privateTo: 'me' });
      expect(noteOf(lap, 'QUARTZ')?.kind ?? 'project').toBe('project');
    },
  );
  holds('small: a name made from a note kept on this computer stays on it', async (w) => {
    const desk = await w.computer('desk');
    const open = w.add(desk, 'The export runs every night at two');
    const here = w.add(desk, 'QUARTZ we stop in March');
    await desk.route('/memory/here', { id: here.id });
    await w.settle();
    const llm = fakeLlm([
      () =>
        JSON.stringify({
          summary: [`QUARTZ [m:${here.id}]`],
          topics: [{ name: 'QUARTZ and the export', summary: 'All.', notes: [open.id, here.id] }],
        }),
    ]);
    await curateScope(
      { db: desk.memory.db, items: desk.memory.items, llm, vectors: null } as never,
      desk.memory.project(w.repo).id,
      { force: true, full: true },
    );
    await w.settle();
    expect(JSON.stringify([...w.fake.topics.values()].map((m) => [...m.values()]))).not.toContain(
      'QUARTZ',
    );
  });
  holds('small: "this computer only" holds for a note about her', async (w) => {
    const desk = await w.computer('desk');
    const lap = await w.computer('lap');
    const about = w.about(desk, 'QUARTZ answers, please');
    await desk.route('/memory/here', { id: about.id });
    await w.settle();
    const later = w.about(desk, 'BASALT answers, please');
    await w.settle();
    await desk.route('/memory/here', { id: later.id });
    await w.settle();
    for (const word of ['QUARTZ', 'BASALT']) {
      expect(JSON.stringify(w.server.records())).not.toContain(word);
      expect(noteOf(lap, word)).toBeUndefined();
      expect(noteOf(desk, word)).toBeTruthy();
    }
  });
  holds(
    'F10: a note she kept and then shared keeps its number, and her laptop has it',
    async (w) => {
      const desk = await w.computer('desk');
      const lap = await w.computer('lap');
      const note = w.add(desk, 'QUARTZ is sold in March');
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      await desk.route('/memory/share', { id: note.id });
      await w.settle();
      await w.settle();
      expect(state(desk, note.id)).toBe(null);
      expect(keptOf(noteOf(lap, 'QUARTZ')!)).toBe(null);
    },
  );
});

describe('what the walks found', () => {
  /** Ann's two computers and Ben's, all of them up to date with one open note. */
  const three = async (w: KeptWorld) => {
    const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'QUARTZ is sold in March');
    await w.settle();
    return { desk, lap, ben, note };
  };
  const restore = (w: KeptWorld, copy: ReturnType<KeptWorld['fake']['copy']>) => {
    w.fake.epoch ??= 'one';
    w.fake.restore(copy);
  };

  holds('words that went into another note are kept, though the note is gone there', async (w) => {
    const { desk, lap, ben, note } = await three(w);
    const other = w.add(desk, 'MARBLE is grey');
    await w.settle();
    // The laptop makes one note of two, and forgets what it replaced, before it hears that one is kept.
    const [mine, into] = [noteOf(lap, 'QUARTZ')!.id, noteOf(lap, 'MARBLE')!.id];
    const text = 'QUARTZ is sold in March, MARBLE is grey';
    lap.memory.items.update(into, { text }, 'edit', 'tidy', 'tidy:1');
    const replaced = { status: 'superseded' as const, supersededBy: into };
    lap.memory.items.update(mine, replaced, 'supersede', 'tidy', 'tidy:1');
    lap.memory.items.forget(mine, 'user');
    await desk.route('/memory/private', { id: note.id });
    await w.settle(desk);
    await w.settle();
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(state(lap, into)).toBe('me');
    expect(state(desk, other.id)).toBe('me');
  });
  holds('also when it was deleted for good there', async (w) => {
    const { desk, lap, ben, note } = await three(w);
    w.add(desk, 'MARBLE is grey');
    await w.settle();
    const [mine, into] = [noteOf(lap, 'QUARTZ')!.id, noteOf(lap, 'MARBLE')!.id];
    const text = 'QUARTZ is sold in March, MARBLE is grey';
    lap.memory.items.update(into, { text }, 'edit', 'tidy', 'tidy:1');
    const replaced = { status: 'superseded' as const, supersededBy: into };
    lap.memory.items.update(mine, replaced, 'supersede', 'tidy', 'tidy:1');
    lap.memory.items.forget(mine, 'user', true);
    await desk.route('/memory/private', { id: note.id });
    await w.settle(desk);
    await w.settle();
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(state(lap, into)).toBe('me');
  });
  holds(
    'back in its project by an undo elsewhere, it is looked at before a team gets it',
    async (w) => {
      const { desk, lap } = await three(w);
      const lone = await gitRepo(join(w.dir, 'lone'), { 'a.txt': 'a' });
      const project = desk.memory.project(lone).id;
      const text = 'I like QUARTZ better';
      const input = {
        kind: 'project',
        project,
        text,
        type: 'preference',
        source: 'manual',
      } as const;
      const note = desk.memory.items.add(input, 'user');
      await w.settle();
      await w.settle();
      const there = noteOf(lap, text)!;
      lap.memory.items.forget(there.id, 'user', false, 'forget:1');
      await w.settle();
      expect(state(desk, note.id)).toBe('here');
      lap.memory.items.undo('forget:1');
      await w.settle();
      await w.settle();
      expect(state(desk, note.id)).toBe(null);
      await desk.route('/team/share', { cwd: lone, team: w.team.slug });
      await w.settle();
      expect(w.teamRecords().some((r) => r.uid === note.uid && !r.deleted)).toBe(false);
      expect(state(desk, note.id)).toBe('me');
    },
  );
  holds('a note that was gone when she kept it elsewhere comes back kept', async (w) => {
    const { desk, lap, ben, note } = await three(w);
    // She shared it by an act once, and both computers know that.
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    await desk.route('/memory/share', { id: note.id });
    await w.settle();
    const mine = noteOf(lap, 'QUARTZ')!.id;
    lap.memory.items.pin(mine, true, 'user', 'pin:1');
    lap.sync.stop();
    lap.memory.items.forget(mine, 'user', false, 'forget:1');
    await desk.route('/memory/here', { id: note.id });
    await w.settle(desk);
    await lap.sync.start();
    await lap.sync.ready;
    lap.memory.items.undo('forget:1');
    expect(keptOf(noteOf(lap, 'QUARTZ')!)).toBe('here');
    await w.settle();
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds(
    'a correction of a note that only MyPi kept goes to the team, and stays there',
    async (w) => {
      const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
      const ben = await w.computer('ben', w.b.token);
      await w.settle();
      const project = desk.memory.project(w.repo).id;
      const text = 'I like QUARTZ better';
      const personal = desk.memory.items.add(
        { kind: 'project', project, text, type: 'fact', source: 'manual' },
        'user',
      );
      const next = desk.memory.items.supersede(personal.id, 'The export uses BASALT', 'user');
      await w.settle();
      await w.settle();
      await w.settle();
      expect(state(desk, personal.id)).toBe('me');
      for (const who of [desk, lap]) expect(state(who, noteOf(who, 'BASALT')!.id)).toBe(null);
      expect(noteOf(ben, 'BASALT')?.uid).toBe(next.uid);
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
    },
  );
  holds(
    'new words after a share are not lost to a computer that just changed the note',
    async (w) => {
      const { desk, lap, note } = await three(w);
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      lap.memory.items.pin(noteOf(lap, 'QUARTZ')!.id, true, 'user');
      await desk.route('/memory/share', { id: note.id });
      await w.settle(desk);
      // The laptop hears of the share while its own change still waits.
      await lap.sync.pull();
      desk.memory.items.update(note.id, { text: 'MARBLE is sold in May' }, 'edit', 'user');
      await w.settle(desk);
      await w.settle();
      await w.settle();
      for (const who of [desk, lap]) expect(noteOf(who, 'MARBLE')?.uid).toBe(note.uid);
    },
  );
  holds('replaced by two at once, a kept note does not go to and fro for ever', async (w) => {
    const { desk, lap, note } = await three(w);
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    lap.sync.stop();
    lap.memory.items.supersede(noteOf(lap, 'QUARTZ')!.id, 'BASALT is black', 'user');
    desk.memory.items.supersede(note.id, 'MARBLE is grey', 'user');
    await w.settle(desk);
    await lap.sync.start();
    await lap.sync.ready;
    for (let i = 0; i < 3; i++) await w.settle();
    const sent = () => w.fake.seen.filter((call) => call.path === 'push').length;
    const before = sent();
    for (let i = 0; i < 3; i++) await w.settle();
    expect(sent()).toBe(before);
    for (const who of [desk, lap])
      for (const word of ['QUARTZ', 'BASALT', 'MARBLE'])
        expect(
          keptOf(
            who.memory.items
              .list({ status: ['active', 'pinned', 'superseded'] })
              .find((n) => n.text.includes(word))!,
          ),
        ).toBe('me');
  });
  holds(
    '"memory team-wide" of a kept note stays in the handbook when her laptop hears',
    async (w) => {
      const { desk, ben, note } = await three(w);
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      desk.memory.updateSettings({ teamPublishDelay: 10 } as never);
      await desk.route('/memory/team-wide', { id: note.id });
      for (let i = 0; i < 3; i++) await w.settle();
      expect(noteOf(ben, 'QUARTZ')).toMatchObject({ status: 'active' });
      expect(state(desk, note.id)).toBe('me');
    },
  );
  holds('a note deleted for good leaves the team and her other computer', async (w) => {
    const { desk, ben, note } = await three(w);
    desk.memory.items.forget(note.id, 'user', true);
    await w.settle();
    expect(w.leaks('QUARTZ')).toEqual([]);
    expect(noteOf(ben, 'QUARTZ')).toBeUndefined();
  });
  holds('a server that was restored takes nothing of hers away', async (w) => {
    w.fake.epoch = 'one';
    const { desk, lap, ben, note } = await three(w);
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    const copy = w.fake.copy();
    // The laptop takes it for itself, and gives it back after the copy was put back.
    const mine = noteOf(lap, 'QUARTZ')!;
    await lap.route('/memory/here', { id: mine.id });
    await w.settle();
    expect(noteOf(desk, 'QUARTZ')).toBeUndefined();
    restore(w, copy);
    lap.memory.items.undo(batchOf(lap, mine.id, 'here'));
    await w.settle();
    for (const who of [desk, lap]) expect(noteOf(who, 'QUARTZ')?.privateTo).toBe('me');
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds(
    'kept, shared and kept again: a restored server forgets the last one, and she does not',
    async (w) => {
      w.fake.epoch = 'one';
      const { desk, lap, ben, note } = await three(w);
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      const copy = w.fake.copy();
      await desk.route('/memory/share', { id: note.id });
      await w.settle();
      // The laptop is away as she keeps it again, and knows it as shared.
      lap.sync.stop();
      await desk.route('/memory/here', { id: note.id });
      await w.settle(desk);
      restore(w, copy);
      await desk.sync.sync();
      await lap.sync.start();
      await lap.sync.ready;
      await w.settle();
      await w.settle();
      await w.settle();
      expect(keptOf(desk.memory.items.require(note.id))).not.toBeNull();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
    },
  );
  holds('new words last longer than a server that was restored from before them', async (w) => {
    w.fake.epoch = 'one';
    const { desk, lap, note } = await three(w);
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    const copy = w.fake.copy();
    lap.memory.items.pin(noteOf(lap, 'QUARTZ')!.id, true, 'user');
    await w.settle();
    desk.memory.items.update(note.id, { text: 'MARBLE is sold in May' }, 'edit', 'user');
    await w.settle(desk);
    restore(w, copy);
    // The laptop comes first, and sends what it knew: the pin, with the words before.
    await w.settle(lap);
    await w.settle();
    await w.settle();
    for (const who of [desk, lap])
      expect(noteOf(who, 'MARBLE')).toMatchObject({ privateTo: 'me', status: 'pinned' });
  });
  holds('one taken back before a server was restored does not lose its words', async (w) => {
    w.fake.epoch = 'one';
    const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
    const ben = await w.computer('ben', w.b.token);
    const copy = w.fake.copy();
    const note = w.add(desk, 'QUARTZ is sold in March');
    await w.settle();
    restore(w, copy);
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    for (const who of [desk, lap]) expect(noteOf(who, 'QUARTZ')?.privateTo).toBe('me');
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds('a note that is in another folder now leaves the team when she keeps it', async (w) => {
    const { desk, ben, note } = await three(w);
    const other = await gitRepo(join(w.dir, 'other'), { 'a.txt': 'a' });
    desk.memory.items.update(note.id, { project: desk.memory.project(other).id }, 'move', 'user');
    await desk.route('/memory/here', { id: note.id });
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(state(desk, note.id)).toBe('here');
  });
  holds('a note moved between two projects of the team stands in one of them', async (w) => {
    const { desk, ben, note } = await three(w);
    await w.teamProject('web');
    await w.settle();
    const web = desk.sync.projects().find((p) => p.name === 'web')!.project;
    desk.memory.items.update(note.id, { project: web }, 'move', 'user');
    await w.settle();
    const places = () =>
      w
        .teamRecords()
        .filter((r) => JSON.stringify(r).includes('QUARTZ'))
        .map((r) => w.fake.projects.get(r.project)?.name);
    expect(places()).toEqual(['web']);
    expect(noteOf(ben, 'QUARTZ')?.project).toBe(web);
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
  });
  holds(
    'sync goes on when a repository that was merged gets a project again',
    async (w) => {
      const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
      await w.join(desk);
      await w.teamProject('web');
      await w.settle();
      const [from, into] = [true, false].map(
        (personal) => desk.sync.projects().find((p) => p.personal === personal)!.project,
      );
      await desk.route('/team/merge', { from, into });
      await w.teamProject('api');
      await w.settle();
      expect(lap.sync.projects().map((p) => p.name)).toEqual(['api', 'web']);
    },
    PRIVATE,
  );
  holds('earlier words that look personal do not come back into a shared note', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'I like QUARTZ better', { type: 'preference' });
    const batch = 'extract:s1:1:1';
    desk.memory.items.update(
      note.id,
      { text: 'The export uses basalt', type: 'fact' },
      'update',
      'extract',
      batch,
    );
    await w.settle();
    expect(noteOf(ben, 'basalt')).toBeTruthy();
    desk.memory.items.undo(batch);
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(state(desk, note.id)).toBe('me');
  });
  holds('a share that was on its way does not open what she kept again since', async (w) => {
    const { desk, lap, ben, note } = await three(w);
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    const mine = noteOf(lap, 'QUARTZ')!;
    await lap.route('/memory/share', { id: mine.id });
    await lap.route('/memory/here', { id: mine.id });
    await desk.route('/memory/share', { id: note.id });
    await w.settle(desk, lap, ben);
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(state(lap, mine.id)).toBe('here');
  });
  holds(
    'new words that she shares by themselves stay shared, though the earlier ones are kept',
    async (w) => {
      const { desk, lap, ben, note } = await three(w);
      const next = desk.memory.items.supersede(note.id, 'BASALT is sold in May', 'user correction');
      await w.settle();
      await desk.route('/memory/private', { id: note.id });
      await desk.route('/memory/share', { id: next.id });
      await w.settle();
      expect(w.leaks('QUARTZ', ben)).toEqual([]);
      expect(noteOf(ben, 'BASALT')).toBeTruthy();
      for (const who of [desk, lap]) {
        expect(keptOf(noteOf(who, 'QUARTZ')!)).toBe('me');
        expect(keptOf(noteOf(who, 'BASALT')!)).toBeNull();
      }
    },
  );
  holds(
    'two notes that replace each other, on two computers at once, do not wait for ever',
    async (w) => {
      const { desk, lap } = await three(w);
      const [one, two] = ['BASALT', 'GRANITE'].map((word) => w.add(desk, `${word} is sold in May`));
      await w.settle(desk);
      await lap.sync.sync();
      const on = (who: Computer, from: MemoryItem, to: MemoryItem) =>
        who.memory.items.update(
          noteOf(who, from.text)!.id,
          { status: 'superseded', supersededBy: noteOf(who, to.text)!.id },
          'supersede',
          'user:review',
        );
      on(desk, one!, two!);
      on(lap, two!, one!);
      await w.settle();
      for (const who of [desk, lap]) expect(who.sync.pending().count).toBe(0);
    },
  );
  holds('new words win over a pin made on the other computer meanwhile', async (w) => {
    const { desk, lap, ben, note } = await three(w);
    lap.memory.items.pin(noteOf(lap, 'QUARTZ')!.id, true, 'user');
    const next = desk.memory.items.supersede(note.id, 'BASALT is sold in May', 'user correction');
    await w.settle(desk, lap, desk, ben);
    await desk.route('/memory/private', { id: next.id });
    await w.settle();
    for (const word of ['QUARTZ', 'BASALT']) expect(w.leaks(word, ben), word).toEqual([]);
  });
});

describe('sharing a kept note again, on the wire', () => {
  holds('is what servers and older computers know: they read "no conflict"', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'QUARTZ is sold in March');
    await w.settle();
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    const old = w.teamRecords().find((r) => r.uid === note.uid)!;
    expect([old.deleted, old.data]).toEqual([true, { kept: true }]);
    w.fake.seen.length = 0;
    await desk.route('/memory/share', { id: note.id });
    await w.settle();
    const { ops } = w.fake.seen.find((call) => call.path === 'push')!.body as { ops: PushOp[] };
    // MyPi before 0.34.2 reads them in this order: the kept copy goes, then the note is there again.
    expect(ops.map((op) => [op.uid, !!op.deleted])).toEqual([
      [`${note.uid}.me`, true],
      [note.uid, false],
    ]);
    // The rules of a released server take it, by the contract that no release has changed since 0.33.
    const merged = mergeOp(old, ops[1]!, {
      user: w.a.id,
      role: 'member',
      now: Date.now(),
      personal: false,
    });
    expect(merged).toMatchObject({ ok: true, action: 'restore' });
    // What 0.33 and 0.34 ask for the conflicts they show.
    const conflicts = (who: Computer) =>
      who.memory.db
        .prepare(
          `SELECT uid FROM team_records WHERE kind = 'note' AND deleted = 0
             AND json_extract(data, '$.conflict') IS NOT NULL`,
        )
        .all();
    expect(ben.sync.record('note', note.uid!)?.data).toMatchObject({ conflict: null });
    for (const who of [desk, ben]) expect(conflicts(who)).toEqual([]);
  });
});

describe('notes that MyPi before 0.34.2 let out', () => {
  holds('are named, with how to take one back, and never kept again by themselves', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    const [one, two, open] = ['QUARTZ', 'BASALT', 'GRANITE'].map((word) =>
      w.add(desk, `${word} is sold in March`),
    );
    for (const note of [one!, two!]) await desk.route('/memory/private', { id: note.id });
    // An undo of something else set them back.
    desk.memory.db
      .prepare("UPDATE items SET share = 'pending', private_to = NULL WHERE id IN (?, ?)")
      .run(one!.id, two!.id);
    for (const note of [one!, two!]) desk.sync.queue('note', note.uid!, w.project, 0);
    // Only sync that knew nothing of a keep sent them: nobody kept them again since.
    await w.settle();
    expect(state(desk, open!.id)).toBeNull();
    const line = async () =>
      onceKeptLine((await desk.route<{ onceKept: number[] }>('/team/status', {})).onceKept, 'mypi');
    expect(noteOf(ben, 'QUARTZ')).toBeTruthy();
    expect(await line()).toBe(
      `2 notes you once kept are with a team: #${one!.id}, #${two!.id}. Take one back with \`mypi memory private ${one!.id}\`.`,
    );
    await desk.route('/memory/private', { id: one!.id });
    await w.settle();
    expect(w.leaks('QUARTZ', ben)).toEqual([]);
    expect(await line()).toBe(
      `1 note you once kept is with a team: #${two!.id}. Take it back with \`mypi memory private ${two!.id}\`.`,
    );
    // Shared by an act, it is where its person wants it.
    await desk.route('/memory/share', { id: two!.id });
    expect(await line()).toBeNull();
  });
});

describe('what is in the way of nothing else', () => {
  holds(
    'an undo that cannot be done names the change before it, and leaves that alone',
    async (w) => {
      const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
      const other = w.add(desk, 'The queue drains before a deploy');
      const note = w.add(desk, 'The export runs at two');
      await w.settle();
      desk.memory.items.pin(other.id, true, 'user');
      await desk.route('/memory/private', { id: note.id });
      await w.settle();
      lap.memory.items.supersede(noteOf(lap, 'at two')!.id, 'The export runs at nine', 'user');
      await w.settle();
      const refused = (): UserError => {
        try {
          desk.memory.items.undo();
        } catch (error) {
          return error as UserError;
        }
        throw new Error('it was undone');
      };
      refused();
      const why = refused();
      expect(why.message).toMatch(/has new words since you kept it/);
      expect(why.fix).toContain(
        'The change before it is "pin" of "The queue drains before a deploy".',
      );
      expect(desk.memory.items.require(other.id).status).toBe('pinned');
      // By its name it says the same.
      const keep = batchOf(desk, note.id, 'private');
      expect(() => desk.memory.items.undo(keep)).toThrow(/has new words since you kept it/);
      // By its name it goes.
      desk.memory.items.undo(/memory undo (\S+)`\.$/.exec(why.fix!)![1]!);
      expect(desk.memory.items.require(other.id).status).toBe('active');
      expect(state(desk, note.id)).toBe('me');
    },
  );
  holds('a run says its result, also when a note that MyPi kept is gone', async (w) => {
    const desk = await w.computer('desk');
    const gone = w.add(desk, 'I like the QUARTZ import better');
    await w.settle();
    expect(state(desk, gone.id)).toBe('me');
    desk.memory.items.forget(gone.id, 'user');
    const said = desk.sync.runWords(`${w.a.id}:run1`, w.project, {
      name: 'import',
      goal: 'Make the import faster',
      report: 'It reads twice.\nThe QUARTZ part is slow.',
    });
    expect(said.report).toBe('It reads twice.');
  });
  holds('a run may say the words of a note that she kept once, and shared since', async (w) => {
    const desk = await w.computer('desk');
    const note = w.add(desk, 'GRANITE is sold in March');
    const other = w.add(desk, 'QUARTZ is sold in March');
    for (const { id } of [note, other]) await desk.route('/memory/private', { id });
    await w.settle();
    await desk.route('/memory/share', { id: note.id });
    await w.settle();
    const said = desk.sync.runWords(`${w.a.id}:run1`, w.project, {
      name: 'import',
      goal: 'Make the import faster',
      report: 'The GRANITE part reads twice.\nThe QUARTZ part is slow.',
    });
    expect(said.report).toBe('The GRANITE part reads twice.');
  });
  holds('a comment waits for no note that a restored server lost', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    w.fake.epoch = 'one';
    const copy = w.fake.copy();
    w.add(ben, 'GRANITE is sold in April');
    await w.settle();
    desk.sync.comment(w.project, `note:${noteOf(desk, 'GRANITE')!.uid}`, 'Is it May now?');
    w.fake.restore(copy);
    await w.settle(desk);
    await w.settle();
    expect(JSON.stringify(w.teamRecords())).toContain('Is it May now?');
    expect(noteOf(desk, 'GRANITE')).toBeTruthy();
  });
  holds('when the server does not say what is new, notes wait and a comment goes', async (w) => {
    const desk = await w.computer('desk');
    const ben = await w.computer('ben', w.b.token);
    w.add(ben, 'GRANITE is sold in April');
    await w.settle();
    const theirs = noteOf(desk, 'GRANITE')!;
    w.add(desk, 'QUARTZ is sold in March');
    desk.sync.comment(w.project, `note:${theirs.uid}`, 'Is it May now?');
    w.due(desk);
    w.fake.cut = (_method, path) => (path === 'pull' ? 'before' : null);
    await desk.sync.push();
    w.fake.cut = null;
    const there = JSON.stringify(w.teamRecords());
    expect([there.includes('Is it May now?'), there.includes('QUARTZ')]).toEqual([true, false]);
    await w.settle();
    expect(noteOf(ben, 'QUARTZ')).toBeTruthy();
  });
});

// `mypi cloud me off` says that what is on the server stays there until its person forgets the note. MyPi before
// 0.34.2 took a note out of there at its next change, and the other computers read that as "forgotten".
describe('"cloud me off" on one computer', () => {
  const kinds: [string, (w: KeptWorld, desk: Computer) => MemoryItem | Promise<MemoryItem>][] = [
    ['a note about her', (w, desk) => w.about(desk, 'BASALT prefers holidays by the lake')],
    [
      'a note she keeps',
      async (w, desk) => {
        const note = w.add(desk, 'BASALT is sold in May');
        await desk.route('/memory/private', { id: note.id });
        return note;
      },
    ],
  ];
  for (const [what, make] of kinds) {
    const begin = async (w: KeptWorld) => {
      const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
      const note = await make(w, desk);
      await w.settle();
      expect(noteOf(lap, 'BASALT')).toMatchObject({ status: 'active' });
      await desk.route('/cloud/me', { on: false });
      return { desk, lap, note };
    };
    holds(`${what} stays on the laptop, and changes go when it is on again`, async (w) => {
      const { desk, lap, note } = await begin(w);
      desk.memory.items.pin(note.id, true, 'user');
      await w.settle();
      expect(noteOf(lap, 'BASALT')).toMatchObject({ status: 'active' });
      await desk.route('/cloud/me', { on: true });
      await w.settle();
      expect(noteOf(lap, 'BASALT')).toMatchObject({ status: 'pinned' });
    });
    holds(`${what} is retired there when it is on again`, async (w) => {
      const { desk, lap, note } = await begin(w);
      desk.memory.items.update(note.id, { status: 'retired' }, 'retire', 'user');
      await w.settle();
      expect(noteOf(lap, 'BASALT')).toMatchObject({ status: 'active' });
      await desk.route('/cloud/me', { on: true });
      await w.settle();
      expect(noteOf(lap, 'BASALT')).toMatchObject({ status: 'retired' });
    });
    holds(`${what} goes from the laptop when she forgets it`, async (w) => {
      const { desk, lap, note } = await begin(w);
      desk.memory.items.forget(note.id, 'user');
      await w.settle();
      expect(noteOf(lap, 'BASALT')).toBeUndefined();
    });
  }
  holds('a kept note that she shares there goes to the team, and its kept copy goes', async (w) => {
    const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'BASALT is sold in May');
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    await desk.route('/cloud/me', { on: false });
    await desk.route('/memory/share', { id: note.id });
    await w.settle();
    expect(noteOf(ben, 'BASALT')).toBeTruthy();
    expect(state(lap, noteOf(lap, 'BASALT')!.id)).toBeNull();
    expect(desk.sync.live('note', `${note.uid}.me`)).toBe(false);
  });
  holds('a note she keeps while it is off leaves the team, and stays on the laptop', async (w) => {
    const [desk, lap] = [await w.computer('desk'), await w.computer('lap')];
    const ben = await w.computer('ben', w.b.token);
    const note = w.add(desk, 'BASALT is sold in May');
    await w.settle();
    await desk.route('/cloud/me', { on: false });
    await desk.route('/memory/private', { id: note.id });
    await w.settle();
    expect(w.leaks('BASALT', ben)).toEqual([]);
    expect(state(lap, noteOf(lap, 'BASALT')!.id)).toBe('here');
    await desk.route('/cloud/me', { on: true });
    await w.settle();
    expect(noteOf(desk, 'BASALT')).toBeTruthy();
    expect(noteOf(lap, 'BASALT')).toBeTruthy();
    expect(w.leaks('BASALT', ben)).toEqual([]);
  });
});
