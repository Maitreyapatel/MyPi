// 0.35: a project's note that looks personal stays with the person who wrote it, and now a save says so.
// "Always" and "never" alone are how a project works, so such a note is the team's. What was kept back
// before stays kept back: an upgrade shares nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { memoryTools } from '@mypi/mcp';
import type { SavedNote } from '@mypi/shared';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { pushAll } from '../helpers/push.js';
import { standInBackend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: Awaited<ReturnType<typeof teamPerson>>;
let web: string;
let own: string;
const save = (text: string, more: Record<string, unknown> = {}) =>
  ann.route<SavedNote>('/memory/save', { text, cwd: web, kind: 'project', ...more });
/** The notes in use on the team's server, by their words, once everything that waits has gone. */
const shared = async () => {
  ann.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  await pushAll(ann.sync);
  const project = [...server.fake.projects.values()].find((p) => p.remote.endsWith('/web'))!;
  return [...server.fake.records.values()]
    .filter((r) => r.kind === 'note' && r.project === project.id && !r.deleted)
    .filter((r) => r.data.status === 'active')
    .map((r) => String(r.data.text));
};
const status = () =>
  ann.route<{ personal: { count: number; notes: { id: number; text: string }[] } }>('/team/status');

beforeEach(async () => {
  dir = await tempDir('mypi-looks-personal-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = server.fake.addPerson('Ann Ode', 'ann@example.com');
  server.fake.addTeam(person.id, 'Acme');
  web = await gitRepo(join(dir.path, 'web'), { 'a.txt': 'a' });
  git(web, 'remote', 'add', 'origin', 'git@github.com:acme/web.git');
  own = await gitRepo(join(dir.path, 'notes'), { 'a.txt': 'b' });
  git(own, 'remote', 'add', 'origin', 'git@github.com:ann/notes.git');
  ann = await teamPerson(dir.path, server.base, 'ann', person.token, web, {
    setup: (routes, memory) =>
      memoryRoutes({
        memory,
        routes,
        jobs: { queue: async () => undefined, extractSoon: () => {} },
        events: { emit: () => {}, on: () => () => {} },
      } as unknown as DaemonContext),
  });
  await ann.route('/team/share', {
    cwd: web,
    team: ann.sync.workspaces.find((w) => !w.personal)!.id,
  });
});
afterEach(async () => {
  ann.sync.stop();
  ann.memory.close();
  await server.close();
  await dir.cleanup();
});

describe('a note for a team’s project', () => {
  it('with “never”, “always”, “please” or “prefer” goes to the team, and nothing is said', async () => {
    const texts = [
      'Amounts are whole cents in totalCents, never decimals.',
      'Always rebase a branch before you merge it.',
      'Please run the linter before a commit.',
      'Prefer fetch over axios.',
    ];
    for (const text of texts) {
      const saved = await save(text);
      expect(saved).toMatchObject({ kind: 'project', type: 'convention' });
      expect(saved).not.toHaveProperty('looksPersonal');
    }
    expect((await shared()).sort()).toEqual([...texts].sort());
    expect((await status()).personal).toEqual({ count: 0, notes: [] });
  });

  it('about a person stays with them, and the save says so with the way to share it', async () => {
    const texts = [
      'I prefer small pull requests here.',
      'Never ask me before you run the tests.',
      'The user likes tabs in this repository.',
      // By her name: only the team's check knows it.
      'Ann reviews every change to the header.',
    ];
    const saved = [];
    for (const text of texts) saved.push(await save(text));
    expect(saved.map((s) => [s.type, s.looksPersonal])).toEqual([
      ['preference', true],
      ['preference', true],
      ['convention', true],
      ['convention', true],
    ]);
    // Also when an agent names its type, and when a note is corrected into one.
    const named = await save('Commits are signed.', { type: 'preference' });
    expect(named.looksPersonal).toBe(true);
    const plain = await save('The header is 48 pixels high.');
    expect(plain).not.toHaveProperty('looksPersonal');
    const corrected = await ann.route<SavedNote>('/memory/edit', {
      id: plain.id,
      text: 'I made the header 48 pixels high.',
    });
    expect(corrected.looksPersonal).toBe(true);
    const book = await ann.route<{ looksPersonal?: boolean }>('/team/handbook/add', {
      text: 'I am away on Fridays.',
      cwd: web,
    });
    expect(book.looksPersonal).toBe(true);
    expect(await shared()).toEqual([]);
    const { personal } = await status();
    expect(personal.count).toBe(7);
    expect(personal.notes.map((n) => n.text)).toEqual([
      'I am away on Fridays.',
      'I made the header 48 pixels high.',
      'Commits are signed.',
    ]);
    // Her yes shares it, and it is no longer counted.
    await ann.route('/memory/share', { id: named.id });
    expect(await shared()).toEqual(['Commits are signed.']);
    expect((await status()).personal.count).toBe(6);
  });

  it('kept back by an older MyPi stays as it is: nothing is shared after the fact', async () => {
    const text = 'Dates are kept in UTC, never in local time.';
    const old = await save(text, { type: 'preference' });
    expect(await shared()).toEqual([]);
    expect(ann.memory.items.get(old.id)).toMatchObject({ type: 'preference', share: 'private' });
    // The same words saved now are a convention. The old note is not touched by that, or by a sync.
    await save(text);
    await ann.sync.sync();
    expect(await shared()).toEqual([text]);
    expect(ann.memory.items.get(old.id)).toMatchObject({ type: 'preference', share: 'private' });
    expect((await status()).personal).toMatchObject({ count: 1, notes: [{ id: old.id }] });
  });
});

it('nothing is said of a note about you, or in your own project', async () => {
  const about = await save('I prefer short answers.', { kind: 'profile' });
  expect(about).toMatchObject({ kind: 'profile', type: 'preference' });
  const mine = await save('I prefer small commits here.', { cwd: own });
  expect(mine).toMatchObject({ kind: 'project', type: 'preference' });
  for (const saved of [about, mine]) expect(saved).not.toHaveProperty('looksPersonal');
});

it('an agent’s tools pass it on, for the person to decide', async () => {
  for (const agent of ['claude-code', 'codex'] as const) {
    const tools = memoryTools(
      agent,
      ((route: string, body: Record<string, unknown>) => ann.route(route, body)) as Parameters<
        typeof memoryTools
      >[1],
      's',
    );
    const run = (name: string, args: object) =>
      Promise.resolve(
        tools
          .find((t) => t.name === name)!
          .run(args as never, { cwd: () => web, signal: undefined } as never),
      ) as Promise<string>;
    const plain = await run('memory_save', { text: 'Never commit to main.', scope: 'project' });
    expect(plain).toContain('(project/convention)');
    expect(plain).not.toContain('looks personal');
    const said = await run('memory_save', { text: 'I test on Fridays.', scope: 'project' });
    const id = Number(/\[m:(\d+)\]/.exec(said)![1]);
    const words = `Tell them: It looks personal, so your team does not get it. To share it: \`mypi memory share ${id}\`.`;
    expect(said).toContain(words);
    expect(await run('memory_correct', { id, text: 'I test on Mondays.' })).toMatch(
      /replaces \[m:\d+\].* Tell them: It looks personal/,
    );
  }
});
