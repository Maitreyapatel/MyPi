import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Memory } from '@mypi/memory';
import { ownWorld, type Computer } from '../helpers/still-world.js';

// What Ann does with a note while she is signed out, or while MyPi before 0.35.7 ran, which told nobody later.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('what nobody could tell the server', () => {
  let w: Awaited<ReturnType<typeof ownWorld>>;
  beforeEach(async () => void (w = await ownWorld()));
  afterEach(() => w.close());
  const live = (word: string) =>
    w
      .teamHas(word)
      .filter(
        (line) => !line.startsWith('deleted') && !/"status":"(superseded|retired)"/.test(line),
      )
      .map((line) => /"text":"([^"]*)"/.exec(line)?.[1])
      .sort();
  const LATER = 'The export runs at midnight';
  const acts: [string, (ann: Computer, id: number) => unknown, string[]][] = [
    ['corrects it', (ann, id) => ann.route('/memory/edit', { id, text: LATER }), [LATER]],
    [
      'learns other words for it',
      (ann, id) => ann.memory.items.update(id, { text: LATER }, 'update', 'extract'),
      [LATER],
    ],
    ['marks it wrong', (ann, id) => ann.route('/memory/wrong', { id }), []],
    ['keeps it', (ann, id) => ann.route('/memory/here', { id }), []],
    ['forgets it', (ann, id) => ann.route('/memory/forget', { id }), []],
    [
      'takes back that she wrote it',
      (ann, id) => {
        const { batch } = ann.memory.items
          .journal(20)
          .find((e) => e.item === id && e.op === 'add')!;
        return ann.route('/memory/undo', { batch });
      },
      [],
    ],
    ['deletes it for good', (ann, id) => ann.route('/memory/forget', { id, purge: true }), []],
  ];

  describe('signed out', () => {
    it.each(acts)(
      'she %s: the team has the same once she is signed in again',
      async (_, act, has) => {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const note = w.note(ann, repo, 'The export runs at noon');
        await w.settle(ann);
        await w.signOut(ann, w.a.token);
        await act(ann, note.id);
        expect(live('export')).toEqual(['The export runs at noon']);
        await w.signIn(ann);
        await w.settle(ann);
        expect(live('export')).toEqual(has);
        expect(ann.sync.pending().count).toBe(0);
      },
    );

    it('a note that no server has leaves nothing to send', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      await w.settle(ann);
      await w.signOut(ann, w.a.token);
      const note = w.note(ann, repo, 'The parser reads YAML');
      await ann.route('/memory/pin', { id: note.id });
      await ann.route('/memory/forget', { id: note.id });
      expect(ann.sync.pending().count).toBe(0);
    });
  });

  describe('the first start after an older MyPi', () => {
    /** As an older MyPi leaves the memory: neither since when the team has the project, nor what went on, is written down. */
    async function older(before: (ann: Computer, repo: string) => unknown) {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      await w.settle(ann);
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      await before(ann, repo);
      ann.sync.stop();
      ann.memory.db.exec(
        "DELETE FROM meta WHERE key IN ('team.since', 'team.compared'); DELETE FROM journal WHERE batch GLOB 'passed:*'",
      );
      ann.memory.close();
      w.computers.splice(w.computers.indexOf(ann), 1);
      return { repo, now: () => w.computer('ann', w.a.token) };
    }

    it('what was on its way goes on, also when it is corrected or the correction is taken back', async () => {
      const { now } = await older((ann, repo) => {
        w.note(ann, repo, 'The parser reads YAML');
        w.note(ann, repo, 'The export runs at noon');
      });
      const ann = await now();
      const on = (word: string) =>
        ann.memory.items.list({ limit: 9 }).find((n) => n.text.includes(word))!;
      await ann.route('/memory/edit', { id: on('YAML').id, text: 'The parser reads TOML' });
      await ann.route('/memory/edit', { id: on('noon').id, text: LATER });
      const { batch } = ann.memory.items.journal(9).find((e) => e.op === 'supersede')!;
      await ann.route('/memory/undo', { batch });
      await w.settle(ann);
      expect(live('parser')).toEqual(['The parser reads TOML']);
      expect(live('export')).toEqual(['The export runs at noon']);
    });

    it('one that was held back for a secret goes once that is out', async () => {
      const { now } = await older(async (ann, repo) => {
        w.note(ann, repo, 'The parser box: password is hunter2hunter2');
        await w.settle(ann);
      });
      const ann = await now();
      const [note] = ann.memory.items.list({ limit: 9 });
      expect(note!.share).toBe('blocked');
      await ann.route('/memory/edit', { id: note!.id, text: 'The parser box is in the cellar' });
      await w.settle(ann);
      expect(live('parser')).toEqual(['The parser box is in the cellar']);
    });

    it('new words of a note that waits for her do not, though the older one had put them on their way', async () => {
      const { repo, now } = await older((ann, repo) => {
        const from = w.note(ann, repo, 'The QUARTZ parser is a mess', {
          created: Date.now() - 30 * 86_400_000,
        });
        const next = ann.memory.items.supersede(from.id, 'The QUARTZ parser is fine', 'user');
        ann.memory.items.mark(from.id, 'local');
        ann.memory.items.mark(next.id, 'pending');
        ann.sync.queue('note', next.uid!, w.project, 600_000);
      });
      const ann = await now();
      await w.settle(ann);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      expect(ann.memory.items.list({ limit: 9 }).map((n) => n.share)).toEqual(['local']);
      expect(w.texts(ann, repo)).toEqual(['The QUARTZ parser is fine']);
    });

    it('new words of a note that the team has go there, also when she had shared that one by itself', async () => {
      const { now } = await older(async (ann, repo) => {
        ann.memory.updateSettings({ teamPublishDelay: 0 } as never);
        const kept = w.note(ann, repo, 'The parser reads YAML');
        const personal = w.note(ann, repo, 'I prefer that the export runs at noon');
        await w.settle(ann);
        await ann.route('/memory/private', { id: kept.id });
        await w.settle(ann);
        for (const { id } of [kept, personal]) await ann.route('/memory/share', { id });
        await w.settle(ann);
        expect([...live('parser'), ...live('export')]).toHaveLength(2);
      });
      const ann = await now();
      const on = (word: string) =>
        ann.memory.items.list({ limit: 9 }).find((n) => n.text.includes(word))!;
      await ann.route('/memory/edit', { id: on('YAML').id, text: 'The parser reads TOML' });
      await ann.route('/memory/edit', { id: on('noon').id, text: LATER });
      await w.settle(ann);
      expect(live('parser')).toEqual(['The parser reads TOML']);
      expect(live('export')).toEqual([LATER]);
    });

    it('what she marked wrong and forgot while signed out goes too', async () => {
      const { now } = await older(async (ann, repo) => {
        const [one, two] = [
          w.note(ann, repo, 'The parser reads YAML'),
          w.note(ann, repo, 'The export runs at noon'),
        ];
        await w.settle(ann);
        expect([...live('parser'), ...live('export')]).toHaveLength(2);
        await w.signOut(ann, w.a.token);
        await ann.route('/memory/wrong', { id: one.id });
        await ann.route('/memory/forget', { id: two.id });
        ann.memory.db.exec('DELETE FROM team_outbox');
        await w.signIn(ann);
      });
      await w.settle(await now());
      expect([...live('parser'), ...live('export')]).toEqual([]);
    });

    it('what she writes before the service is signed in belongs to the time after', async () => {
      const { repo, now } = await older(() => undefined);
      // Nobody can sign in yet: a keyring is locked at the start of a computer.
      const root = join(w.dir, 'ann');
      const memory = Memory.open({ vault: join(root, 'vault'), sessions: join(root, 'sessions') });
      w.note({ memory }, repo, 'The parser reads YAML');
      memory.close();
      const ann = await now();
      await w.settle(ann);
      expect(live('parser')).toEqual(['The parser reads YAML']);
    });
  });
});
