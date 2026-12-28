// And the other half (0.35.7): what a team was to get, it gets, whatever happens on the way: corrections of what it has, new
// notes, two computers, a sign-out, an undo, a project that is made anew.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { deleteToken, readLink, saveToken, writeLink } from '@mypi/team';
import { consolidateDeterministic, forgetIdentities } from '@mypi/memory';
import { cloudWorld, ownWorld, REMOTE, DAY, stillWorld } from '../helpers/still-world.js';
import { HashEmbedder } from '../helpers/hash-embedder.js';
import { git } from '../helpers/tmp.js';

const T = 60_000;
const live = (w: Awaited<ReturnType<typeof ownWorld>>, word: string) =>
  w
    .teamHas(word)
    .filter((line) => !line.startsWith('deleted') && !/"status":"(superseded|retired)"/.test(line));

// Only the test makes something sync here, and a server of its own could not be held still like that.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('what a team gets', () => {
  it(
    'two computers have a note that no team has: one shares it, the other had corrected it before, and the team gets the new words',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        const lap = await w.computer('lap', w.a.token);
        const n = w.note(desk, repo, 'The parser reads YAML');
        await w.settle(desk, lap);
        const there = lap.memory.items.list({ limit: 9 }).find((one) => one.uid === n.uid)!;
        expect(there).toBeDefined();
        // Ben makes the team's project anew: both computers have the note still, and the team does not.
        await w.call(w.b.token, 'DELETE', `projects/${w.project}`, {});
        const { id } = await w.call<{ id: string }>(w.b.token, 'POST', 'projects', {
          name: 'api',
          remote: 'github.com/acme/api',
        });
        w.fake.addMember(id, w.a.id);
        await w.settle(desk, lap);
        expect(w.share(desk, n.id)).toBe('local');
        expect(w.share(lap, there.id)).toBe('local');
        // She corrects it on the laptop, and shares it on the desktop, by an act of hers.
        await lap.route('/memory/edit', { id: there.id, text: 'The parser reads TOML' });
        await desk.route('/memory/share', { id: n.id });
        await w.settle(desk);
        await w.settle(lap, desk);
        // The team has the one or the other, and the desktop too.
        const live = w.server
          .records()
          .filter(
            (r) =>
              r.project === id && r.kind === 'note' && !r.deleted && r.data.status === 'active',
          );
        expect(live.map((r) => r.data.text)).toHaveLength(1);
        expect(w.texts(desk, repo)).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note the team has is corrected while she is signed out, and once more after: the team gets the last words',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        await w.signOut(ann, w.a.token);
        const next = await ann.route<{ id: number }>('/memory/edit', {
          id: n.id,
          text: 'The parser reads TOML',
        });
        await w.signIn(ann);
        await w.settle(ann);
        await ann.route('/memory/edit', {
          id: next.id,
          text: 'The parser reads TOML 1.0, not YAML',
        });
        await w.settle(ann);
        expect(w.teamHas('TOML 1.0')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a new note that she wrote while signed out goes with its next change',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        await w.signOut(ann, w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await w.signIn(ann);
        await w.settle(ann);
        await ann.route('/memory/pin', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a new note, forgotten in its ten minutes and brought back after them, gets its ten minutes again',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        await w.settle(ann);
        const n = w.note(ann, repo, 'The parser reads YAML');
        const { batch } = await ann.route<{ batch: string }>('/memory/forget', { id: n.id });
        // Its ten minutes pass.
        w.due(ann);
        await ann.sync.push();
        expect(w.teamHas('YAML')).toEqual([]);
        await ann.route('/memory/undo', { batch });
        const row = ann.memory.db
          .prepare('SELECT due FROM team_outbox WHERE uid = ?')
          .get(n.uid!) as { due: number } | undefined;
        const minutes = row ? (row.due - Date.now()) / 60_000 : null;
        expect(minutes).toBeGreaterThan(9);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a correction in the moment between two calls of a sync, after she came back to the project, reaches the team',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        // She is out of the project, and in it again. Her note stands there all the time.
        w.fake.projects.get(w.project)!.members.delete(w.a.id);
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('local');
        w.join();
        // The list of projects comes, and then the network goes.
        w.fake.cut = (_method, path) => (path === 'pull' ? 'before' : null);
        await ann.sync.sync().catch(() => undefined);
        w.fake.cut = null;
        await ann.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await w.settle(ann);
        const live = w.server
          .records()
          .filter(
            (r) =>
              r.project === w.project &&
              r.kind === 'note' &&
              !r.deleted &&
              r.data.status === 'active',
          );
        expect(live.map((r) => r.data.text)).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'what a computer says waits to go: a corrected note that no team gets is not among it',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess', {
          created: Date.now() - 30 * 86_400_000,
        });
        w.join();
        await w.settle(ann);
        expect(w.share(ann, n.id)).toBe('local');
        await ann.route('/memory/edit', { id: n.id, text: 'The QUARTZ parser is fine' });
        const line = await ann.route<{ team?: string }>('/session/start', {
          cwd: repo,
          session: 's1',
        });
        expect(line.team).toBe('team api');
        expect(ann.sync.pending().count).toBe(0);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'she shares a note, takes that back, and deletes the note: the team does not have it any more',
    async () => {
      const w = await ownWorld();
      try {
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const at = w.folder('ann/api');
        const n = w.note(ann, at, 'The parser reads YAML');
        git(at, 'init', '-q');
        git(at, 'remote', 'add', 'origin', REMOTE);
        forgetIdentities();
        await ann.route('/session/start', { cwd: at, session: 's0' });
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        const { batch } = ann.memory.items
          .journal(5)
          .find((e) => e.item === n.id && e.op === 'share')!;
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        await ann.route('/memory/forget', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML').filter((line) => !line.startsWith('deleted'))).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'the same for a note from before the team had the repository',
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
        await ann.route('/memory/forget', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML').filter((line) => !line.startsWith('deleted'))).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'shared, taken back and changed: what the computer says of the note is what the team has',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        // From before: a note that was made while she was signed out is `local` in the project of the team.
        await w.signOut(ann, w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await w.signIn(ann);
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('YAML')).toHaveLength(1);
        const { batch } = ann.memory.items
          .journal(5)
          .find((e) => e.item === n.id && e.op === 'share')!;
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        // "Wrong", which is for everyone.
        await ann.route('/memory/wrong', { id: n.id });
        await w.settle(ann);
        const said = w.server.records().find((r) => r.uid === n.uid)!;
        expect(said.deleted || said.data.status === 'retired').toBe(true);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note for the handbook, written while her sign-in could not be read yet, goes with its next change',
    async () => {
      const w = await cloudWorld({ api: true });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        // As after a restart with a keyring that is still locked: the link is there, and no token.
        const [state, config] = [join(ann.root, 'state'), join(ann.root, 'config')];
        const link = (await readLink(state))!;
        await deleteToken(config, link.server);
        await ann.route('/team/reload');
        expect(ann.sync.state).toBe('signed-out');
        const added = await ann.route<{ item: { id: number } }>('/team/handbook/add', {
          text: 'We squash-merge every branch',
          cwd: repo,
        });
        const plain = w.note(ann, repo, 'The parser reads YAML');
        await saveToken(config, link.server, w.a.token);
        await writeLink(state, link);
        await ann.route('/team/reload');
        w.still(ann);
        await w.settle(ann);
        await ann.route('/memory/pin', { id: added.item.id });
        await ann.route('/memory/pin', { id: plain.id });
        await w.settle(ann);
        expect([w.teamHas('squash').length, w.teamHas('YAML').length]).toEqual([1, 1]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a new note waits its ten minutes while the team makes its project anew, and she corrects it: the team gets it',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        await w.settle(ann);
        const n = w.note(ann, repo, 'The parser reads YAML');
        expect(w.share(ann, n.id)).toBe('pending');
        await w.call(w.b.token, 'DELETE', `projects/${w.project}`, {});
        const { id } = await w.call<{ id: string }>(w.b.token, 'POST', 'projects', {
          name: 'api',
          remote: 'github.com/acme/api',
        });
        w.fake.addMember(id, w.a.id);
        await ann.sync.sync();
        await ann.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await w.settle(ann);
        expect(w.teamHas('TOML')).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'from MyPi Cloud to a server of the team: one computer shares, the other had corrected the note',
    async () => {
      // Both computers have her notes from her private workspace. Then the team gets a server of its own.
      const cloud = await cloudWorld();
      const own = await stillWorld();
      try {
        const repo = await cloud.repo('ann/api');
        const desk = await cloud.computer('desk', cloud.a.token);
        const lap = await cloud.computer('lap', cloud.a.token);
        const n = cloud.note(desk, repo, 'The parser reads YAML');
        await cloud.quiet();
        await cloud.settle(desk, lap);
        const there = lap.memory.items.list({ limit: 9 }).find((one) => one.uid === n.uid)!;
        expect(there).toBeDefined();
        const { id } = await own.call<{ id: string }>(own.b.token, 'POST', 'projects', {
          name: 'api',
          remote: 'github.com/acme/api',
        });
        own.fake.addMember(id, own.a.id);
        for (const who of [desk, lap]) {
          const [state, config] = [join(who.root, 'state'), join(who.root, 'config')];
          await saveToken(config, own.server.base, own.a.token);
          await writeLink(state, {
            server: own.server.base,
            team: 'Acme',
            user: { id: own.a.id, name: 'Ann', email: 'a@example.com' },
            joined: Date.now(),
          });
          await who.route('/team/reload');
          own.still(who);
        }
        await own.settle(desk, lap);
        expect(own.share(desk, n.id)).toBe('local');
        expect(own.share(lap, there.id)).toBe('local');
        await lap.route('/memory/edit', { id: there.id, text: 'The parser reads TOML' });
        await own.settle(lap);
        // On the desktop she reads the list, and shares.
        const { groups } = await desk.route<{ groups: { shared: unknown[] } }>(
          '/team/share/preview',
          { cwd: repo },
        );
        expect(groups.shared).toHaveLength(1);
        await desk.route('/team/share', { cwd: repo });
        await own.settle(desk);
        await own.settle(lap, desk);
        expect(own.texts(desk, repo)).toHaveLength(1);
        const live = own.server
          .records()
          .filter((r) => r.kind === 'note' && !r.deleted && r.data.status === 'active');
        expect(live).toHaveLength(1);
      } finally {
        await cloud.close();
        await own.close();
      }
    },
    T,
  );

  it(
    'a note in her private workspace, corrected before it went: her other computer gets it',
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
        desk.memory.updateSettings({ teamPublishDelay: 10 } as never);
        // A second clone on the desktop brings a note along, from before it was a repository.
        const at = w.folder('ann/second');
        desk.memory.updateSettings({ cloudSyncAll: false } as never);
        const n = w.note(desk, at, 'The parser reads YAML');
        git(at, 'init', '-q');
        git(at, 'remote', 'add', 'origin', REMOTE);
        forgetIdentities();
        await desk.route('/session/start', { cwd: at, session: 's0' });
        expect(w.share(desk, n.id)).toBe('local');
        await desk.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await w.settle(desk, lap);
        expect(w.texts(lap, repo)).toContain('The parser reads TOML');
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note she shared by itself before any team had the project is on the list, and goes with it',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await ann.route('/memory/share', { id: n.id });
        w.join();
        await w.settle(ann);
        await ann.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await w.settle(ann);
        // Who has the project was not known when she said it.
        expect(w.teamHas('parser')).toEqual([]);
        const { groups } = await ann.route<{ groups: { shared: { text: string }[] } }>(
          '/team/share/preview',
          { cwd: repo },
        );
        expect(groups.shared.map((one) => one.text)).toEqual(['The parser reads TOML']);
        await ann.route('/team/share', { cwd: repo });
        await w.settle(ann);
        expect(w.teamHas('TOML')).toHaveLength(1);
        expect(w.teamHas('YAML')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note that the team has, corrected on her laptop while she was out of the team: the new words wait for her',
    async () => {
      // Not shared on either; the laptop learns new words for it, the desktop shares it, then the laptop is offline and
      // comes back. What the laptop says of the note may not take it away from everyone.
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const desk = await w.computer('desk', w.a.token);
        const lap = await w.computer('lap', w.a.token);
        const n = w.note(desk, repo, 'The parser reads YAML');
        await w.settle(desk, lap);
        // Out of the project for a while: both have it as their own.
        w.fake.projects.get(w.project)!.members.delete(w.a.id);
        await w.settle(desk, lap);
        const there = lap.memory.items.list({ limit: 9 }).find((one) => one.uid === n.uid)!;
        expect([w.share(desk, n.id), w.share(lap, there.id)]).toEqual(['local', 'local']);
        // She corrects it there, when the project is hers alone. Then she is in the team again, whose record of the note
        // is still there. The team goes on with it, and she has the new words on the list.
        const next = await lap.route<{ id: number }>('/memory/edit', {
          id: there.id,
          text: 'The parser reads TOML',
        });
        w.join();
        await w.settle(desk, lap, desk);
        expect([w.share(lap, next.id), w.share(lap, there.id)]).toEqual(['local', 'shared']);
        expect(live(w, 'YAML')).toHaveLength(1);
        expect(w.teamHas('TOML')).toEqual([]);
        await lap.route('/memory/share', { id: next.id });
        await w.settle(lap, desk, lap, desk);
        expect(w.texts(desk, repo)).toEqual(['The parser reads TOML']);
        expect([live(w, 'TOML').length, live(w, 'YAML').length]).toEqual([1, 0]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'an old note, shared by itself, and corrected: the correction goes',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML', { created: Date.now() - 30 * DAY });
        const deep = w.note(ann, repo, 'The QUARTZ export is a mess', {
          created: Date.now() - 30 * DAY,
        });
        w.join();
        await w.settle(ann);
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(live(w, 'YAML')).toHaveLength(1);
        await ann.route('/memory/edit', { id: n.id, text: 'The parser reads TOML' });
        await ann.route('/memory/edit', { id: deep.id, text: 'The QUARTZ export is slow' });
        await w.settle(ann);
        expect(live(w, 'TOML')).toHaveLength(1);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'the daily tidy-up joins a new note with an old one that no team has: the old one stays out',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const embedder = new HashEmbedder();
        const old = w.note(ann, repo, 'Deploys of the QUARTZ service go out on Tuesday', {
          created: Date.now() - 30 * DAY,
        });
        await ann.route('/memory/pin', { id: old.id });
        w.join();
        await w.settle(ann);
        const fresh = w.note(ann, repo, 'Deploys of the QUARTZ service go out on Tuesdays');
        for (const n of [old, fresh])
          ann.memory.vectors.put('item', n.id, embedder.key, await embedder.embed(n.text));
        const done = consolidateDeterministic(
          ann.memory.db,
          ann.memory.items,
          ann.memory.vectors,
          embedder.key,
          Date.now(),
          'here',
        );
        expect(done.merged).toBe(1);
        await w.settle(ann);
        // The old words stay, whatever became of the new note.
        expect(w.teamHas('Tuesday"')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a server that comes back from an older copy: notes the team never had stay out, those it had go again',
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
        const copy = w.fake.copy();
        const open = w.note(ann, repo, 'The export runs at night');
        await w.settle(ann);
        await ann.route('/memory/edit', { id: n.id, text: 'The QUARTZ parser is fine' });
        expect(live(w, 'night')).toHaveLength(1);
        w.fake.restore(copy);
        expect(live(w, 'night')).toHaveLength(0);
        await w.settle(ann);
        expect(live(w, 'night')).toHaveLength(1);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(ann.memory.items.get(open.id)?.share).toBe('shared');
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'an edit while the push of a new note is on its way reaches the team',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const n = w.note(ann, repo, 'The parser reads YAML');
        let edited = false;
        w.fake.cut = (_method, path) => {
          if (path === 'push' && !edited) {
            edited = true;
            // The server has the call, and she changes the note.
            ann.memory.items.supersede(n.id, 'The parser reads TOML', 'user correction');
          }
          return null;
        };
        await ann.sync.push();
        w.fake.cut = null;
        expect(edited).toBe(true);
        await w.settle(ann);
        expect(live(w, 'TOML')).toHaveLength(1);
        expect(live(w, 'YAML')).toHaveLength(0);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'an edit of an unshared note stays out while a pull is on its way, and goes while the push of its share is',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess', {
          created: Date.now() - 30 * DAY,
        });
        const m = w.note(ann, repo, 'The parser reads YAML', { created: Date.now() - 30 * DAY });
        w.join();
        // The project is listed for the first time in this very sync, and she edits as the answer comes.
        let at = 0;
        w.fake.cut = (_method, path) => {
          if (/^(me|pull)/.test(path) && at++ < 6)
            ann.memory.items.update(
              n.id,
              { text: `The QUARTZ parser is a mess, look ${at}` },
              'edit',
              'user',
            );
          return null;
        };
        await ann.sync.sync();
        await ann.sync.pull();
        w.fake.cut = null;
        expect(at).toBeGreaterThan(2);
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        // She shares the other one, and corrects it while that is on its way.
        await ann.route('/memory/share', { id: m.id });
        w.due(ann);
        let once = false;
        w.fake.cut = (_method, path) => {
          if (path === 'push' && !once) {
            once = true;
            ann.memory.items.supersede(m.id, 'The parser reads TOML', 'user correction');
          }
          return null;
        };
        await ann.sync.push();
        w.fake.cut = null;
        expect(once).toBe(true);
        await w.settle(ann);
        expect(live(w, 'TOML')).toHaveLength(1);
        expect(w.teamHas('QUARTZ')).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a folder merged by hand into the project of the team, corrected there, and the merge undone: nothing goes',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        await w.settle(ann);
        const at = w.folder('ann/notes');
        const n = w.note(ann, at, 'The QUARTZ parser is a mess');
        const [from, into] = [ann.memory.project(at).id, ann.memory.project(repo).id];
        await ann.route('/memory/project/change', { action: 'merge', from, into });
        await w.settle(ann);
        await ann.route('/memory/edit', { id: n.id, text: 'The QUARTZ parser is fine' });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        const { batch } = ann.memory.items.journal(20).find((e) => e.op === 'merge')!;
        await ann.route('/memory/undo', { batch });
        await w.settle(ann);
        // Undo once more: the correction. And its change again.
        const edit = ann.memory.items
          .journal(20)
          .find((e) => e.op === 'supersede' && !e.undone)!.batch;
        await ann.route('/memory/undo', { batch: edit });
        await ann.route('/memory/pin', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('QUARTZ')).toEqual([]);
        expect(ann.memory.items.get(n.id)).toBeDefined();
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'new words of a note that the team has, whose old words she then forgets: the new ones go',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The parser reads YAML');
        await w.settle(ann);
        const next = await ann.route<{ id: number }>('/memory/edit', {
          id: n.id,
          text: 'The parser reads TOML',
        });
        await ann.route('/memory/forget', { id: n.id });
        await w.settle(ann);
        expect(w.teamHas('TOML')).toHaveLength(1);
        expect(w.teamHas('YAML').filter((line) => !line.startsWith('deleted'))).toEqual([]);
        expect(w.share(ann, next.id)).toBe('shared');
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'what she writes, shares and takes back while she is signed out goes when she is signed in again',
    async () => {
      const w = await ownWorld({ joined: false });
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
        const old = w.note(ann, repo, 'The export runs at night');
        const waits = w.note(ann, repo, 'The QUARTZ export is slow');
        w.join();
        await w.settle(ann);
        const first = w.note(ann, repo, 'The parser reads YAML');
        const next = await ann.route<{ id: number }>('/memory/edit', {
          id: first.id,
          text: 'The parser reads TOML',
        });
        await w.signOut(ann, w.a.token);
        const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'supersede')!;
        await ann.route('/memory/undo', { batch });
        await ann.route('/memory/share', { id: old.id });
        const fresh = w.note(ann, repo, 'Staging runs on port 4310');
        await w.signIn(ann);
        await ann.sync.sync();
        // What she shared by itself is there. The new ones have their ten minutes, from now on.
        const waiting = (id: number) =>
          (
            ann.memory.db
              .prepare('SELECT due FROM team_outbox WHERE uid = ?')
              .get(String(ann.memory.items.get(id)?.uid)) as { due: number } | undefined
          )?.due;
        for (const { id } of [first, fresh]) {
          expect(w.share(ann, id)).toBe('pending');
          expect(waiting(id)! - Date.now()).toBeGreaterThan(9 * 60_000);
        }
        await w.settle(ann);
        for (const word of ['at night', 'YAML', '4310']) expect(w.teamHas(word)).toHaveLength(1);
        // The correction was taken back, and the other note from before the team waits as ever.
        expect(ann.memory.items.get(next.id)).toBeUndefined();
        expect(w.share(ann, waits.id)).toBe('local');
        expect([...w.teamHas('TOML'), ...w.teamHas('QUARTZ')]).toEqual([]);
      } finally {
        await w.close();
      }
    },
    T,
  );

  it(
    'a note whose share she took back at the team does not go there again by itself, nor with a change',
    async () => {
      const w = await ownWorld();
      try {
        const repo = await w.repo('ann/api');
        const ann = await w.computer('ann', w.a.token);
        const n = w.note(ann, repo, 'The QUARTZ parser is a mess');
        await ann.route('/memory/share', { id: n.id });
        const { batch } = ann.memory.items.journal(5).find((e) => e.op === 'share')!;
        await w.settle(ann);
        const stands = () => w.teamHas('QUARTZ').filter((line) => !line.startsWith('deleted'));
        expect(stands()).toHaveLength(1);
        await ann.route('/memory/undo', { batch });
        ann.memory.items.mark(n.id, 'local');
        ann.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
        await ann.sync.push();
        expect(stands()).toEqual([]);
        ann.memory.items.pin(n.id, true, 'user');
        await w.settle(ann);
        expect(stands()).toEqual([]);
        await ann.route('/memory/share', { id: n.id });
        await w.settle(ann);
        expect(stands()).toHaveLength(1);
      } finally {
        await w.close();
      }
    },
    T,
  );
});
