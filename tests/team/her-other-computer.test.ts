import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudWorld, type Computer } from '../helpers/still-world.js';

// Ann tidies up on the desktop, and shares the project with her team. Her laptop was closed meanwhile. What it hears of
// a note that did not go along is what she did with it, and not only that it is gone from there. And a note that waits
// for her is not lost on the other computer.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)(
  'a project shared while her laptop was closed',
  () => {
    let w: Awaited<ReturnType<typeof cloudWorld>>;
    let desk: Computer;
    let lap: Computer;
    let [repo, there] = ['', ''];
    beforeEach(async () => {
      w = await cloudWorld();
      repo = await w.repo('desk/api');
      there = await w.repo('lap/api');
      desk = await w.computer('desk', w.a.token);
    });
    afterEach(() => w.close());
    const share = async (who = desk, cwd = repo) => {
      const list = await who.route<{ print: string; groups: { shared: { text: string }[] } }>(
        '/team/share/preview',
        { cwd, team: w.team.slug },
      );
      await who.route('/team/share', { cwd, team: w.team.slug, print: list.print });
      return list.groups.shared.map((n) => n.text).sort();
    };
    /** Three notes on both computers. */
    async function start() {
      const old = w.note(desk, repo, 'The parser reads YAML');
      const wrong = w.note(desk, repo, 'The export runs at noon');
      w.note(desk, repo, 'The API listens on port 8080');
      await w.quiet();
      await w.settle(desk);
      lap = await w.computer('lap', w.a.token);
      await w.settle(lap);
      expect(w.texts(lap, there)).toHaveLength(3);
      return { old, wrong };
    }
    const IN_USE = ['The API listens on port 8080', 'The parser reads TOML'];

    it('what she corrected and marked wrong is out of use on the laptop as well, and it does not offer it', async () => {
      const { old, wrong } = await start();
      await desk.route('/memory/edit', { id: old.id, text: 'The parser reads TOML' });
      await desk.route('/memory/wrong', { id: wrong.id });
      await w.settle(desk);
      expect(await share()).toEqual(IN_USE);
      await w.settle(desk);
      await w.settle(lap, desk, lap);
      expect(w.texts(lap, there)).toEqual(IN_USE);
      expect(await share(lap, there)).toEqual(IN_USE);
      await w.settle(lap, desk);
      expect([...w.teamHas('YAML'), ...w.teamHas('noon')]).toEqual([]);
      // Both are there, for her: one was replaced, by the right one, and one is wrong.
      const out = lap.memory.items.list({ status: ['retired', 'superseded'], limit: 9 });
      expect(out.map((n) => [n.text, n.status, n.share]).sort()).toEqual([
        ['The export runs at noon', 'retired', 'local'],
        ['The parser reads YAML', 'superseded', 'local'],
      ]);
      const next = out.find((n) => n.status === 'superseded')!.supersededBy!;
      expect(lap.memory.items.get(next)!.text).toBe('The parser reads TOML');
    });

    it('marked wrong a moment before she shares: the server hears that first', async () => {
      const { wrong } = await start();
      await desk.route('/memory/wrong', { id: wrong.id });
      await share();
      expect(w.teamHas('noon')).toEqual([]);
      await w.settle(lap, desk, lap);
      expect(w.teamHas('noon')).toEqual([]);
      expect(w.texts(lap, there)).not.toContain('The export runs at noon');
    });

    it('when the project cannot move, nothing went, and the laptop has what it had', async () => {
      const { old } = await start();
      await desk.route('/memory/edit', { id: old.id, text: 'The parser reads TOML' });
      await w.settle(desk);
      w.fake.cut = (_method, path) => (path.endsWith('/move') ? 'before' : null);
      await expect(share()).rejects.toThrow();
      w.fake.cut = null;
      await w.settle(desk);
      await w.settle(lap, desk, lap);
      expect(w.texts(lap, there)).toEqual(['The export runs at noon', ...IN_USE].sort());
      expect(w.teamHas('parser')).toEqual([]);
    });

    it('what a server from before took along, and the new one takes back, is out of use on a laptop that slept', async () => {
      w.fake.takesAll = true;
      const { old } = await start();
      await desk.route('/memory/edit', { id: old.id, text: 'The parser reads TOML' });
      await w.settle(desk);
      const mine = desk.sync.projects()[0]!;
      // An older MyPi shares: it leaves nothing behind.
      await w.call(w.a.token, 'POST', `projects/${mine.id}/move`, { team: w.team.id });
      expect(w.teamHas('YAML')).toHaveLength(1);
      // The server is updated.
      w.fake.takesAll = false;
      (w.fake as unknown as { leaveBehind(project: string): void }).leaveBehind(mine.id);
      await w.settle(lap, desk, lap);
      expect(w.teamHas('YAML')).toEqual([]);
      expect(w.texts(lap, there)).toEqual(['The export runs at noon', ...IN_USE].sort());
    });

    it('forgotten after it stayed behind: the server forgets what it said last, too', async () => {
      const { wrong } = await start();
      await desk.route('/memory/wrong', { id: wrong.id });
      await w.settle(desk);
      await share();
      await w.settle(desk);
      const last = () =>
        [...(w.fake as unknown as { lastSaid: Map<string, unknown> }).lastSaid.values()].map(
          (one) => JSON.stringify(one),
        );
      expect(last().join()).toContain('noon');
      await desk.route('/memory/forget', { id: wrong.id });
      await w.settle(desk);
      expect(last()).toEqual([]);
      expect(desk.sync.pending().count).toBe(0);
    });

    it('a keep that she takes back when the project is the team’s: the note waits for her, and the laptop still has it', async () => {
      const { old } = await start();
      await desk.route('/memory/private', { id: old.id });
      const { batch } = desk.memory.items.journal(5).find((e) => e.op === 'private')!;
      await w.settle(desk, lap);
      await share();
      await w.settle(desk, lap);
      await desk.route('/memory/undo', { batch });
      await w.settle(desk, lap);
      await w.settle(desk, lap);
      expect(w.teamHas('YAML')).toEqual([]);
      expect(w.share(desk, old.id)).toBe('local');
      const on = () => lap.memory.items.list({ limit: 9 }).find((n) => n.text.includes('YAML'));
      expect(on()?.share).toBe('private');
      // She shares it then: the team has it, and it is open on both. Nothing of the kept copy stays.
      await desk.route('/memory/share', { id: old.id });
      await w.settle(desk, lap);
      await w.settle(desk, lap);
      expect(w.teamHas('YAML').filter((line) => !line.startsWith('deleted'))).toHaveLength(1);
      expect([w.share(desk, old.id), on()?.share]).toEqual(['shared', 'shared']);
      expect(w.serverHas('YAML').filter((line) => line.startsWith('private'))).toEqual([]);
    });

    it('new words of a note she keeps, shared by themselves with MyPi 0.35.6: a new laptop leaves them with the team', async () => {
      const { old } = await start();
      await share();
      await w.settle(desk, lap);
      await desk.route('/memory/private', { id: old.id });
      const { id } = await desk.route<{ id: number }>('/memory/edit', {
        id: old.id,
        text: 'The parser reads TOML',
      });
      await w.settle(desk);
      const next = desk.memory.items.get(id)!;
      await desk.route('/memory/share', { id });
      await w.settle(desk);
      // As that one leaves it: the copy of the first words goes on naming the one of the new words.
      const me = desk.sync.allProjects().find((p) => p.remote === 'me:')!;
      const uid = `${desk.memory.items.get(old.id)!.uid}.me`;
      const patch = { supersededBy: `${next.uid}.me` };
      const op = { opId: 'as-before', kind: 'note', uid, project: me.id, patch, before: {} };
      await w.call(w.a.token, 'POST', 'push', { ops: [op] });
      const fresh = await w.computer('new', w.a.token);
      await w.settle(fresh, desk, fresh);
      expect(w.teamHas('TOML').filter((line) => !line.startsWith('deleted'))).toHaveLength(1);
      expect(w.share(desk, id)).toBe('shared');
    });

    describe('a note that is open again and waits: her laptop has it from its copy alone', () => {
      let id = 0;
      const EVERY = ['active', 'pinned', 'retired', 'superseded'] as const;
      const on = (who: Computer) =>
        who.memory.items
          .list({ status: [...EVERY], limit: 99 })
          .filter((n) => n.text.includes('parser'))
          .sort((a, b) => a.id - b.id)
          .map((n) => `${n.text}: ${n.status}`);
      beforeEach(async () => {
        const { old } = await start();
        id = old.id;
        await desk.route('/memory/private', { id });
        const { batch } = desk.memory.items.journal(5).find((e) => e.op === 'private')!;
        await w.settle(desk, lap);
        await share();
        await w.settle(desk, lap);
        await desk.route('/memory/undo', { batch });
        await w.settle(desk, lap);
        expect(on(lap)).toEqual(['The parser reads YAML: active']);
      });

      it('marked wrong, it is wrong there too', async () => {
        await desk.route('/memory/wrong', { id });
        await w.settle(desk, lap);
        expect(on(lap)).toEqual(['The parser reads YAML: retired']);
      });

      it('corrected, her laptop has the new words, and the team neither', async () => {
        const { id: next } = await desk.route<{ id: number }>('/memory/edit', {
          id,
          text: 'The parser reads TOML',
        });
        await w.settle(desk, lap);
        await w.settle(desk, lap);
        const both = ['The parser reads YAML: superseded', 'The parser reads TOML: active'];
        expect([on(desk), on(lap)]).toEqual([both, both]);
        expect(w.teamHas('parser')).toEqual([]);
        expect(w.share(desk, next)).toBe('local');
        expect(desk.sync.pending().count).toBe(0);
        // Shared, the team has it, and nothing of its copy stays.
        await desk.route('/memory/share', { id: next });
        await w.settle(desk, lap);
        await w.settle(desk, lap);
        expect(w.teamHas('TOML').filter((line) => !line.startsWith('deleted'))).toHaveLength(1);
        expect(w.serverHas('TOML').filter((line) => line.startsWith('private'))).toEqual([]);
        expect(on(lap)).toEqual(both);
      });

      it.each(['her laptop, which slept', 'a new laptop'])(
        'corrected, and shared a moment later: %s leaves it with the team',
        async (which) => {
          const { id: next } = await desk.route<{ id: number }>('/memory/edit', {
            id,
            text: 'The parser reads TOML',
          });
          await w.settle(desk);
          await desk.route('/memory/share', { id: next });
          await w.settle(desk);
          // By this word MyPi 0.34.2 to 0.35.6 on another computer know that she shared it, too.
          expect(w.teamHas('TOML').join()).toContain('"conflict":null');
          const who = which === 'a new laptop' ? await w.computer('new', w.a.token) : lap;
          await w.settle(who, desk, who);
          expect(w.teamHas('TOML').filter((line) => !line.startsWith('deleted'))).toHaveLength(1);
          expect([on(desk), on(who)].map((all) => all.at(-1))).toEqual([
            'The parser reads TOML: active',
            'The parser reads TOML: active',
          ]);
          expect(who.memory.items.list({ limit: 9 }).map((n) => n.share)).not.toContain('private');
        },
      );

      it('corrected twice before anything went, her laptop has the last words', async () => {
        const edit = (one: number, text: string) =>
          desk.route<{ id: number }>('/memory/edit', { id: one, text });
        const next = await edit(id, 'The parser reads TMOL');
        await edit(next.id, 'The parser reads TOML');
        for (let i = 0; i < 3; i++) await w.settle(desk, lap);
        expect(on(lap).filter((line) => line.endsWith(': active'))).toEqual([
          'The parser reads TOML: active',
        ]);
        expect(on(lap)).toHaveLength(3);
        expect([desk, lap].map((who) => who.sync.pending().count)).toEqual([0, 0]);
      });

      it.each([
        ['corrected', 'edit', ['YAML: superseded', 'TOML: active']],
        ['marked wrong', 'wrong', ['YAML: retired']],
        ['pinned', 'pin', ['YAML: pinned']],
      ] as const)(
        '%s while `mypi cloud me` is off, her laptop hears it once that is on again',
        async (_, act, want) => {
          await desk.route('/cloud/me', { on: false });
          await desk.route(`/memory/${act}`, { id, text: 'The parser reads TOML' });
          await w.settle(desk);
          await desk.route('/cloud/me', { on: true });
          for (let i = 0; i < 3; i++) await w.settle(desk, lap);
          expect(on(lap)).toEqual(want.map((line) => `The parser reads ${line}`));
        },
      );

      it('deleted for good, it is gone from the server and from her laptop', async () => {
        await desk.route('/memory/forget', { id, purge: true });
        await w.settle(desk, lap);
        expect(w.serverHas('YAML')).toEqual([]);
        expect(on(lap)).toEqual([]);
      });

      it('replaced on each, by another note here and by none there, they do not answer each other for ever', async () => {
        const there = lap.memory.items.list({ limit: 9 }).find((n) => n.text.includes('YAML'))!;
        const edits = (who: Computer, one: number, text: string) =>
          who.route<{ id: number }>('/memory/edit', { id: one, text });
        await edits(lap, there.id, 'The parser reads INI');
        const next = await edits(desk, id, 'The parser reads TOML');
        await desk.route('/memory/forget', { id: next.id });
        await w.settle(desk, lap);
        await w.settle(desk, lap);
        const seen = w.fake.seen.length;
        await w.settle(desk, lap);
        await w.settle(desk, lap);
        expect(w.fake.seen.slice(seen).filter((s) => s.path === 'push')).toEqual([]);
      });

      it('pinned on the laptop, it is pinned on the desktop, and still open', async () => {
        const there = lap.memory.items.list({ limit: 9 }).find((n) => n.text.includes('YAML'))!;
        lap.memory.items.pin(there.id, true, 'user');
        await w.settle(lap, desk);
        expect(on(desk)).toEqual(['The parser reads YAML: pinned']);
        expect(w.share(desk, id)).toBe('local');
        expect(w.teamHas('YAML')).toEqual([]);
      });
    });
  },
);
