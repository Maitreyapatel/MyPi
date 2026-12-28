import { afterEach, beforeEach, describe, expect, it, test } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { forgetIdentities } from '@mypi/memory';
import type { MemoryItem } from '@mypi/shared';
import type { CloudStatus as DaemonCloudStatus } from '@mypi/team';
import {
  andList,
  cloudFix,
  cloudLine,
  keepActions,
  keptLabel,
  type CloudStatus,
  type NotePlace,
} from '../../apps/web/src/sync.js';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.20 on the dashboard: Home's cloud line and link questions, where a note is kept, and the team
// handbook. The page reads `cloud/status` as the background service writes it: checked by type.
const asPage = (status: DaemonCloudStatus): CloudStatus => status;

const status = (patch: Partial<CloudStatus> = {}): CloudStatus => ({
  server: 'https://mypi.example',
  name: 'MyPi Cloud',
  user: { name: 'Ada', email: 'ada@example.com' },
  state: 'ok',
  error: null,
  private: true,
  all: true,
  projects: [],
  ...patch,
});
const project = (id: string) => ({
  id,
  name: id,
  remote: `github.com/ada/${id}`,
  personal: true,
  workspace: null,
});

test('the cloud line says where notes go and when they last went', () => {
  const out = status({ server: null, name: null, user: null, state: 'off' });
  expect(cloudLine(out)).toBe('Not signed in: everything stays on this computer.');
  expect(cloudFix(out)).toBe('mypi login');
  const eleven = Array.from({ length: 11 }, (_, i) => project(`p${i}`));
  expect(
    cloudLine(
      status({
        projects: eleven,
        synced: Date.now() - 120_000,
        me: { on: true, available: true },
      }),
    ),
  ).toBe(
    'Cloud: 11 projects syncing to MyPi Cloud, last sync 2m ago. Notes about you and session summaries sync too.',
  );
  expect(cloudFix(status())).toBeNull();
  expect(cloudLine(status({ projects: [project('a')], synced: null }))).toBe(
    'Cloud: 1 project syncing to MyPi Cloud, not synced yet.',
  );
  expect(
    cloudLine(status({ state: 'offline', synced: Date.now(), me: { on: false, available: true } })),
  ).toBe(
    "Cloud: 0 projects syncing to MyPi Cloud, last sync just now. MyPi can't reach it now; changes wait here. Notes about you and session summaries stay here.",
  );
  // An organisation's server without private workspaces: team projects only.
  expect(cloudLine(status({ private: false, name: 'Acme', projects: [project('api')] }))).toBe(
    'Cloud: 1 project shared with your team on Acme, not synced yet.',
  );
  expect(cloudLine(status({ state: 'signed-out' }))).toBe(
    'Signed out of MyPi Cloud: changes wait on this computer.',
  );
  expect(cloudFix(status({ state: 'signed-out' }))).toBe('mypi login');
  expect(cloudFix(status({ state: 'update-required' }))).toBe('mypi upgrade');
});

const note = (patch: Partial<MemoryItem> = {}): MemoryItem => ({
  id: 1,
  kind: 'project',
  type: 'convention',
  project: 'git:api',
  text: 'Run the linter before you push',
  quote: null,
  source: 'user',
  status: 'active',
  supersededBy: null,
  confidence: 0.9,
  created: 0,
  updated: 0,
  lastUsed: null,
  useCount: 0,
  injected: 0,
  helpful: 0,
  unhelpful: 0,
  share: 'shared',
  ...patch,
});
const labels = (item: MemoryItem, place: NotePlace) => keepActions(item, place).map((a) => a.label);
const team: NotePlace = {
  synced: new Set(['git:api']),
  teams: new Set(['git:api']),
  signedIn: true,
};
const mine: NotePlace = { synced: new Set(['git:api']), teams: new Set(), signedIn: true };
const signedOut: NotePlace = { synced: new Set(), teams: new Set(), signedIn: false };

