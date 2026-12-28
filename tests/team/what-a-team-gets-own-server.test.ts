// The same on a server of the team's own (0.35.7): nobody has a private workspace there, so what a team does not have is
// on her computers alone.
import { describe, expect, it } from 'vitest';
import { applyExtraction, consolidateWithModel, forgetIdentities, type Delta } from '@mypi/memory';
import { ownWorld, REMOTE, DAY, type StillWorld, type Computer } from '../helpers/still-world.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { git } from '../helpers/tmp.js';

const T = 60_000;
/** A note of hers in the team's project, from a folder that became the repository: newer than the project here. */
async function fromFolder(w: StillWorld, ann: Computer, text: string) {
  const at = w.folder('ann/api');
  const n = w.note(ann, at, text);
  git(at, 'init', '-q');
  git(at, 'remote', 'add', 'origin', REMOTE);
  forgetIdentities();
  await ann.route('/session/start', { cwd: at, session: 's0' });
  await w.settle(ann);
  return { n, at };
}
/** A model merges all that it is shown, in each call. */
const merges = (seen: string[]) =>
  fakeLlm([
    (_system, user) => {
      const lines = user.split('\n').filter((line) => /^\d+ · /.test(line));
      seen.push(lines.join('\n'));
      const ids = lines.map((line) => Number(line.split(' · ')[0]));
      const text = `All of it: ${lines.map((line) => line.split(' · ')[2]!.replace(/password is \S+/, 'it is locked')).join('; ')}`;
      return JSON.stringify({ actions: ids.length > 1 ? [{ action: 'merge', ids, text }] : [] });
    },
  ]);

