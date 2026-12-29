import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mypi, mypiInput, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { standInBackend } from '../helpers/backend.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// The real command line against the stand-in server playing MyPi Cloud: sign in, see what syncs,
// turn a repository on and off, move it to a team, sign out.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let alice: Env;
let repo: string;
const homes: Env[] = [];
const home = (name: string, extra: Record<string, string> = {}) => {
  const env = testEnv(join(dir.path, name), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
    ...extra,
  });
  homes.push(env);
  return env;
};
const notes = () =>
  [...server.fake.records.values()]
    .filter((r) => r.kind === 'note' && !r.deleted)
    .map((r) => String(r.data.text));
beforeAll(async () => {
  dir = await tempDir('mypi-cloud-cli-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = server.fake.addPerson('Alice', 'alice@example.com');
  server.fake.nextSignIn = person.id;
  alice = home('alice');
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
}, 60_000);
afterAll(async () => {
  for (const env of homes) await mypi(env, dir.path, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});

describe('mypi login and mypi cloud', () => {
  it('signs in through the browser and says what will sync', async () => {
    expect(await mypi(alice, repo, 'cloud')).toContain('Not signed in. Everything stays');
    const out = await mypi(alice, repo, 'login', server.base);
    expect(out).toContain('Signed in to MyPi Cloud as Alice (alice@example.com).');
    // One screen says what syncs and what stays (0.20); nothing else to set up.
    expect(out).toContain('Your notes sync to your private workspace on MyPi Cloud.');
    expect(out).toContain('✓ notes about you');
    expect(out).toContain('stays here         conversations, code, notes with a secret');
    expect(out).toContain('New projects join the first time you work in them.');
    // Then what to do next, and where the dashboard is. This server lists no guides, so no link.
    expect(out).toContain('Next:\n  1. Work in a repository with `mypi`.');
    expect(out).toContain('  2. Bring your team: `mypi team create "My team"`.');
    expect(out).toContain(`  3. The dashboard: ${server.base}/app`);
    expect(out).not.toContain('/docs');
    // The server is one this MyPi can talk to, and nothing synced yet.
    expect(server.fake.seen.some((r) => r.path === 'info')).toBe(true);
    expect(notes()).toEqual([]);
  }, 60_000);

  it('a repository joins when you work in it, shows it, and moves it to a team', async () => {
    // A note saved in the repository is work there: it joins by itself (0.20), no `cloud on`.
    await mypi(alice, repo, 'remember', '--project', 'The API listens on port 8080');
    await mypi(alice, repo, 'remember', '--global', 'Prefers short answers');
    for (let i = 0; i < 100 && !notes().includes('The API listens on port 8080'); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(notes()).toContain('The API listens on port 8080');
    expect(await mypi(alice, repo, 'cloud', 'on')).toContain('This project already syncs.');
    const status = await mypi(alice, repo, 'cloud');
    expect(status).toMatch(/api\s+private\s+github\.com\/acme\/api/);
    expect(status).toContain('Here: api syncs (private to you).');
    expect(await mypi(alice, repo, 'team', 'create', 'Acme')).toContain('Created the team Acme.');
    await mypi(alice, repo, 'team', 'share', '--team', 'acme', '--yes');
    expect(
      [...server.fake.projects.values()].find((p) => p.remote === 'github.com/acme/api'),
    ).toMatchObject({ personal: false });
    expect(await mypi(alice, repo, 'cloud')).toMatch(/api\s+Acme\s+github/);
    // A shared repository is not deleted by `cloud off`: you leave the project instead.
    await expect(mypi(alice, repo, 'cloud', 'off')).rejects.toThrow('mypi team leave');
    expect(notes()).toContain('The API listens on port 8080');
  }, 120_000);

  it('`cloud off` holds on every computer, and `cloud on` can be said on any', async () => {
    const site = await gitRepo(join(dir.path, 'site'), { 'README.md': '# site\n' });
    git(site, 'remote', 'add', 'origin', 'git@github.com:acme/site.git');
    const until = async (check: () => Promise<boolean> | boolean, what: string) => {
      for (let i = 0; i < 100 && !(await check()); i++)
        await new Promise((r) => setTimeout(r, 100));
      expect(await check(), what).toBe(true);
    };
    const [first, second] = ['The site deploys on Tuesday', 'The site needs Node 24'];
    await mypi(alice, site, 'remember', '--project', first);
    await until(() => notes().includes(first), 'the site to join');
    const laptop = home('laptop');
    await mypi(laptop, site, 'login', server.base);
    expect(await mypi(alice, site, 'cloud', 'off')).toBe(
      'site no longer syncs, on any of your computers; its copy on the server is deleted. Your notes stay on them.\n',
    );
    // She goes on at the other one, where nobody said anything.
    await mypi(laptop, site, 'remember', '--project', second);
    const off = 'Here: site is switched off. Turn it on with `mypi cloud on`.';
    await until(
      async () => (await mypi(laptop, site, 'cloud')).includes(off),
      'the laptop to hear',
    );
    expect(notes()).not.toContain(first);
    expect(notes()).not.toContain(second);
    expect(await mypi(laptop, site, 'cloud', 'on')).toContain(
      'Now syncing to your private workspace: site.',
    );
    await until(() => notes().includes(first) && notes().includes(second), 'both notes');
    await until(
      async () => (await mypi(alice, site, 'recall', 'node')).includes(second),
      'the desktop to have what the laptop wrote',
    );
    expect(await mypi(alice, site, 'cloud')).toContain('Here: site syncs (private to you).');
  }, 120_000);

  it('a repository joins when Claude Code starts a session there, with nothing else run', async () => {
    const tools = await gitRepo(join(dir.path, 'tools'), { 'README.md': '# tools\n' });
    git(tools, 'remote', 'add', 'origin', 'git@github.com:acme/tools.git');
    // What Claude Code runs at the start of a session (`mypi connect` installs it as a hook).
    await mypiInput(
      alice,
      tools,
      JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: 'cc-session-1',
        cwd: tools,
        source: 'startup',
      }),
      'hook',
      'claude-code',
    );
    const joined = () =>
      [...server.fake.projects.values()].some((p) => p.remote === 'github.com/acme/tools');
    for (let i = 0; i < 100 && !joined(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(joined()).toBe(true);
    expect(await mypi(alice, tools, 'cloud')).toContain('Here: tools syncs (private to you).');
  }, 60_000);

  it('signs out, and signs in again with a code when there is no browser', async () => {
    expect(await mypi(alice, repo, 'logout')).toContain('Signed out of MyPi Cloud');
    expect(await mypi(alice, repo, 'cloud')).toContain('Not signed in');
    const out = await mypi(alice, repo, 'login', server.base, '--no-browser');
    expect(out).toContain('approve this computer');
    expect(out).toContain('Signed in to MyPi Cloud as Alice');
  }, 60_000);

  it('scripts answer the first-run question with `setup --cloud` or `setup --local`', async () => {
    const scripted = home('scripted', { MYPI_CLOUD_URL: server.base });
    const out = await mypi(scripted, repo, 'setup', '--cloud');
    expect(out).toContain('Signed in to MyPi Cloud as Alice');
    const local = home('local', { MYPI_CLOUD_URL: server.base });
    expect(await mypi(local, repo, 'setup', '--local')).toContain('Staying local.');
    // No terminal, so no question: commands run and nothing is sent anywhere.
    const before = server.fake.seen.length;
    expect(await mypi(local, repo, 'cloud')).toContain('Not signed in');
    await mypi(local, repo, 'remember', '--project', 'Stays on this computer');
    expect(server.fake.seen.length).toBe(before);
  }, 120_000);
});