test('a note offers where it may go: the team, your own computers, this computer, the handbook', () => {
  // A team project: everything goes to the team unless you keep it back.
  expect(labels(note(), team)).toEqual([
    'Keep to my computers',
    'This computer only',
    'Make team-wide',
  ]);
  expect(keptLabel(note())).toBeNull();
  const keptMe = note({ share: 'private', privateTo: 'me' });
  expect(keptLabel(keptMe)).toBe('kept to your computers');
  expect(labels(keptMe, team)).toEqual(['Share with team', 'This computer only', 'Make team-wide']);
  const hereOnly = note({ share: 'private', privateTo: null });
  expect(keptLabel(hereOnly)).toBe('on this computer only');
  expect(labels(hereOnly, team)).toEqual([
    'Share with team',
    'Keep to my computers',
    'Make team-wide',
  ]);
  // From before the team had the project (0.35.7): only you share it, and it says so where the team is.
  const before = note({ share: 'local' });
  expect(keptLabel(before, true)).toBe('not shared yet');
  expect(keptLabel(before)).toBeNull();
  expect(keptLabel(note({ share: 'local', author: 'u2' }), true)).toBeNull();
  expect(keptLabel(note({ share: 'pending' }), true)).toBeNull();
  expect(labels(before, team)).toEqual([
    'Share with team',
    'Keep to my computers',
    'This computer only',
    'Make team-wide',
  ]);
  // Your private workspace already reaches only your computers.
  expect(labels(note(), mine)).toEqual(['This computer only']);
  expect(labels(note({ share: 'local' }), mine)).toEqual(['This computer only']);
  expect(labels(hereOnly, mine)).toEqual(['Keep to my computers']);
  // Signed out, a note stays here: nothing to choose yet.
  expect(labels(note({ share: 'local' }), signedOut)).toEqual([]);
  expect(labels(hereOnly, signedOut)).toEqual([]);
  // A teammate's note can go to the handbook (not while it waits for an OK).
  expect(labels(note({ author: 'u2', authorName: 'Bob' }), team)).toEqual(['Make team-wide']);
  expect(labels(note({ author: 'u2', held: true }), team)).toEqual([]);
  // Notes about you, handbook notes and notes with a secret have no such choices.
  expect(labels(note({ kind: 'profile', project: null }), team)).toEqual([]);
  const book: NotePlace = { ...team, teams: new Set(['handbook:t1']) };
  expect(labels(note({ project: 'handbook:t1' }), book)).toEqual([]);
  expect(labels(note({ share: 'blocked' }), team)).toEqual([]);
  expect([andList(['api']), andList(['api', 'web']), andList(['a', 'b', 'c'])]).toEqual([
    'api',
    'api and web',
    'a, b and c',
  ]);
});

