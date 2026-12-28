// A note Ann keeps from her team, or one about her, reaches Ben by no way (0.34.2), wherever its project goes.
// What is said of notes, and what the walks found: kept-everywhere-said.test.ts.
import { describe, expect } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { forgetIdentities, keptOf, mergeProjects } from '@mypi/memory';
import { toHerself } from '@mypi/team';
import { noteOf, until, type Computer, type KeptWorld } from '../helpers/kept-world.js';
import { mergeAsShown } from '../helpers/team-person.js';
import { git, gitRepo } from '../helpers/tmp.js';
import { holds, PRIVATE, WAYS, state, batchOf, share, olderPush } from '../helpers/kept-cases.js';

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
      await mergeAsShown(lap, from, into);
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
      await mergeAsShown(desk, from, into);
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
          patch: { status: 'superseded', supersededBy: `${next}.me` },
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
