import { join } from 'node:path';
import type { MemoryItem } from '@mypi/shared';
import { teamCli, type Cli } from '@mypi/team';
import { describe, expect, it } from 'vitest';
import { sharedLine } from '../../apps/mypi/src/commands/memory.js';
import { ownWorld } from '../helpers/still-world.js';

// She shares a note by itself. From that moment it says so, and it is on its way: whatever is written down of it from
// before, since the last word is hers (0.35.7).
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('a note that she shares by itself', () => {
  const MONTH = 30 * 86_400_000;
  async function old() {
    const w = await ownWorld({ joined: false });
    const repo = await w.repo('ann/api');
    const ann = await w.computer('ann', w.a.token);
    const n = w.note(ann, repo, 'The parser reads YAML', { created: Date.now() - MONTH });
    w.join();
    await w.settle(ann);
    expect(w.share(ann, n.id)).toBe('local');
    /** Right after her word, with no sync in between; then what one push sends. */
    const shares = async (id: number) => {
      await ann.route('/memory/share', { id });
      const { db } = ann.memory;
      const { wait } = db
        .prepare('SELECT max(due) - ? AS wait FROM team_outbox')
        .get(Date.now()) as { wait: number };
      const at = {
        share: w.share(ann, id),
        waiting: ann.sync.pending().count,
        // Two seconds, so that a burst of acts goes as one change. Not the ten minutes of a new note.
        soon: Number(wait) <= 2000,
      };
      w.due(ann);
      await ann.sync.push();
      return { ...at, team: w.teamHas('parser').length };
    };
    return { ...w, ann, n, shares };
  }
  const GOES = { share: 'shared', waiting: 1, soon: true, team: 1 };

  it('goes at once, as one from before the team had the project', async () => {
    const w = await old();
    try {
      expect(await w.shares(w.n.id)).toEqual(GOES);
    } finally {
      await w.close();
    }
  });
  it('and until then `mypi team status` says how many wait, and where', async () => {
    const w = await old();
    try {
      const said: string[] = [];
      const cli = {
        command: 'mypi',
        state: join(w.ann.root, 'state'),
        config: join(w.ann.root, 'config'),
        flags: { json: false, values: new Map(), positionals: [] },
        call: (path: string, body = {}) => w.ann.route(path, body as Record<string, unknown>),
        emit: (_flags: unknown, _value: unknown, lines: () => string[]) =>
          void said.push(...lines()),
      } as unknown as Cli;
      await teamCli('status', cli);
      expect(said.at(-1)).toBe(
        'Not shared yet: 1 in api. Your team gets it when you run `mypi team share` in the project.',
      );
      await w.shares(w.n.id);
      await teamCli('status', cli);
      expect(said.at(-1)).not.toContain('Not shared yet');
    } finally {
      await w.close();
    }
  });
  it('and as new words of such a note', async () => {
    const w = await old();
    try {
      const next = await w.ann.route<{ id: number }>('/memory/edit', {
        id: w.n.id,
        text: 'The parser reads TOML',
      });
      expect(w.share(w.ann, next.id)).toBe('local');
      expect(await w.shares(next.id)).toEqual(GOES);
    } finally {
      await w.close();
    }
  });
  it('one that is out of use goes to no team, and the command says so', async () => {
    const w = await old();
    try {
      const next = await w.ann.route<{ id: number }>('/memory/edit', {
        id: w.n.id,
        text: 'The parser reads TOML',
      });
      const says = async (id: number) => {
        const said: string[] = [];
        const item = await w.ann.route<MemoryItem & { team?: boolean }>('/memory/share', { id });
        said.push(sharedLine(item, 'mypi'));
        return said.join();
      };
      expect(await says(w.n.id)).toBe(`is out of use, so no team gets it. #${next.id} replaced it`);
      await w.settle(w.ann);
      expect(w.teamHas('YAML')).toEqual([]);
      expect(await says(next.id)).toBe('will be shared with your team');
      await w.ann.route('/memory/wrong', { id: next.id });
      expect(await says(next.id)).toBe('is out of use, so no team gets it');
    } finally {
      await w.close();
    }
  });
  it('and when she had shared it before, and taken that back', async () => {
    const w = await old();
    try {
      await w.ann.route('/memory/share', { id: w.n.id });
      const { batch } = w.ann.memory.items.journal(5).find((e) => e.op === 'share')!;
      await w.ann.route('/memory/undo', { batch });
      expect(w.share(w.ann, w.n.id)).toBe('local');
      expect(await w.shares(w.n.id)).toEqual(GOES);
    } finally {
      await w.close();
    }
  });
});
