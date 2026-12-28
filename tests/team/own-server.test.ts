import { describe, expect, it } from 'vitest';
import { UserError, type TeamWorkspace } from '@mypi/shared';
import type { Cli } from '@mypi/team';
import { LIST_CHANGED, shareCli } from '../../packages/team/src/share-cli.js';
import type { TeamSync } from '../../packages/team/src/sync.js';
import { shareTarget } from '../../packages/team/src/workspaces.js';

// A team's own server (MyPi Team) has one team and no private workspaces. From 0.35.5 everyone in it sees each
// shared project, unless the server was started for projects by invite.
const org = (open: boolean) =>
  ({
    id: 't_org',
    slug: 'org',
    name: 'Acme',
    personal: false,
    role: 'member',
    open,
  }) as TeamWorkspace;
const sync = (workspaces: TeamWorkspace[]) =>
  ({ workspaces, refresh: async () => {} }) as unknown as TeamSync;
/** `mypi team share` in a folder, with what the service would say. */
function share(preview: Record<string, unknown>, values: string[] = []) {
  const said: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const cli = {
    command: 'mypi',
    flags: { json: false, values: new Map(values.map((v) => [v, true as const])), positionals: [] },
    flag: () => undefined,
    out: (text = '') => void said.push(text),
    confirm: async () => true,
    call: async (path: string, body: Record<string, unknown>) => {
      if (path !== '/team/share/preview') sent.push(body);
      return path === '/team/share/preview' ? preview : { project: { name: 'web' } };
    },
  } as unknown as Cli;
  return { run: () => shareCli(cli), said, sent };
}
const preview = {
  project: { name: 'web', remote: null },
  team: null,
  groups: { shared: [], private: [], blocked: [] },
};

describe('sharing on a server of one’s own', () => {
  it('names the team that gets it, where everyone there sees it', async () => {
    const team = { id: 't_org', slug: 'org', name: 'Acme' };
    expect(await shareTarget(sync([org(true)]), null, undefined)).toEqual({
      into: team,
      teams: [team],
      own: true,
    });
    // Projects by invite, or a server from before: who sees it is not the team, so nobody is named.
    expect(await shareTarget(sync([org(false)]), null, undefined)).toEqual({});
    expect(await shareTarget(sync([]), null, undefined)).toEqual({});
  });

  it('says who has it now and how others join; a script need not name the only team', async () => {
    const { run, said, sent } = share(
      { ...preview, into: { slug: 'org', name: 'Acme' }, own: true },
      ['yes'],
    );
    await run();
    expect(sent).toEqual([{ cwd: process.cwd(), team: 'org' }]);
    expect(said[0]).toBe('Sharing web with Acme.');
    expect(said.at(-2)).toMatch(/^web is with Acme now\./);
    expect(said.at(-1)).toBe('Invite people to Acme with `mypi team invite --team org`.');
  });

  it('shows the new list when other notes would go by now than were read, and sends what was read last', async () => {
    const lists = [
      [{ id: 1, text: 'Staging runs on port 4310' }],
      [
        { id: 1, text: 'Staging runs on port 4310' },
        { id: 2, text: 'The parser is a mess' },
      ],
    ].map((shared, i) => ({
      ...preview,
      into: { slug: 'org', name: 'Acme' },
      groups: { ...preview.groups, shared },
      print: `list ${i}`,
    }));
    const said: string[] = [];
    const sent: unknown[] = [];
    let asked = 0;
    const cli = {
      command: 'mypi',
      flags: { json: false, values: new Map(), positionals: [] },
      flag: () => undefined,
      out: (text = '') => void said.push(text),
      confirm: async () => !!++asked,
      call: async (path: string, { print }: { print?: string }) => {
        if (path === '/team/share/preview') return lists[Math.min(asked, 1)];
        sent.push(print);
        if (print === 'list 0') throw new UserError('Nothing went.', 'Read it.', LIST_CHANGED);
        return { project: { name: 'web' }, groups: lists[1]!.groups };
      },
    } as unknown as Cli;
    await shareCli(cli);
    expect(asked).toBe(2);
    expect(sent).toEqual(['list 0', 'list 1']);
    const text = said.join('\n');
    expect(text).toContain(
      'There are other notes to share by now, so nothing went. This is the new list.',
    );
    expect(text.lastIndexOf('#2 The parser is a mess')).toBeGreaterThan(
      text.indexOf('This is the new list.'),
    );
  });

  it('leaves out an address that a repository does not have', async () => {
    const { run, said } = share(preview);
    await run();
    expect(said[0]).toBe('Making a team project of web.');
    expect(said.join('\n')).not.toContain('null');
  });
});
