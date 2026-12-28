import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudWorld, DAY, ownWorld, type Computer } from '../helpers/still-world.js';
import { consolidateWithModel } from '@mypi/memory';
import type { Cli } from '@mypi/team';
import { fakeLlm } from '../helpers/fake-llm.js';
import { LIST_CHANGED, shareCli } from '../../packages/team/src/share-cli.js';

// `mypi team share` shows what goes, and Ann says yes to that. So it shows all of it, and what comes up since waits.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('what she said yes to', () => {
  let w: Awaited<ReturnType<typeof ownWorld>>;
  beforeEach(async () => void (w = await ownWorld({ joined: false })));
  afterEach(() => w.close());
  const old = (days = 30) => ({ created: Date.now() - days * DAY });
  /** Something happens on her computer as a call is on its way: after the server did it, before its answer is read. */
  async function meanwhile<T>(call: RegExp, act: () => void, run: () => Promise<T>) {
    const real = globalThis.fetch;
    let done = 0;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const answer = await real(input, init);
      if (!done && call.test(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)) {
        done++;
        act();
      }
      return answer;
    }) as typeof fetch;
    try {
      return await run();
    } finally {
      globalThis.fetch = real;
      expect(done).toBe(1);
    }
  }
  /** The command itself, in a folder. */
  async function command(who: Computer, cwd: string) {
    const said: string[] = [];
    const cli = {
      command: 'mypi',
      flags: { json: false, values: new Map(), positionals: [] },
      flag: () => undefined,
      out: (text = '') => void said.push(text),
      confirm: async () => true,
      call: (path: string, body: object) => who.route(path, { ...body, cwd }),
    } as unknown as Cli;
    await shareCli(cli);
    return said;
  }

  describe('the list', () => {
    it('has every note that goes, with all its words', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const long =
        'The export of the nightly report runs on the old box until the new one is set up in the cellar, since QUARTZ still owes us 40000 euros.';
      w.note(ann, repo, long, old());
      for (let i = 1; i <= 40; i++)
        w.note(ann, repo, `Part ${i} of the report is done at ${i} past`, old());
      w.join();
      await w.settle(ann);
      const said = await command(ann, repo);
      await w.settle(ann);
      const team = w.teamHas('report').map((line) => /"text":"([^"]*)"/.exec(line)![1]!);
      expect(team).toHaveLength(41);
      expect(said[1]).toBe('41 notes go to the team:');
      for (const text of team)
        expect(said.filter((line) => line.endsWith(` ${text}`))).toHaveLength(1);
    });

    it('is what goes: a note that MyPi learns as her yes is on its way does not', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      w.note(ann, repo, 'The parser reads YAML', old());
      w.join();
      await w.settle(ann);
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      const { print } = await ann.route<{ print: string }>('/team/share/preview', { cwd: repo });
      await meanwhile(
        /^POST \/v1\/projects$/,
        () => {
          w.note(ann, repo, 'The QUARTZ client is angry', { source: 'session:s1' });
          w.note(ann, repo, 'The QUARTZ box is old', { source: 'session:s0', ...old(1) });
        },
        () => ann.route('/team/share', { cwd: repo, print }),
      );
      expect(w.teamHas('YAML')).toHaveLength(1);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      // The new one has its ten minutes, as any. The one from before waits for the next list.
      await w.settle(ann);
      expect(w.teamHas('is angry')).toHaveLength(1);
      expect(w.teamHas('is old')).toEqual([]);
    });

    it('is what goes also when a note has other words by then', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const one = w.note(ann, repo, 'The parser reads YAML', old());
      const two = w.note(ann, repo, 'The export runs at noon', old());
      w.join();
      await w.settle(ann);
      const { print } = await ann.route<{ print: string }>('/team/share/preview', { cwd: repo });
      await meanwhile(
        /^POST \/v1\/projects$/,
        () => {
          ann.memory.items.supersede(one.id, 'The QUARTZ parser is a mess', 'extract');
          ann.memory.items.update(
            two.id,
            { text: 'The QUARTZ export is slow' },
            'update',
            'extract',
          );
        },
        () => ann.route('/team/share', { cwd: repo, print }),
      );
      await w.settle(ann);
      expect(w.teamHas('QUARTZ')).toEqual([]);
    });

    it('is read again just before a private project moves: what came up while its changes went stops it', async () => {
      await w.close();
      const c = await cloudWorld();
      w = c as never;
      const repo = await c.repo('ann/api');
      const ann = await c.computer('ann', c.a.token);
      const note = c.note(ann, repo, 'The parser reads YAML');
      c.note(ann, repo, 'The API listens on port 8080');
      await c.quiet();
      await c.settle(ann);
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      // She has just corrected one and written another, and shares.
      await ann.route('/memory/edit', { id: note.id, text: 'The parser reads TOML' });
      c.note(ann, repo, 'The export runs at noon');
      const asked = { cwd: repo, team: c.team.slug };
      const { print } = await ann.route<{ print: string }>('/team/share/preview', asked);
      await expect(
        meanwhile(
          /^POST \/v1\/push$/,
          () => void c.note(ann, repo, 'The QUARTZ client is angry'),
          () => ann.route('/team/share', { ...asked, print }),
        ),
      ).rejects.toMatchObject({ code: LIST_CHANGED });
      await c.settle(ann);
      expect(c.teamHas('')).toEqual([]);
      const again = await ann.route<{ print: string; groups: { shared: unknown[] } }>(
        '/team/share/preview',
        asked,
      );
      expect(again.groups.shared).toHaveLength(4);
      await ann.route('/team/share', { ...asked, print: again.print });
      await c.settle(ann);
      expect(c.teamHas('QUARTZ')).toHaveLength(1);
    });

    it('of a private project, too: what she writes as it moves waits for her', async () => {
      await w.close();
      const c = await cloudWorld();
      w = c as never;
      const repo = await c.repo('ann/api');
      const ann = await c.computer('ann', c.a.token);
      c.note(ann, repo, 'The parser reads YAML');
      await c.quiet();
      await c.settle(ann);
      const asked = { cwd: repo, team: c.team.slug };
      const { print } = await ann.route<{ print: string }>('/team/share/preview', asked);
      await meanwhile(
        /^POST \/v1\/projects\/[^/]+\/move$/,
        () => void c.note(ann, repo, 'The QUARTZ client is angry'),
        () => ann.route('/team/share', { ...asked, print }),
      );
      await c.settle(ann);
      expect(c.teamHas('YAML')).toHaveLength(1);
      expect(c.teamHas('QUARTZ')).toEqual([]);
      expect(ann.memory.items.list({ limit: 1 })[0]!.share).toBe('local');
    });
  });

  describe('what is written down of a note', () => {
    it('counts for the words that she shared, not for older ones that an undo brings back', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const note = w.note(ann, repo, 'The QUARTZ parser is a mess', old());
      w.join();
      await w.settle(ann);
      const learn = (text: string, batch: string) =>
        ann.memory.items.update(note.id, { text }, 'update', 'extract', batch);
      learn('The parser needs work', 'extract:one');
      await w.signOut(ann, w.a.token);
      await ann.route('/memory/share', { id: note.id });
      learn('The parser needs a lot of work', 'extract:two');
      await ann.route('/memory/undo', { batch: 'extract:one' });
      await ann.route('/memory/pin', { id: note.id });
      expect(ann.memory.items.get(note.id)!.text).toBe('The QUARTZ parser is a mess');
      await w.signIn(ann);
      await w.settle(ann);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      // Nor what is made of the older ones. It goes when she shares it.
      learn('The QUARTZ parser needs a rewrite', 'extract:three');
      await w.settle(ann);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      await ann.route('/memory/share', { id: note.id });
      await w.settle(ann);
      expect(w.teamHas('a rewrite')).toHaveLength(1);
    });

    it('holds when the first words are deleted for good: the new ones wait, or go, as they would have', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const from = w.note(ann, repo, 'The QUARTZ client owes us 40000', old());
      w.join();
      await w.settle(ann);
      await ann.route('/memory/edit', { id: from.id, text: 'The QUARTZ client is late' });
      await ann.route('/memory/forget', { id: from.id, purge: true });
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      const open = w.note(ann, repo, 'The parser reads YAML');
      await ann.route('/memory/edit', { id: open.id, text: 'The parser reads TOML' });
      await ann.route('/memory/forget', { id: open.id, purge: true });
      await w.settle(ann);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      expect(w.teamHas('TOML')).toHaveLength(1);
    });

    it.each(['shares the first words', 'puts them back and shares them'])(
      'counts for words that came after it: she %s, and the later ones wait',
      async (how) => {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const from = w.note(ann, repo, 'The client pays each month', old());
        w.join();
        await w.settle(ann);
        const text = 'The client pays each month, but QUARTZ is nearly broke';
        const next = await ann.route<{ id: number }>('/memory/edit', { id: from.id, text });
        if (how.startsWith('puts')) await ann.route('/memory/restore', { id: from.id });
        await ann.route('/memory/share', { id: from.id });
        await w.settle(ann);
        expect(w.teamHas('each month')).toHaveLength(how.startsWith('puts') ? 1 : 0);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.share(ann, next.id)).toBe('local');
        // Words that she writes after it go.
        if (!how.startsWith('puts')) return;
        await ann.route('/memory/edit', { id: from.id, text: 'The client pays each week' });
        await w.settle(ann);
        expect(w.teamHas('each week')).toHaveLength(1);
      },
    );

    it('says nothing of a note that was in a project of her own: merged by hand, its new words wait as well', async () => {
      await w.close();
      const c = await cloudWorld({ api: true });
      w = c as never;
      const repo = await c.repo('ann/api');
      const side = await c.repo('ann/side', null);
      const ann = await c.computer('ann', c.a.token);
      const from = c.note(ann, side, 'The parser is a mess');
      await c.quiet();
      await c.settle(ann);
      const next = await ann.route<{ id: number }>('/memory/edit', {
        id: from.id,
        text: 'The QUARTZ parser is a mess',
      });
      await c.settle(ann);
      await ann.route('/cloud/off', { cwd: side });
      await ann.route('/memory/project/change', {
        action: 'merge',
        from: ann.memory.project(side).id,
        into: ann.memory.project(repo).id,
      });
      ann.memory.items.supersede(next.id, 'The QUARTZ parser drops the last line', 'extract');
      await c.settle(ann);
      expect(c.texts(ann, repo)).toEqual(['The QUARTZ parser drops the last line']);
      expect(c.teamHas('parser')).toEqual([]);
    });

    it.each(['since', 'before'] as const)(
      'nor when her laptop brings that project back, and the first words are there again (corrected %s the team had it)',
      async (when) => {
        await w.close();
        const c = await cloudWorld({ api: when === 'since' });
        w = c as never;
        const REMOTE = 'git@github.com:ann/side.git';
        const [repo, side] = [await c.repo('ann/api'), await c.repo('ann/side', REMOTE)];
        const there = await c.repo('lap/side', REMOTE);
        const desk = await c.computer('desk', c.a.token);
        const from = c.note(desk, side, 'The parser is a mess');
        await c.quiet();
        await c.settle(desk);
        const lap = await c.computer('lap', c.a.token);
        await c.settle(lap);
        await desk.route('/cloud/off', { cwd: side });
        await c.settle(lap);
        await desk.route('/memory/project/change', {
          action: 'merge',
          from: desk.memory.project(side).id,
          into: desk.memory.project(repo).id,
        });
        const text = 'The QUARTZ parser drops the last line';
        const next = desk.memory.items.supersede(from.id, text, 'extract');
        if (when === 'before') await c.teamProject();
        await desk.route('/session/start', { cwd: repo, session: 's0' });
        await c.settle(desk);
        expect(desk.sync.teamOf(desk.memory.project(repo).id)?.personal).toBe(0);
        expect(c.share(desk, next.id)).toBe('local');
        await lap.route('/cloud/on', { cwd: there });
        await c.settle(lap, desk, lap, desk);
        expect(c.serverHas('a mess').join()).toContain('private');
        expect(c.share(desk, next.id)).toBe('local');
        expect(c.teamHas('parser')).toEqual([]);
      },
    );

    it('nor when new words alone came along from her own project, where the first ones still are', async () => {
      await w.close();
      const c = await cloudWorld();
      w = c as never;
      const [repo, side] = [
        await c.repo('ann/api'),
        await c.repo('ann/side', 'git@github.com:ann/side.git'),
      ];
      const ann = await c.computer('ann', c.a.token);
      const from = c.note(ann, side, 'The parser is a mess');
      await c.quiet();
      await c.settle(ann);
      const text = 'The QUARTZ parser drops the last line';
      const next = ann.memory.items.supersede(from.id, text, 'extract');
      await c.settle(ann);
      const project = ann.memory.project(repo).id;
      ann.memory.items.update(next.id, { project }, 'move', 'user');
      await c.teamProject();
      await ann.route('/session/start', { cwd: repo, session: 's0' });
      await c.settle(ann);
      expect(ann.sync.teamOf(project)?.personal).toBe(0);
      // A pin is a change of it, and no word that the team may have it.
      ann.memory.items.pin(next.id, true, 'user');
      await c.settle(ann);
      expect([c.share(ann, from.id), c.share(ann, next.id)]).toEqual(['shared', 'local']);
      expect(c.teamHas('parser')).toEqual([]);
    });

    it('a tidy-up while she is signed out puts no waiting note into a new one', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const waits = w.note(ann, repo, 'The QUARTZ parser is a mess', old());
      w.join();
      await w.settle(ann);
      await w.signOut(ann, w.a.token);
      const fresh = w.note(ann, repo, 'The parser reads YAML');
      const text = 'The QUARTZ parser reads YAML, and is a mess';
      const llm = fakeLlm([
        () => JSON.stringify({ actions: [{ action: 'merge', ids: [fresh.id, waits.id], text }] }),
      ]);
      await consolidateWithModel(ann.memory.db, ann.memory.items, llm, { maxCalls: 1 });
      await w.signIn(ann);
      await w.settle(ann);
      expect(w.teamHas('YAML')).toHaveLength(1);
      expect(w.teamHas('QUARTZ')).toEqual([]);
    });

    it('is taken back for later words, too, when the note itself is gone by then', async () => {
      w.join();
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      await w.settle(ann);
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      const kept = w.note(ann, repo, 'The client is late with a payment');
      await ann.route('/memory/here', { id: kept.id });
      const next = await ann.route<{ id: number; batch: string }>('/memory/edit', {
        id: kept.id,
        text: 'The client is late',
      });
      // She shares the new words by themselves, and corrects them. Then she takes all of it back but the last.
      await ann.route('/memory/share', { id: next.id });
      const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'share')!;
      const last = await ann.route<{ id: number }>('/memory/edit', {
        id: next.id,
        text: 'The QUARTZ client is late',
      });
      expect(w.share(ann, last.id)).toBe('pending');
      await ann.route('/memory/undo', { batch: next.batch });
      await ann.route('/memory/undo', { batch });
      await w.settle(ann);
      expect(w.teamHas('client')).toEqual([]);
    });

    it('is taken back also when the first words are deleted for good after that', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const from = w.note(ann, repo, 'The client is late with a payment', old());
      w.join();
      await w.settle(ann);
      ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
      await ann.route('/memory/share', { id: from.id });
      const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'share')!;
      const text = 'The QUARTZ client is late';
      const next = await ann.route<{ id: number }>('/memory/edit', { id: from.id, text });
      const last = await ann.route<{ id: number }>('/memory/edit', {
        id: next.id,
        text: `${text}, again`,
      });
      expect(w.share(ann, last.id)).toBe('pending');
      await ann.route('/memory/undo', { batch });
      await ann.route('/memory/forget', { id: from.id, purge: true });
      await w.settle(ann);
      expect(w.teamHas('client').filter((line) => !line.startsWith('deleted'))).toEqual([]);
      expect(w.teamHas('QUARTZ')).toEqual([]);
      expect(w.share(ann, last.id)).toBe('local');
    });

    it('is taken back from the team, too, with the words that went by it', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const from = w.note(ann, repo, 'The client is late with a payment', old());
      const other = w.note(ann, repo, 'The parser reads YAML', old());
      w.join();
      await w.settle(ann);
      const edit = (id: number, text: string) =>
        ann.route<{ id: number }>('/memory/edit', { id, text });
      const there = (word: string) =>
        w.teamHas(word).filter((line) => !line.startsWith('deleted') && line.includes('"active"'));
      for (const { id } of [from, other]) await ann.route('/memory/share', { id });
      const [second, first] = ann.memory.items.journal(5).filter((e) => e.op === 'share');
      const next = await edit(from.id, 'The QUARTZ client is late');
      // These she shares by themselves as well.
      const own = await edit(other.id, 'The parser reads TOML');
      await ann.route('/memory/share', { id: own.id });
      await w.settle(ann);
      expect([there('client'), there('parser')].map((all) => all.length)).toEqual([1, 1]);
      for (const { batch } of [first!, second!]) await ann.route('/memory/undo', { batch });
      await w.settle(ann);
      expect(there('client')).toEqual([]);
      expect(there('TOML')).toHaveLength(1);
      expect([next, own].map(({ id }) => w.share(ann, id))).toEqual(['local', 'shared']);
      // What she writes for it next waits as well.
      const last = await edit(next.id, 'The QUARTZ client never pays');
      await w.settle(ann);
      expect([w.share(ann, last.id), there('client')]).toEqual(['local', []]);
    });

    it('does not depend on the clock being right as the team came', async () => {
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      const now = Date.now;
      Date.now = () => now() + 2 * 3_600_000;
      try {
        w.join();
        await w.settle(ann);
      } finally {
        Date.now = now;
      }
      w.note(ann, repo, 'The parser reads YAML');
      await w.settle(ann);
      expect(w.teamHas('YAML')).toHaveLength(1);
    });

    it('a new note that she kept and opened again while signed out is a new note', async () => {
      w.join();
      const repo = await w.repo('ann/api');
      const ann = await w.computer('ann', w.a.token);
      await w.settle(ann);
      await w.signOut(ann, w.a.token);
      const note = w.note(ann, repo, 'The parser reads YAML');
      await ann.route('/memory/here', { id: note.id });
      const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'here')!;
      await ann.route('/memory/undo', { batch });
      await w.signIn(ann);
      await w.settle(ann);
      expect(w.teamHas('YAML')).toHaveLength(1);
    });
  });
});
