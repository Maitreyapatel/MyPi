import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { addEpisode } from '@mypi/memory';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.26 (ADR 0006): work in progress handed to teammates. An explicit, previewed copy of a session
// summary, sent to one team project; the summary itself stays private.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let repo: string;
const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
const person = async (name: string, token: string) => {
  const made = await teamPerson(dir.path, server.base, name, token, repo);
  people.push(made);
  return made;
};
type Person = Awaited<ReturnType<typeof person>>;
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'api' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});
/** Acme's api project with Alice, Bob and Carol, all signed in. */
async function acme() {
  const [a, b, c] = [
    await server.person('Alice', 'a@example.com'),
    await server.person('Bob', 'b@example.com'),
    await server.person('Carol', 'c@example.com'),
  ];
  const team = (
    await api<{ id: string }>(server.base, a.token, 'POST', 'teams', { name: 'Acme' }, 3)
  ).body;
  await api(
    server.base,
    a.token,
    'POST',
    'projects',
    { name: 'api', remote: 'github.com/acme/api', team: team.id },
    3,
  );
  await server.joinTeam!(team.id, b.id);
  await server.joinTeam!(team.id, c.id);
  const alice = await person('alice', a.token);
  const bob = await person('bob', b.token);
  const carol = await person('carol', c.token);
  for (const p of [alice, bob, carol]) await p.sync.sync();
  return { alice, bob, carol };
}
const session = (who: Person, summary: Record<string, unknown>) =>
  addEpisode(who.memory.db, {
    project: who.memory.project(repo).id,
    session: 'pi:s1',
    source: 'extract',
    ended: Date.now(),
    goal: 'Fix the flaky upload test',
    summary: 'Found that /home/alice/work/api retries without a backoff.',
    decisions: [],
    openThreads: ['The download test may have the same bug'],
    nextStep: 'Add a backoff and a regression test',
    ...summary,
  });
const brief = async (who: Person) =>
  (
    await who.memory.recall({
      session: `s-${Math.random()}`,
      cwd: repo,
      prompt: 'continue the upload work',
      first: true,
    })
  ).text;

describe('hand-offs', () => {
  it('Alice hands her session to Bob: he sees it with his first message; Carol and Alice do not', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { alice, bob, carol } = await acme();
    session(alice, {});
    const preview = await alice.route<{ done: string; toName: string; warnings: string[] }>(
      '/team/handoff/preview',
      { cwd: repo, to: 'Bob' },
    );
    // Home folders read as ~ before anything leaves.
    expect(preview).toMatchObject({
      toName: 'Bob',
      done: 'Found that ~/work/api retries without a backoff.',
    });
    await alice.route('/team/handoff', { cwd: repo, to: 'Bob' });
    for (const p of [bob, carol]) await p.sync.sync();
    expect(await brief(bob)).toContain('hand-off from Alice');
    expect(await brief(bob)).toContain('Next: Add a backoff and a regression test');
    expect(await brief(carol)).not.toContain('hand-off');
    expect(await brief(alice)).not.toContain('hand-off');
    expect(
      bob.emitted.some(
        (e) => e.type === 'team.handoff' && String(e.message).includes('handed you work on api'),
      ),
    ).toBe(true);
    // The Team page lists it; dismissing it stops it coming with the brief.
    const [handed] = await bob.route<{ uid: string; toYou: boolean }[]>('/team/handoffs');
    expect(handed).toMatchObject({ toYou: true });
    await bob.route('/team/handoff/dismiss', { uid: handed!.uid });
    expect(await brief(bob)).not.toContain('hand-off');
    // The session summary itself never went to the team.
    const shared = server.records().find((r) => r.kind === 'handoff')!.project;
    expect(server.records().filter((r) => r.project === shared && r.kind === 'summary')).toEqual(
      [],
    );
  });

  it('a summary with a secret is not sent; a private project has no hand-offs', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { alice } = await acme();
    // Written straight to the database: summaries are redacted when learned, but not every source is.
    alice.memory.db
      .prepare(
        "INSERT INTO episodes(project, session, source, ended, summary, decisions, open_threads) VALUES (?, 'pi:s2', 'extract', ?, ?, '[]', '[]')",
      )
      .run(
        alice.memory.project(repo).id,
        Date.now(),
        `Deployed with token ghp_${'a1B2c3D4e5'.repeat(4)}`,
      );
    await expect(alice.route('/team/handoff/preview', { cwd: repo })).rejects.toThrow('Not sent');
    const mine = await gitRepo(join(dir.path, 'notes'), { 'a.txt': 'x' });
    alice.memory.remember('A private note', { cwd: mine, kind: 'project', type: 'fact' });
    await expect(alice.route('/team/handoff/preview', { cwd: mine })).rejects.toThrow(
      "team's project",
    );
  });

  it('a server without hand-offs says so', async (ctx) => {
    const fake = (server as Backend & { fake?: { noHandoff: boolean } }).fake;
    if (!fake || !server.joinTeam) return ctx.skip();
    const { alice } = await acme();
    fake.noHandoff = true;
    alice.sync.forgetInfo();
    await alice.sync.sync();
    session(alice, {});
    await expect(alice.route('/team/handoff/preview', { cwd: repo })).rejects.toThrow(
      "This server can't take hand-offs yet.",
    );
  });
});
