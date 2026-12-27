// 0.35: a run in a team's project gives the team its goal, tries, findings, playbook and report, so it
// reads only the notes the team has. Here each kind of note holds a word of its own, the stand-in model
// repeats every such word it is told, wherever a run's agents can say something, and the test looks at
// what the server holds. A private run reads everything, and the server gets nothing of it.
// Chats that start runs, and projects that move, are in run-reads-moves.test.ts.
import { describe, expect, it } from 'vitest';
import {
  world,
  ben,
  SECRET,
  KNOWN,
  heard,
  atWork,
  onServer,
  lessons,
  run,
} from '../helpers/run-reads.js';

describe.each(['improve', 'build', 'investigate'] as const)(
  '%s, in a project of a team',
  (name) => {
    it('reads what the team has and no more, whatever its agents ask, and so does all it shares', async () => {
      const work = await atWork();
      const { started, ended } = await run(work, name, { lead: true, agents: 2 });
      expect([ended.error, ended.state]).toEqual([null, 'done']);
      expect(started.recall).toBe('team');
      const all = heard.join('\n');
      expect(SECRET.filter((word) => all.includes(word))).toEqual([]);
      // It is no empty run: it had the team's notes, its handbook and its tries, and says them again.
      const its = name === 'investigate' ? KNOWN.slice(0, 2) : KNOWN;
      expect(its.filter((word) => !all.includes(word))).toEqual([]);
      const server = onServer();
      expect(SECRET.filter((word) => server.includes(word))).toEqual([]);
      const record = JSON.stringify(ben.sync.record('run', `${ben.id}:${ended.id}`)!.data);
      expect(record).toContain('SHAREDMARK');
      if (name !== 'investigate') expect(record).toContain('"evidence":');
      // Its lessons go to the team, as before.
      expect(lessons(ended.id).length).toBeGreaterThan(0);
      expect(lessons(ended.id).every((note) => note.share === 'shared')).toBe(true);
      // The idea of its spec that a private run found dead is not held back by it: that would name the run.
      if (name === 'improve')
        expect(JSON.stringify(ben.memory.db.prepare('SELECT * FROM nodes').all())).not.toContain(
          'HUSH',
        );
    }, 90_000);

    it('marked private it reads everything, and the server gets nothing of it, its lessons neither', async () => {
      const work = await atWork();
      const before = world.server.records().filter((r) => r.kind === 'run').length;
      const { started, ended } = await run(work, name, { private: true, lead: true, agents: 2 });
      expect([ended.error, ended.state, started.recall]).toEqual([null, 'done', 'private']);
      const all = heard.join('\n');
      const read = ['KEPTMARK', 'HEREMARK', 'ABOUTMARK', 'LOOKSMARK', 'WAITSMARK', 'SHAREDMARK'];
      expect(read.filter((word) => !all.includes(word))).toEqual([]);
      if (name !== 'investigate') expect(all).toContain('HUSHMARK');
      const server = onServer();
      expect(SECRET.filter((word) => server.includes(word))).toEqual([]);
      expect(server).not.toContain(ended.id);
      expect(world.server.records().filter((r) => r.kind === 'run')).toHaveLength(before);
      expect(lessons(ended.id).length).toBeGreaterThan(0);
      expect(lessons(ended.id)).toEqual(
        lessons(ended.id).map((note) => ({ ...note, share: 'private', private_to: 'me' })),
      );
    }, 90_000);
  },
);
