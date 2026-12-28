// A team from the command line, the way a new person does it (0.35.1): make it, share a repository with it,
// invite someone, and save a note for it. Every step says which team it is about, and never that
// something is with a team when it is not.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { standInBackend } from '../helpers/backend.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let fay: Env;
let web: string;
let api: string;
const at = async (name: string) => {
  const root = await gitRepo(join(dir.path, name), { 'README.md': `# ${name}\n` });
  git(root, 'remote', 'add', 'origin', `git@github.com:shop/${name}.git`);
  return root;
};
const refused = (cwd: string, ...args: string[]) =>
  mypi(fay, cwd, ...args).then(
    () => 'it was done',
    (error: Error) => error.message,
  );
const teamOf = (name: string) =>
  [...server.fake.projects.values()].find((p) => p.remote === `github.com/shop/${name}`);
/** What `memory list` says of a note, in the line above its words. */
const listed = async (text: string) => {
  const lines = (await mypi(fay, web, 'memory', 'list')).split('\n');
  return lines[lines.findIndex((line) => line.includes(text)) - 1]!;
};
const onServer = (text: string) =>
  [...server.fake.records.values()].some((r) => !r.deleted && r.data.text === text);
beforeAll(async () => {
  dir = await tempDir('mypi-team-share-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  server.fake.nextSignIn = server.fake.addPerson('Fay', 'fay@example.com').id;
  fay = testEnv(join(dir.path, 'fay'), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  web = await at('web');
  api = await at('api');
}, 60_000);
afterAll(async () => {
  await mypi(fay, dir.path, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});

describe('a team from the command line', () => {
  it('begins with signing in', async () => {
    expect(await refused(web, 'team', 'create', 'My team')).toMatch(
      /This computer is not signed in\.[\s\S]*mypi login/,
    );
    // A script signs in as she does. The first `mypi` in a terminal then has nothing left to ask.
    const choice = join(fay.MYPI_CONFIG_DIR, 'first-run.json');
    await expect(readFile(choice, 'utf8')).rejects.toThrow();
    await mypi(fay, web, 'login', server.base);
    expect(JSON.parse(await readFile(choice, 'utf8'))).toMatchObject({ choice: 'cloud' });
  }, 60_000);

  it('with no team yet, sharing says so and moves nothing', async () => {
    const said = await refused(web, 'team', 'share', '--yes');
    expect(said).toContain('You are not in a team yet.');
    expect(said).toContain('Make one: `mypi team create NAME`.');
    expect(await refused(web, 'team', 'share', '--team', 'shop')).toContain(
      'You are not in a team called shop.',
    );
    expect(teamOf('web')?.personal ?? true).toBe(true);
  }, 60_000);

  it('a note of hers alone is not “shared soon”, and a list says where the others are', async () => {
    await mypi(fay, web, 'remember', '--project', 'Tests run with npm test');
    await mypi(fay, web, 'remember', '--project', 'I like my own test names');
    const row = await listed('npm test');
    expect(row).toContain(' · web · ');
    expect(row).not.toMatch(/shar|goes to/);
    expect(await mypi(fay, api, 'memory', 'list')).toContain(
      'No notes for this project yet. 2 in others: `mypi memory list --everywhere`.',
    );
  }, 60_000);

  it('making a team says how to fill it', async () => {
    const out = await mypi(fay, web, 'team', 'create', 'My team');
    expect(out).toContain('Created the team My team.');
    expect(out).toContain('`mypi team share --team my-team`');
    expect(out).toContain('`mypi team invite --team my-team`');
  }, 60_000);

  it('a private repository is not shared without a name or a yes', async () => {
    // It is about to leave a place that only Fay sees: with `--yes` she names where it goes.
    expect(await refused(web, 'team', 'share', '--yes')).toContain(
      '`mypi team share --team my-team --yes`',
    );
    // Nobody is there to say yes: it shows what would go, and goes nowhere.
    const asked = await mypi(fay, web, 'team', 'share');
    expect(asked).toContain('Sharing web (github.com/shop/web) with My team.');
    // What she would say yes to, word for word, and what stays with her.
    expect(asked).toContain('1 note goes to the team:\n  #1 Tests run with npm test\n');
    expect(asked).toContain('stays private (looks personal): ');
    expect(asked).toContain('Nothing shared.');
    expect(teamOf('web')?.personal ?? true).toBe(true);
  }, 60_000);

  it('goes to the team that was named, as it is written or by its short name', async () => {
    const out = await mypi(fay, web, 'team', 'share', '--team', 'my TEAM', '--yes');
    expect(out).toContain('Sharing web (github.com/shop/web) with My team.');
    expect(out).toContain('Shared 1 note in web.');
    expect(out).toContain('Invite people to My team with `mypi team invite --team my-team`.');
    // She read what goes and said yes: it is there, not on its way.
    expect(onServer('Tests run with npm test')).toBe(true);
    expect(teamOf('web')).toMatchObject({ personal: false });
    // From then on the team is known, and nothing leaves a private place.
    expect(await mypi(fay, web, 'team', 'share', '--yes')).toContain(
      'Sharing more of web (github.com/shop/web) with My team.',
    );
  }, 60_000);

  it('a repository without a note is with the team too, and says how one is written', async () => {
    const docs = await at('docs');
    const out = await mypi(fay, docs, 'team', 'share', '--team', 'my-team', '--yes');
    expect(out).toContain(
      'docs is with My team now. It has no notes yet: `mypi remember "…"` writes one.',
    );
    expect(out).not.toContain('Shared 0');
    expect(teamOf('docs')).toMatchObject({ personal: false });
  }, 60_000);

  it('her MyPi is off, and says how it is turned on', async () => {
    expect(await mypi(fay, web, 'team', 'agent')).toContain(
      'My team: off. Turn it on: `mypi team agent on`.',
    );
  }, 60_000);

  it('an invite is for the whole team, or says that it is not', async () => {
    const team = await mypi(fay, api, 'team', 'invite', '--team', 'my-team');
    // As long as one from the dashboard.
    const until = new Date(Date.now() + 7 * 86_400_000).toLocaleDateString('en-GB');
    expect(team).toContain(`(single use, until ${until})`);
    expect(team).toContain('Invite link for the team My team (single use');
    expect(team).toContain(`${server.base}/i/stand-in-my-team`);
    const one = await mypi(fay, web, 'team', 'invite');
    expect(one).toContain('Invite link for web (single use');
    expect(one).toContain(
      'It is for web only. For all of My team: `mypi team invite --team my-team`.',
    );
    expect(await refused(web, 'team', 'invite', '--team', 'my-team', '--owner')).toContain(
      '--owner is for one repository.',
    );
    // A repository that is only hers: what to do, not only that it cannot be.
    await mypi(fay, api, 'remember', '--project', 'The API listens on port 8080');
    for (let i = 0; i < 100 && !teamOf('api'); i++) await new Promise((r) => setTimeout(r, 100));
    const own = await refused(api, 'team', 'invite');
    expect(own).toContain('api is private to you.');
    expect(own).toContain('`mypi team share --team NAME`');
    // Nor does a note of it go anywhere by a word about that note: there is no team yet that would get it.
    const said = await mypi(fay, api, 'remember', '--project', 'The API needs Postgres 16');
    const id = /Saved #(\d+)/.exec(said)![1]!;
    expect(await mypi(fay, api, 'memory', 'share', id)).toContain(
      `#${id} is on the list when you share its project with a team: \`mypi team share\`.`,
    );
  }, 90_000);

  it('a new note says when the team gets it, and goes at once when she shares it herself', async () => {
    const out = await mypi(fay, web, 'remember', 'Staging listens on port 4310');
    const id = /Saved #(\d+)/.exec(out)![1]!;
    expect(out).toContain(
      `Your team gets it in 10 minutes; keep it back with \`mypi memory private ${id}\`.`,
    );
    expect(onServer('Staging listens on port 4310')).toBe(false);
    expect(await listed('port 4310')).toMatch(/ · goes to My team at \d\d:\d\d/);
    expect(await mypi(fay, web, 'memory', 'share', id)).toContain('will be shared with your team');
    for (let i = 0; i < 100 && !onServer('Staging listens on port 4310'); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(onServer('Staging listens on port 4310')).toBe(true);
    expect(await listed('port 4310')).not.toContain('goes to');
    // A note about her says nothing of a team, and a private repository has none.
    expect(await mypi(fay, web, 'remember', '--global', 'Prefers short answers')).not.toContain(
      'Your team',
    );
    expect(await mypi(fay, api, 'remember', '--project', 'Deploys are on Tuesday')).not.toContain(
      'Your team',
    );
  }, 90_000);

  it('with two teams it asks which one', async () => {
    await mypi(fay, api, 'team', 'create', 'Side');
    const said = await refused(api, 'team', 'share');
    expect(said).toContain('Which team? Add --team NAME.');
    expect(said).toMatch(/Your teams: (my-team, side|side, my-team)\./);
    expect(teamOf('api')).toMatchObject({ personal: true });
  }, 60_000);
});
