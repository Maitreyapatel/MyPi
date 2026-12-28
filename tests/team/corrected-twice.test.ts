import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudWorld, DAY, ownWorld, type Computer } from '../helpers/still-world.js';

// A note that a team has is corrected, and corrected again before the first correction went. Or the correction is
// marked wrong, or it is another note, which her team gets only later. What the team has in use is what she has.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)(
  'a note corrected before its correction went',
  () => {
    let w: Awaited<ReturnType<typeof ownWorld>>;
    beforeEach(async () => void (w = await ownWorld()));
    afterEach(() => w.close());
    const live = (has: string[]) =>
      has
        .filter(
          (line) => !line.startsWith('deleted') && !/"status":"(superseded|retired)"/.test(line),
        )
        .map((line) => /"text":"([^"]*)"/.exec(line)?.[1])
        .sort();
    const edit = (who: Computer, id: number, text: string) =>
      who.route<{ id: number }>('/memory/edit', { id, text });
    const slowly = (who: Computer) => who.memory.updateSettings({ teamPublishDelay: 10 } as never);
    async function shared() {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      await w.settle(ann);
      const note = w.note(ann, repo, 'The export runs at noon');
      await w.settle(ann);
      expect(live(w.teamHas('export'))).toEqual(['The export runs at noon']);
      slowly(ann);
      return { repo, ann, note };
    }

    it('the team has the last words, and not the first ones too', async () => {
      const { ann, note } = await shared();
      const two = await edit(ann, note.id, 'The export runs at midnigth');
      await edit(ann, two.id, 'The export runs at midnight');
      await w.settle(ann);
      expect(live(w.teamHas('export'))).toEqual(['The export runs at midnight']);
      // Ben's computer recalls the same.
      await w.repo('ben/api');
      const ben = await w.computer('ben', w.b.token);
      await w.settle(ben);
      expect(ben.memory.items.list({ limit: 9 }).map((n) => n.text)).toEqual([
        'The export runs at midnight',
      ]);
    });

    it('a correction that was marked wrong before it went leaves nothing in use there', async () => {
      const { ann, note } = await shared();
      const two = await edit(ann, note.id, 'The export runs at midnight');
      await ann.route('/memory/wrong', { id: two.id });
      await w.settle(ann);
      expect(live(w.teamHas('export'))).toEqual([]);
      expect(w.teamHas('midnight')).toEqual([]);
      // Taken back, it goes.
      const { batch } = ann.memory.items
        .journal(9)
        .find((e) => e.item === two.id && e.op !== 'sync')!;
      await ann.route('/memory/undo', { batch });
      await w.settle(ann);
      expect(live(w.teamHas('export'))).toEqual(['The export runs at midnight']);
    });

    it('a teammate’s note corrected twice, too', async () => {
      const repo = await w.repo('ben/api');
      const ben = await w.computer('ben', w.b.token);
      await w.settle(ben);
      w.note(ben, repo, 'The export runs at noon');
      await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      await w.settle(ben, ann);
      slowly(ann);
      const two = await edit(
        ann,
        ann.memory.items.list({ limit: 9 })[0]!.id,
        'It runs at midnigth',
      );
      const three = await edit(ann, two.id, 'It runs at midnight');
      await w.settle(ann, ben);
      expect(live(w.teamHas('runs at'))).toEqual(['It runs at midnight']);
      // The record of Ben's note names the note that went.
      const [first] = w.teamHas('at noon');
      expect(first).toContain(ann.memory.items.get(three.id)!.uid);
    });

    it('a note that takes its place and waits for her: both change at the team when she shares that one', async () => {
      await w.close();
      w = await ownWorld({ joined: false });
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const other = w.note(ann, repo, 'The export runs at noon, but not on Sundays', {
        created: Date.now() - 30 * DAY,
      });
      w.join();
      await w.settle(ann);
      const note = w.note(ann, repo, 'The export runs at noon');
      await w.settle(ann);
      // "Needs a look" on the Memories page: the other one says it better.
      await ann.route('/memory/review', { id: note.id, action: 'replace', by: other.id });
      await w.settle(ann);
      expect(live(w.teamHas('export'))).toEqual(['The export runs at noon']);
      await ann.route('/memory/share', { id: other.id });
      await w.settle(ann);
      expect(live(w.teamHas('export'))).toEqual(['The export runs at noon, but not on Sundays']);
    });

    it('corrected twice on the desktop, and shared on the laptop meanwhile: they were on no list, and wait', async () => {
      await w.close();
      const c = await cloudWorld();
      w = c as never;
      const repo = await c.repo('desk/api');
      const there = await c.repo('lap/api');
      const desk = await c.computer('desk', c.a.token);
      const note = c.note(desk, repo, 'The export runs at noon');
      await c.quiet();
      await c.settle(desk);
      const lap = await c.computer('lap', c.a.token);
      await c.settle(lap);
      slowly(desk);
      const share = async (who: Computer, cwd: string) => {
        const { print, groups } = await who.route<{
          print: string;
          groups: { shared: { text: string }[] };
        }>('/team/share/preview', { cwd, team: c.team.slug });
        await who.route('/team/share', { cwd, team: c.team.slug, print });
        return groups.shared.map((n) => n.text);
      };
      const two = await edit(desk, note.id, 'The export runs at midnigth');
      await edit(desk, two.id, 'The export runs at midnight');
      expect(await share(lap, there)).toEqual(['The export runs at noon']);
      await c.settle(desk, lap);
      expect(live(c.teamHas('export'))).toEqual(['The export runs at noon']);
      expect(c.texts(desk, repo)).toEqual(['The export runs at midnight']);
      // The desktop has them on its list, and then everybody has them.
      expect(await share(desk, repo)).toEqual(['The export runs at midnight']);
      await c.settle(desk, lap);
      expect(live(c.teamHas('export'))).toEqual(['The export runs at midnight']);
      expect(c.texts(lap, there)).toEqual(['The export runs at midnight']);
    });
  },
);