// Only the test makes something sync here, and a server of its own could not be held still like that.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('what a team gets', () => {
  it(
    'a note she forgot while signed out, and brings back after she signed in, stays with her',
    async () => {
      const w = await ownWorld();
      try {
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const { n } = await fromFolder(w, ann, 'The QUARTZ parser is a mess');
        expect(w.share(ann, n.id)).toBe('local');
        await w.signOut(ann, w.a.token);
        const { batch } = await ann.route<{ batch: string }>('/memory/forget', { id: n.id });
        await w.signIn(ann);
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a model does not read a note held back for its secret beside one that the team has',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ box: password is hunter2hunter2');
        w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('blocked');
        const seen: string[] = [];
        await consolidateWithModel(ann.memory.db, ann.memory.items, merges(seen));
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note that the list held back for a secret stays with her when learning writes it anew',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ box: password is hunter2hunter2', {
          created: Date.now() - 30 * DAY,
        });
        w.join();
        await w.settle(ann);
        const { groups } = await ann.route<{ groups: Record<string, unknown[]> }>(
          '/team/share/preview',
          { cwd: repo },
        );
        expect(JSON.stringify(groups.blocked)).toContain('QUARTZ');
        await ann.route('/team/share', { cwd: repo });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        const quote = 'look at the box again';
        const delta = {
          session: 's9',
          project: ann.memory.project(repo).id,
          cwd: repo,
          transcript: `user: please ${quote}`,
          lastEntry: null,
          endOffset: 0,
        } as unknown as Delta;
        await applyExtraction(
          { db: ann.memory.db, items: ann.memory.items, llm: fakeLlm(['{}']) },
          delta,
          {
            ops: [{ op: 'update', id: n.id, text: 'The QUARTZ box is locked', quote }],
            episode: null,
          },
          new Set([n.id]),
        );
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note learned while she reads the list stops the sharing',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        w.note(ann, repo, 'The parser reads YAML');
        w.join();
        const { groups } = await ann.route<{ groups: Record<string, unknown[]> }>(
          '/team/share/preview',
          { cwd: repo },
        );
        expect(JSON.stringify(groups)).not.toContain('QUARTZ');
        // She was in no hurry, and the session before ended. Its project is not known as the team's here.
        w.note(ann, repo, 'The QUARTZ parser is a mess', { source: 'session:s1' });
        await expect(ann.route('/team/share', { cwd: repo })).rejects.toMatchObject({
          code: 'LIST_CHANGED',
        });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.teamHas('YAML')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a share that she takes back at once leaves nothing half shared',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML', { created: Date.now() - 30 * DAY });
        w.join();
        await w.settle(ann);
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        const { batch } = ann.memory.items
          .journal(5)
          .find((e) => e.item === n.id && e.op === 'share')!;
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        // Either it is gone from the team, or its correction goes there.
        const gone = !w.teamHas('YAML').some((line) => !line.startsWith('deleted'));
        await ann.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await w.settle(ann);
        expect(gone || w.teamHas('TOML').length === 1).toBe(true);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'nor for a note of a folder that became the repository',
    async () => {
      const w = await ownWorld();
      try {
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const { n } = await fromFolder(w, ann, 'The parser reads YAML');
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        const { batch } = ann.memory.items
          .journal(5)
          .find((e) => e.item === n.id && e.op === 'share')!;
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        const gone = !w.teamHas('YAML').some((line) => !line.startsWith('deleted'));
        await ann.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await w.settle(ann);
        expect(gone || w.teamHas('TOML').length === 1).toBe(true);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'learning puts no words of an unshared note into one that the team has',
    async () => {
      const w = await ownWorld();
      try {
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const { at } = await fromFolder(w, ann, 'The QUARTZ parser is a mess');
        const open = w.note(ann, at, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        const quote = 'look at the parser again';
        const delta = {
          session: 's9',
          project: ann.memory.project(at).id,
          cwd: at,
          transcript: `user: please ${quote}`,
          lastEntry: null,
          endOffset: 0,
        } as unknown as Delta;
        const done = await applyExtraction(
          { db: ann.memory.db, items: ann.memory.items, llm: fakeLlm(['{}']) },
          delta,
          {
            ops: [
              {
                op: 'update',
                id: open.id,
                text: 'The QUARTZ parser reads YAML, and is a mess',
                quote,
              },
            ],
            episode: null,
          },
          new Set([open.id]),
        );
        // Her own computer has the new words. They wait with the other ones, and the team goes on with what it has.
        expect(done).toMatchObject({ updated: 1, skipped: 0 });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.teamHas('reads YAML').join()).toContain('"status":"active"');
        expect(w.texts(ann, at)).toContain('The QUARTZ parser reads YAML, and is a mess');
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'new words that 0.35.6 had put on their way before she upgraded stay with her',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser is a mess', { created: Date.now() - 30 * DAY });
        w.join();
        await w.settle(ann);
        // 0.35.6 gave a correction its ten minutes, as a new note. Then she upgrades.
        const next = ann.memory.items.supersede(
          n.id,
          'The QUARTZ parser is a mess',
          'user correction',
        );
        ann.memory.db.prepare("UPDATE items SET share = 'pending' WHERE id = ?").run(next.id);
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'old words of a note she corrected before she shared stay with her',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess, and Ben wrote it');
        await ann.route('/memory/edit', { id: n.id, text: 'The parser needs work' });
        w.join();
        await w.settle(ann);
        await ann.route('/team/share', { cwd: repo });
        await w.settle(ann);
        expect(w.teamHas('needs work')).toHaveLength(1);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note that the team has stays there when one that it does not have takes its place',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const old = w.note(ann, repo, 'The QUARTZ parser is a mess', {
          created: Date.now() - 30 * DAY,
        });
        w.join();
        await w.settle(ann);
        const open = w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        await ann.route('/memory/review', { id: open.id, action: 'replace', by: old.id });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        const live = w.server
          .records()
          .filter((r) => r.kind === 'note' && !r.deleted && r.data.status === 'active');
        expect(live.length).toBeGreaterThan(0);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note shared, corrected, and the share taken back before anything went: neither goes',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        const n = w.note(ann, repo, 'The parser is a mess', { created: Date.now() - 30 * DAY });
        w.join();
        await w.settle(ann);
        await ann.route('/memory/share', { id: n.id });
        const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'share')!;
        await ann.route('/memory/edit', { id: n.id, text: 'The QUARTZ parser is a mess' });
        await ann.route('/memory/undo', { batch });
        expect(w.teamHas('parser')).toEqual([]);
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note shared, forgotten, and both taken back, the share first, stays with her',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess', {
          created: Date.now() - 30 * DAY,
        });
        w.join();
        await w.settle(ann);
        await ann.route('/memory/share', { id: n.id });
        const share = ann.memory.items.journal(5).find((e) => e.op === 'share')!.batch;
        const { batch } = await ann.route<{ batch: string }>('/memory/forget', { id: n.id });
        await ann.route('/memory/undo', { batch: share });
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'of a new note that she corrects before it goes, the team gets the last words alone',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        const wrong = w.note(ann, repo, 'QUARTZ was never tested');
        const next = await ann.route<{ id: number }>('/memory/edit', {
          id: n.id,
          text: 'The parser needs tests',
        });
        await ann.route('/memory/wrong', { id: wrong.id });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.teamHas('needs tests')).toHaveLength(1);
        // Once the team has a note, it hears what becomes of it: the words before say where the new ones are from.
        await ann.route('/memory/edit', { id: next.id, text: 'The parser has tests now' });
        await w.settle(ann);
        expect(w.teamHas('needs tests')).toHaveLength(1);
        expect(w.teamHas('has tests now')).toHaveLength(1);
        // Brought back, a note that waits is in use again. It was written here, in the team's project.
        await ann.route('/memory/restore', { id: wrong.id });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'new words of a note that waits stay with her, also when she forgets the old ones',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        w.join();
        await w.settle(ann);
        const next = await ann.route<{ id: number }>('/memory/edit', {
          id: n.id,
          text: 'The QUARTZ parser was never right',
        });
        await ann.route('/memory/forget', { id: n.id });
        ann.memory.items.pin(next.id, true, 'user');
        await w.settle(ann);
        expect(w.share(ann, next.id)).toBe('local');
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note she shared by itself in a folder waits when the folder becomes the repository of the team',
    async () => {
      const w = await ownWorld();
      try {
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const at = w.folder('ann/trial');
        const n = w.note(ann, at, 'The QUARTZ parser is a mess');
        await ann.route('/memory/share', { id: n.id });
        git(at, 'init', '-q');
        git(at, 'remote', 'add', 'origin', REMOTE);
        forgetIdentities();
        for (const session of ['s1', 's2']) {
          await ann.route('/session/start', { cwd: at, session });
          await w.settle(ann);
        }
        expect(w.texts(ann, at)).toEqual(['The QUARTZ parser is a mess']);
        expect([w.share(ann, n.id), w.teamHas('QUARTZ')]).toEqual(['local', []]);
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'she shares the new words of a note, and forgets it: undoing the change brings the old ones back, for her alone',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        w.join();
        await w.settle(ann);
        const text = 'The parser needs tests';
        ann.memory.items.update(n.id, { text }, 'edit', 'user', 'edit:then');
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('needs tests')).toHaveLength(1);
        await ann.route('/memory/forget', { id: n.id });
        await w.settle(ann);
        await ann.route('/memory/undo', { batch: 'edit:then' });
        await w.settle(ann);
        expect(w.texts(ann, repo)).toEqual(['The QUARTZ parser is a mess']);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        // Words that she writes from here on are for her as well, until she shares the note again.
        const said = 'The QUARTZ parser drops a line';
        ann.memory.items.update(n.id, { text: said }, 'edit', 'user');
        await w.settle(ann);
        expect(w.teamHas('needs tests').filter((line) => !line.startsWith('deleted'))).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );
});
