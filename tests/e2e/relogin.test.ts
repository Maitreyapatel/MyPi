import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { standInBackend } from '../helpers/backend.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// Signing in again on a computer ends the sign-in it held for that server (0.34): it is not left
// valid and unused, and the server counts the computer's use of team rules once.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: Env;
let repo: string;
beforeAll(async () => {
  dir = await tempDir('mypi-relogin-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  ann = testEnv(join(dir.path, 'ann'), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
}, 60_000);
afterAll(async () => {
  await mypi(ann, dir.path, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});

describe('signing in again', () => {
  it('ends the sign-in this computer held for the server, and only that one', async () => {
    const person = server.fake.addPerson('Ann', 'ann@example.com');
    server.fake.nextSignIn = person.id;
    expect(await mypi(ann, repo, 'login', server.base)).toContain('Signed in to MyPi Cloud as Ann');
    const first = person.token;
    expect(server.fake.revoked).toEqual([]);
    // The server gives the new sign-in its own token, as a real server does.
    person.token = 'mpt_fake_second_sign_in';
    expect(await mypi(ann, repo, 'login', server.base)).toContain('Signed in to MyPi Cloud as Ann');
    expect(server.fake.revoked).toEqual([first]);
    // The same token again ends nothing.
    await mypi(ann, repo, 'login', server.base);
    expect(server.fake.revoked).toEqual([first]);
  }, 120_000);

  it('never ends a sign-in given in MYPI_TEAM_TOKEN', async () => {
    const person = server.fake.addPerson('Bob', 'bob@example.com');
    server.fake.nextSignIn = person.id;
    const bob = testEnv(join(dir.path, 'bob'), {
      MYPI_TEAM_KEYRING: 'off',
      BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
      MYPI_TEAM_TOKEN: 'mpt_fake_from_the_environment',
    });
    const before = server.fake.revoked.length;
    await mypi(bob, repo, 'login', server.base);
    await mypi(bob, dir.path, 'daemon', 'stop').catch(() => {});
    expect(server.fake.revoked.length).toBe(before);
  }, 120_000);
});