describe('what the dashboard reads from a signed-in computer', () => {
  let dir: { path: string; cleanup: () => Promise<void> };
  let server: Backend;
  const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
  const person = async (name: string, token: string) => {
    const made = await teamPerson(dir.path, server.base, name, token, dir.path);
    people.push(made);
    return made;
  };
  const until = async (check: () => boolean, what: string) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
    if (!check()) throw new Error(`timed out waiting for ${what}`);
  };
  beforeEach(async () => {
    dir = await tempDir();
    forgetIdentities();
    server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  });
  afterEach(async () => {
    for (const p of people.splice(0)) {
      p.sync.stop();
      p.memory.close();
    }
    await server.close();
    await dir.cleanup();
  });

  it('keep buttons follow the note, the handbook takes notes, and the notice is marked once', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'api' });
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
    const b = await server.person('Bob', 'b@example.com');
    const acme = (
      await api<{ id: string }>(server.base, b.token, 'POST', 'teams', { name: 'Acme' }, 3)
    ).body;
    await api(
      server.base,
      b.token,
      'POST',
      'projects',
      { name: 'api', remote: 'github.com/acme/api', team: acme.id },
      3,
    );
    const bob = await person('bob', b.token);
    await bob.sync.sync();

    // NoteRow's place, read from team/status as the page does.
    const s = await bob.route<{
      server: string | null;
      projects: { project: string; personal: boolean }[];
    }>('/team/status');
    const place: NotePlace = {
      synced: new Set(s.projects.map((p) => p.project)),
      teams: new Set(s.projects.filter((p) => !p.personal).map((p) => p.project)),
      signedIn: !!s.server,
    };
    const added = bob.memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project: bob.memory.project(repo).id,
        text: 'Run the linter before you push',
        source: 'user',
      },
      'user',
    );
    const now = () => bob.memory.items.get(added.id)!;
    expect(labels(now(), place)).toEqual([
      'Keep to my computers',
      'This computer only',
      'Make team-wide',
    ]);
    const kept = await bob.route<MemoryItem>('/memory/private', { id: added.id });
    expect(kept.privateTo).toBe('me');
    expect(keptLabel(now())).toBe('kept to your computers');
    await bob.route('/memory/here', { id: added.id });
    expect(keptLabel(now())).toBe('on this computer only');
    expect(labels(now(), place)).toEqual([
      'Share with team',
      'Keep to my computers',
      'Make team-wide',
    ]);
    await bob.route('/memory/share', { id: added.id });
    expect(keptLabel(now())).toBeNull();

    // The Team page's handbook: the page adds a note with the team it shows.
    const view = await bob.route<{ handbooks: { workspace: string; name: string }[] }>(
      '/team/view',
    );
    expect(view.handbooks).toMatchObject([{ workspace: acme.id, name: 'Acme' }]);
    await bob.route('/team/handbook/add', {
      text: 'Releases go out on Tuesdays',
      team: view.handbooks[0]!.workspace,
    });
    const moved = await bob.route<{ team: { name: string } }>('/memory/team-wide', {
      id: added.id,
    });
    expect(moved.team.name).toBe('Acme');
    const after = await bob.route<{ handbooks: { notes: MemoryItem[] }[] }>('/team/view');
    expect(after.handbooks[0]!.notes.map((n) => [n.text, n.author ?? null]).sort()).toEqual([
      ['Releases go out on Tuesdays', null],
      ['Run the linter before you push', null],
    ]);

    // Home: the cloud line, and the one-time notice until the page marks it.
    const home = asPage(await bob.route<DaemonCloudStatus>('/cloud/status', {}));
    expect(cloudLine(home)).toMatch(/^Cloud: \d+ projects? syncing to Acme, last sync /);
    expect(home.notice).toContain('MyPi now syncs');
    expect((await bob.route<CloudStatus>('/cloud/status', {})).notice).toContain('now syncs');
    await bob.route('/cloud/status', { mark: true });
    expect((await bob.route<CloudStatus>('/cloud/status', {})).notice).toBeNull();
  });

  it('a link question on Home is answered with the folder it names', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const token = (await server.person('Ada', 'ada@example.com')).token;
    const desk = join(dir.path, 'desk', 'site');
    const lap = join(dir.path, 'lap', 'site');
    const other = join(dir.path, 'lap2', 'site');
    for (const folder of [desk, lap, other]) mkdirSync(folder, { recursive: true });
    const desktop = await person('desktop', token);
    desktop.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project: desktop.memory.project(desk).id,
        text: 'The site builds with npm run build',
        source: 'user',
      },
      'user',
    );
    await until(() => desktop.sync.projects().length > 0, 'the folder to join');
    await desktop.sync.push();
    const laptop = await person('laptop', token);
    await laptop.sync.sync();
    const question = async (cwd: string) => {
      await laptop.route('/session/start', { cwd });
      const links = (await laptop.route<CloudStatus>('/cloud/status', {})).links ?? [];
      expect(links).toMatchObject([{ name: 'site' }]);
      return links[0]!.folder;
    };
    // "No, keep apart", then "Yes, the same": both with the folder from the question.
    expect(await laptop.route('/cloud/link', { cwd: await question(other), answer: 'no' })).toEqual(
      { name: 'site', linked: false },
    );
    expect(await laptop.route('/cloud/link', { cwd: await question(lap) })).toEqual({
      name: 'site',
      linked: true,
    });
    expect((await laptop.route<CloudStatus>('/cloud/status', {})).links).toEqual([]);
    expect(
      laptop.memory.items
        .list({ project: laptop.memory.project(lap).id, kind: 'project', limit: 10 })
        .map((n) => n.text),
    ).toEqual(['The site builds with npm run build']);
  });
});
