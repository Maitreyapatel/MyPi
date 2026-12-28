// A team gets a note of hers only when she shared it, or when she wrote it in a project that the team had already (0.35.7).
// Here on MyPi Cloud, where a project begins in her private workspace: what was meant for that one stays with her.
import { describe, expect, it } from 'vitest';
import { consolidateWithModel, forgetIdentities, memoryMap } from '@mypi/memory';
import { cloudWorld, REMOTE } from '../helpers/still-world.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { git } from '../helpers/tmp.js';

const T = 60_000;

// Only the test makes something sync here, and a server of its own could not be held still like that.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('what a team gets', () => {
  it(
    '`mypi cloud on` puts nothing into a team that got the project a moment ago',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        // She chooses projects one by one: `mypi settings cloud-sync off`.
        const ann = await w.computer('ann', w.a.token, (memory) => {
          memory.updateSettings({ cloudSyncAll: false } as never);
        });
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('local');
        // Ben makes the repository a project of the team. Her computer has not looked since.
        await w.teamProject();
        // It does not say that her private workspace has it, either.
        expect(await ann.route('/cloud/on', { cwd: repo })).toMatchObject({ added: [] });
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'nor does a project that joins by itself',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token, (memory) => {
          memory.updateSettings({ cloudSyncAll: false } as never);
        });
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('local');
        await w.teamProject();
        // She turns the automatic part on again, and starts to work there.
        await ann.route('/memory/settings', { patch: { cloudSyncAll: true } });
        await ann.route('/session/start', { cwd: repo, session: 's1' });
        await w.quiet();
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'nor a folder that got its git remote after the team got the repository',
    async () => {
      const w = await cloudWorld();
      try {
        const { git } = await import('../helpers/tmp.js');
        const { forgetIdentities } = await import('@mypi/memory');
        const { execFileSync } = await import('node:child_process');
        const at = w.folder('ann/api');
        // A repository without a commit: it can't sync ("its git history is empty"), so its notes are nowhere else.
        execFileSync('git', ['init', '-q'], { cwd: at });
        forgetIdentities();
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, at, 'The QUARTZ parser is a mess');
        await w.quiet();
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('local');
        await w.teamProject();
        git(at, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
        forgetIdentities();
        await ann.route('/session/start', { cwd: at, session: 's1' });
        await w.quiet();
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note she forgot in her private workspace, and brings back after the project went to the team, stays with her',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        w.note(ann, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(ann);
        expect(w.serverHas('QUARTZ')).toHaveLength(1);
        // The team need not see that one. She forgets it, and shares the project.
        const { batch } = await ann.route<{ batch: string }>('/memory/forget', { id: n.id });
        await w.settle(ann);
        const { groups } = await ann.route<{ groups: { shared: { text: string }[] } }>(
          '/team/share/preview',
          { cwd: repo, team: w.team.slug },
        );
        expect(JSON.stringify(groups)).not.toContain('QUARTZ');
        await ann.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(ann);
        expect(w.teamHas('8080')).toHaveLength(1);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        // She wants it back, for herself.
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
    'so does one she forgot before Ben made the project, though she never shared anything',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        const other = w.note(ann, repo, 'The OPAL export is slow');
        await w.quiet();
        await w.settle(ann);
        const { batch } = await ann.route<{ batch: string }>('/memory/forget', { id: n.id });
        await w.settle(ann);
        // Ben makes the repository a project of the team. The private copy goes, and her notes of it are kept.
        await w.teamProject();
        await w.settle(ann);
        expect(ann.memory.items.get(other.id)).toMatchObject({ privateTo: 'me' });
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it.each([['/memory/private'], ['/memory/here']])(
    'a note she kept (%s) in her private workspace, and opens again after the project went to the team, stays with her',
    async (how) => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        w.note(ann, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(ann);
        await ann.route(how, { id: n.id });
        const batch = ann.memory.items.journal(5).find((e) => e.item === n.id)!.batch;
        await w.settle(ann);
        const { groups } = await ann.route<{
          groups: Record<string, { text: string; why?: string }[]>;
        }>('/team/share/preview', { cwd: repo, team: w.team.slug });
        expect(JSON.stringify(groups.private)).toContain('QUARTZ');
        await ann.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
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
    'so does one whose keep she takes back after Ben made the project',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        await w.quiet();
        await w.settle(ann);
        await ann.route('/memory/here', { id: n.id });
        const batch = ann.memory.items.journal(5).find((e) => e.item === n.id)!.batch;
        await w.settle(ann);
        await w.teamProject();
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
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
    'a note that waits on her laptop for her private workspace stays there when her desktop shares the project',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        w.note(desk, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        // On the laptop, while the project is hers alone. It waits its ten minutes, or for the network.
        const n = w.note(lap, repo, 'The QUARTZ parser is a mess');
        const { groups } = await desk.route<{ groups: Record<string, { text: string }[]> }>(
          '/team/share/preview',
          { cwd: repo, team: w.team.slug },
        );
        expect(JSON.stringify(groups)).not.toContain('QUARTZ');
        await desk.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(lap, desk);
        expect(w.share(lap, n.id)).toBeDefined();
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note that came since she read the list stops the sharing: she reads the new list first',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        w.note(desk, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        w.note(lap, repo, 'The QUARTZ parser is a mess');
        const { groups } = await desk.route<{ groups: Record<string, { text: string }[]> }>(
          '/team/share/preview',
          { cwd: repo, team: w.team.slug },
        );
        expect(JSON.stringify(groups)).not.toContain('QUARTZ');
        // While she reads the list, the laptop sends it to her private workspace.
        await w.settle(lap);
        expect(w.serverHas('QUARTZ')).toHaveLength(1);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        const yes = () => desk.route('/team/share', { cwd: repo, team: w.team.slug });
        await expect(yes()).rejects.toMatchObject({ code: 'LIST_CHANGED' });
        await w.settle(lap, desk);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.teamHas('8080')).toEqual([]);
        // The new list has it. Now she knows, and it goes.
        const next = await desk.route<{ groups: { shared: { text: string }[] } }>(
          '/team/share/preview',
          { cwd: repo, team: w.team.slug },
        );
        expect(next.groups.shared).toHaveLength(2);
        await yes();
        await w.settle(desk);
        expect(w.teamHas('QUARTZ')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'the old words of a note she corrected, and what she marked wrong, stay with her when she shares the project',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess, and Ben wrote it');
        const gone = w.note(ann, repo, 'The OPAL deploy script never worked');
        await w.quiet();
        await w.settle(ann);
        await ann.route('/memory/edit', { id: n.id, text: 'The parser needs work' });
        await ann.route('/memory/wrong', { id: gone.id });
        await w.settle(ann);
        const { groups } = await ann.route<{ groups: Record<string, { text: string }[]> }>(
          '/team/share/preview',
          { cwd: repo, team: w.team.slug },
        );
        expect(JSON.stringify(groups)).not.toMatch(/QUARTZ|OPAL/);
        await ann.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(ann);
        expect([...w.teamHas('QUARTZ'), ...w.teamHas('OPAL')]).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'so do old words that were nowhere yet, as she corrected the note in its ten minutes',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const ben = await w.computer('ben', w.b.token);
        w.note(ann, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(ann);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess, and Ben wrote it');
        await ann.route('/memory/edit', { id: n.id, text: 'The parser needs work' });
        expect(w.serverHas('QUARTZ')).toEqual([]);
        const { groups } = await ann.route<{ groups: Record<string, unknown[]> }>(
          '/team/share/preview',
          {
            cwd: repo,
            team: w.team.slug,
          },
        );
        expect(JSON.stringify(groups)).not.toContain('QUARTZ');
        await ann.route('/team/share', { cwd: repo, team: w.team.slug });
        // Ten minutes later, by themselves.
        await w.settle(ann);
        await w.settle(ben);
        const his = await ben.route<{ text: string; status: string }[]>('/memory/list', {
          all: true,
          everywhere: true,
        });
        expect(JSON.stringify(his)).not.toContain('QUARTZ');
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'Ben cannot list words that she corrected, or marked wrong, before she shared',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const ben = await w.computer('ben', w.b.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess, and Ben wrote it');
        const gone = w.note(ann, repo, 'The OPAL deploy script never worked');
        await w.quiet();
        await w.settle(ann);
        await ann.route('/memory/edit', { id: n.id, text: 'The parser needs work' });
        await ann.route('/memory/wrong', { id: gone.id });
        await w.settle(ann);
        const { groups } = await ann.route<{ groups: Record<string, unknown[]> }>(
          '/team/share/preview',
          {
            cwd: repo,
            team: w.team.slug,
          },
        );
        expect(JSON.stringify(groups)).not.toMatch(/QUARTZ|OPAL/);
        await ann.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(ann, ben);
        const his = await ben.route<{ text: string; status: string }[]>('/memory/list', {
          all: true,
          everywhere: true,
        });
        expect(JSON.stringify(his)).not.toMatch(/QUARTZ|OPAL/);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'nor the other words of a note that two computers changed at once',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        const n = w.note(desk, repo, 'The parser reads YAML');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        const there = lap.memory.items.list({ limit: 9 }).find((one) => one.uid === n.uid)!;
        desk.memory.items.update(n.id, { text: 'The parser reads TOML' }, 'update', 'extract');
        lap.memory.items.update(
          there.id,
          { text: 'The QUARTZ parser is a mess' },
          'update',
          'extract',
        );
        w.due(desk);
        await desk.sync.push();
        w.due(lap);
        await lap.sync.push();
        await w.settle(desk, lap);
        const { groups } = await desk.route<{ groups: Record<string, { text: string }[]> }>(
          '/team/share/preview',
          {
            cwd: repo,
            team: w.team.slug,
          },
        );
        const hidden = ['QUARTZ', 'TOML', 'YAML'].filter(
          (word) => !JSON.stringify(groups).includes(word),
        );
        await desk.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(desk, lap);
        expect(hidden.flatMap((word) => w.teamHas(word))).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note held back for its secret stays with her when she corrects it after the project went to the team',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        w.note(desk, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        // It stands nowhere but on the laptop.
        const n = w.note(lap, repo, 'The QUARTZ box: password is hunter2hunter2');
        await w.settle(lap);
        expect(w.share(lap, n.id)).toBe('blocked');
        const { groups } = await desk.route<{ groups: Record<string, { text: string }[]> }>(
          '/team/share/preview',
          { cwd: repo, team: w.team.slug },
        );
        expect(JSON.stringify(groups)).not.toContain('QUARTZ');
        await desk.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(lap, desk);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        // She takes the password out of it, on the laptop.
        await lap.route('/memory/edit', { id: n.id, text: 'The QUARTZ box is in the cellar' });
        await w.settle(lap);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'her private project goes into one of the team only with the list of what that gives away',
    async () => {
      const w = await cloudWorld();
      try {
        const web = await w.repo('ann/web', 'git@github.com:ann/web.git');
        const repo = await w.repo('ann/api');
        await w.teamProject();
        const ann = await w.computer('ann', w.a.token);
        w.note(ann, web, 'The QUARTZ parser is a mess');
        await w.quiet();
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        const both = { from: ann.memory.project(web).id, into: ann.memory.project(repo).id };
        const merge = (print?: string) =>
          Promise.resolve(ann.route('/team/merge', { ...both, ...(print ? { print } : {}) }));
        await expect(merge()).rejects.toThrow('share your notes with the team');
        const gives = await ann.route<{ team: string; groups: unknown; print: string }>(
          '/team/merge/preview',
          both,
        );
        expect(gives.team).toBe('Acme');
        expect(JSON.stringify(gives.groups)).toContain('QUARTZ');
        // One more since: she reads that first.
        w.note(ann, web, 'The OPAL deploy script never worked');
        await expect(merge(gives.print)).rejects.toMatchObject({ code: 'LIST_CHANGED' });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        const next = await ann.route<{ print: string }>('/team/merge/preview', both);
        await merge(next.print);
        await w.settle(ann);
        expect([w.teamHas('QUARTZ').length, w.teamHas('OPAL').length]).toEqual([1, 1]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'the page’s offer to merge the two for their name is no list',
    async () => {
      const w = await cloudWorld({ api: true });
      try {
        // Her fork, and a clone of the team's.
        const fork = await w.repo('ann/fork/api', 'git@github.com:ann/api.git');
        const repo = await w.repo('ann/team/api');
        const ann = await w.computer('ann', w.a.token);
        w.note(ann, fork, 'The QUARTZ parser is a mess');
        w.note(ann, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(ann);
        const map = memoryMap(ann.memory.db);
        const [s] = map.suggestions;
        expect(s).toMatchObject({
          from: ann.memory.project(fork).id,
          into: ann.memory.project(repo).id,
          synced: true,
        });
        // "Both sync, so they merge on your server too. That can’t be undone." and she says yes.
        await expect(
          Promise.resolve(ann.route('/team/merge', { from: s!.from, into: s!.into })),
        ).rejects.toThrow('share your notes with the team');
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note held back for its secret stays with her when a model tidies it up',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        w.note(desk, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        const n = w.note(lap, repo, 'The QUARTZ box: password is hunter2hunter2');
        await w.settle(lap);
        expect(w.share(lap, n.id)).toBe('blocked');
        await desk.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(lap, desk);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        // `mypi memory tidy`: the model makes it shorter.
        const llm = fakeLlm([
          () =>
            JSON.stringify({
              actions: [{ action: 'rewrite', id: n.id, text: 'The QUARTZ box is locked' }],
            }),
        ]);
        await consolidateWithModel(lap.memory.db, lap.memory.items, llm);
        await w.settle(lap);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'nothing of a project goes to the team that got it while it was switched off on her desktop',
    async () => {
      // Default settings on both. The laptop has not looked since the team got the project.
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        w.note(desk, repo, 'The QUARTZ parser is a mess');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        await desk.route('/cloud/off', { cwd: repo });
        await w.settle(lap);
        expect(w.serverHas('QUARTZ')).toEqual([]);
        await w.teamProject();
        const lapRepo = await w.repo('lap/api');
        await lap.route('/session/start', { cwd: lapRepo, session: 's1' });
        await w.quiet();
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'the first note in a project that is the team’s since a moment does not go at once',
    async () => {
      // Default settings, one computer. A new note of a project of the team may go, but not at once.
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        await w.settle(ann);
        await w.teamProject();
        w.note(ann, repo, 'The QUARTZ parser is a mess');
        await w.quiet();
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'what she shared in the project of the team stays there when another folder of hers becomes that repository',
    async () => {
      const w = await cloudWorld({ api: true });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        // Another folder of hers, with a note: it joins her private workspace.
        const at = w.folder('ann/other');
        w.note(ann, at, 'The QUARTZ folder is a mess');
        await w.quiet();
        await w.settle(ann);
        expect(w.serverHas('QUARTZ')).toHaveLength(1);
        // It becomes a second clone of the team's repository.
        git(at, 'init', '-q');
        git(at, 'remote', 'add', 'origin', REMOTE);
        forgetIdentities();
        await ann.route('/session/start', { cwd: at, session: 's1' });
        await w.quiet();
        await w.settle(ann);
        await ann.route('/session/start', { cwd: at, session: 's2' });
        await w.quiet();
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.teamHas('YAML')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note that was nowhere yet stays with her when the project goes to the team, and so do its new words',
    async () => {
      const w = await cloudWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        w.note(desk, repo, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(desk);
        const lap = await w.computer('lap', w.a.token);
        await w.settle(lap);
        lap.memory.updateSettings({ teamPublishDelay: 10, cloudSyncAll: false } as never);
        const lapRepo = await w.repo('lap/api');
        const at = w.folder('lap/second');
        const n = w.note(lap, at, 'The QUARTZ parser is a mess');
        git(at, 'init', '-q');
        git(at, 'remote', 'add', 'origin', REMOTE);
        forgetIdentities();
        await lap.route('/session/start', { cwd: at, session: 's0' });
        expect(w.share(lap, n.id)).toBe('local');
        const next = await lap.route<{ id: number }>('/memory/edit', {
          id: n.id,
          text: 'The QUARTZ parser is fine',
        });
        await desk.route('/team/share', { cwd: repo, team: w.team.slug });
        await w.settle(lap, desk);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.share(lap, next.id)).toBe('local');
        expect(w.texts(lap, lapRepo)).toContain('The QUARTZ parser is fine');
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'she is out of the team, works on in the project, and is in the team again: her notes there stay there',
    async () => {
      const w = await cloudWorld({ api: true });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        // Ben takes her out of the project by mistake.
        w.fake.projects.get(w.project)!.members.delete(w.a.id);
        await w.settle(ann);
        await ann.route('/session/start', { cwd: repo, session: 's1' });
        await w.quiet();
        await w.settle(ann);
        w.fake.addMember(w.project, w.a.id);
        await w.settle(ann);
        expect(w.teamHas('YAML').filter((line) => !line.startsWith('deleted'))).toHaveLength(1);
        expect(ann.memory.items.get(n.id)?.share).toBe('shared');
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'what her laptop had put out of use before it shared stays out, though her desktop had just changed it',
    async () => {
      const w = await cloudWorld();
      try {
        const there = await w.repo('lap/api');
        await w.repo('desk/api');
        const lap = await w.computer('lap', w.a.token);
        const desk = await w.computer('desk', w.a.token);
        const wrong = w.note(lap, there, 'The QUARTZ parser is a mess');
        const old = w.note(lap, there, 'The OPAL export is slow');
        w.note(lap, there, 'The API listens on port 8080');
        await w.quiet();
        await w.settle(lap, desk);
        // On the desktop, which does not sync for a while: a correction, and words that MyPi learned.
        const on = (text: string) =>
          desk.memory.items.list({ limit: 9 }).find((n) => n.text.includes(text))!;
        const next = await desk.route<{ id: number }>('/memory/edit', {
          id: on('QUARTZ').id,
          text: 'The QUARTZ parser drops the last line',
        });
        const learned = 'The OPAL export is slow at night';
        desk.memory.items.update(on('OPAL').id, { text: learned }, 'update', 'session:s9');
        // Meanwhile both are wrong on the laptop, and she shares what the list says.
        for (const { id } of [wrong, old]) await lap.route('/memory/wrong', { id });
        const { groups } = await lap.route<{ groups: { shared: { text: string }[] } }>(
          '/team/share/preview',
          { cwd: there, team: w.team.slug },
        );
        expect(groups.shared.map((n) => n.text)).toEqual(['The API listens on port 8080']);
        await lap.route('/team/share', { cwd: there, team: w.team.slug });
        await w.settle(desk, lap, desk);
        expect([...w.teamHas('QUARTZ'), ...w.teamHas('OPAL')]).toEqual([]);
        // Nothing is lost there, and it says that no team has them. A change does not send them either.
        expect(on('OPAL')).toBeUndefined();
        const [opal] = desk.memory.items.list({ status: ['retired'], limit: 9 });
        expect([opal!.text, w.share(desk, opal!.id)]).toEqual([learned, 'local']);
        expect(w.share(desk, next.id)).toBe('local');
        desk.memory.items.pin(next.id, true, 'user');
        await w.settle(desk);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        // Until she says so.
        await desk.route('/memory/share', { id: next.id });
        await w.settle(desk);
        expect(w.teamHas('last line')).toHaveLength(1);
        expect(w.teamHas('is a mess')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a yes to the list is no word against a note that she keeps, once this computer hears of that',
    async () => {
      const w = await cloudWorld({ api: true });
      try {
        const [there, here] = [await w.repo('lap/api'), await w.repo('desk/api')];
        const lap = await w.computer('lap', w.a.token);
        const desk = await w.computer('desk', w.a.token);
        for (const [who, at] of [
          [lap, there],
          [desk, here],
        ] as const)
          await who.route('/session/start', { cwd: at, session: 's1' });
        const n = w.note(lap, there, 'The QUARTZ parser is a mess');
        await w.settle(lap, desk);
        expect(w.teamHas('QUARTZ')).toHaveLength(1);
        // She keeps it on the desktop. The laptop has not heard, and corrects it.
        const same = desk.memory.items.list({ limit: 9 }).find((one) => one.uid === n.uid)!;
        await desk.route('/memory/private', { id: same.id });
        await w.settle(desk);
        const next = await lap.route<{ id: number }>('/memory/edit', {
          id: n.id,
          text: 'The QUARTZ parser was never right',
        });
        const { groups } = await lap.route<{ groups: { shared: { id: number }[] } }>(
          '/team/share/preview',
          { cwd: there },
        );
        expect(groups.shared.map((one) => one.id)).toContain(next.id);
        await lap.route('/team/share', { cwd: there });
        await w.settle(lap, desk);
        const said = w.teamHas('QUARTZ').filter((line) => !line.startsWith('deleted'));
        expect(said).toEqual([]);
        expect(lap.memory.items.get(next.id)).toMatchObject({ share: 'private', status: 'active' });
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note that she forgot in a folder, and brings back when the folder is the repository of the team, stays with her',
    async () => {
      const w = await cloudWorld({ api: true });
      try {
        const [repo, side] = [await w.repo('ann/api'), w.folder('ann/trial')];
        const ann = await w.computer('ann', w.a.token);
        await ann.route('/session/start', { cwd: repo, session: 's1' });
        const n = w.note(ann, side, 'The QUARTZ parser is a mess');
        w.note(ann, side, 'The trial needs Postgres 16');
        await w.quiet();
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('shared');
        await ann.route('/memory/forget', { id: n.id });
        const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'forget')!;
        await w.settle(ann);
        git(side, 'init', '-q');
        git(side, 'remote', 'add', 'origin', REMOTE);
        forgetIdentities();
        for (const session of ['s2', 's3']) {
          await ann.route('/session/start', { cwd: side, session });
          await w.quiet();
          await w.settle(ann);
        }
        expect(w.texts(ann, repo)).toEqual(['The trial needs Postgres 16']);
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        expect(w.texts(ann, repo)).toContain('The QUARTZ parser is a mess');
        expect(w.share(ann, n.id)).toBe('local');
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(w.teamHas('Postgres')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );
});
