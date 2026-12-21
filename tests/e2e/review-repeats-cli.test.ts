// `mypi team review-repeats` (0.34, STEP2 R12), through the real command line. The person's own
// `gh` is a stand-in that answers recorded pages; nothing reaches GitHub. What it reads stays on
// this computer: a remark becomes a team rule only when the person says yes in a terminal, through
// the same path as `mypi remember --team --paths`. Made-up people and repository: Ann, Bob, Chen,
// acme/api.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { mypiPaths, pickContext } from '@mypi/shared';
import { MYPI, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { standInBackend } from '../helpers/backend.js';
import { fakeGh, type FakeGh } from '../helpers/fake-gh.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';

const DAY = 86_400_000;
const RESET = 'Reset the database for each test file.';
const WHY = 'Commit messages should say why, not what.';
const TOBE = 'Use `toBe` instead of `toEqual` here.';
/** A line of code in a diff GitHub sends with an inline comment: it is never kept or shown. */
const CODE = 'const marker = "only-in-the-diff-5c1e";';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let gh: ReturnType<typeof fakeGh>;
let ann: Env;
let bob: Env;
let repo: string;
let terminal: Terminal | undefined;

/** What GitHub has for acme/api: two pages of inline comments, pull requests, their reviews. */
function github(): FakeGh {
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
  const person = (login: string) => ({ login, type: 'User', id: login.length });
  const inline = (pull: number, daysAgo: number, path: string, body: string, extra = {}) => ({
    id: pull * 1000 + Math.round(daysAgo * 100),
    user: person('bob'),
    body,
    path,
    diff_hunk: `@@ -1,3 +1,3 @@\n-${CODE}`,
    created_at: at(daysAgo),
    pull_request_url: `https://api.github.com/repos/acme/api/pulls/${pull}`,
    ...extra,
  });
  const review = (daysAgo: number, body: string, login = 'chen', extra = {}) => ({
    user: login.endsWith('[bot]') ? { login, type: 'Bot' } : person(login),
    body,
    state: 'COMMENTED',
    submitted_at: at(daysAgo),
    ...extra,
  });
  const pull = (number: number, daysAgo: number) => ({
    number,
    title: `Change ${number}`,
    body: CODE,
    updated_at: at(daysAgo),
  });
  return {
    pages: {
      'repos/acme/api/pulls/comments': [
        [
          inline(108, 1, 'src/api/users.ts', 'Add a docstring to this function.'),
          inline(108, 1, 'src/api/users.ts', 'Add a docstring to this function.'),
          // Answers in a thread are not new remarks.
          ...Array.from({ length: 97 }, (_, i) =>
            inline(104, 3 + i / 100, 'tests/api/orders.test.ts', 'Done.', { in_reply_to_id: 1 }),
          ),
          inline(104, 10, 'tests/api/orders.test.ts', 'Please reset the DB between test files'),
        ],
        [
          inline(102, 20, 'src/math/round.test.ts', 'Use `toBe` not `toEqual` for numbers.'),
          inline(101, 20, 'tests/db/users.test.ts', RESET),
          inline(101, 20.5, 'tests/db/users.test.ts', RESET, {
            user: { login: 'acme-ci[bot]', type: 'Bot' },
          }),
          inline(90, 100, 'tests/old.test.ts', RESET),
        ],
      ],
      'repos/acme/api/pulls': [
        [
          pull(108, 1),
          pull(107, 2),
          pull(106, 5),
          pull(105, 8),
          pull(104, 10),
          pull(103, 15),
          pull(102, 20),
          pull(101, 20),
          pull(100, 70),
          pull(90, 120),
        ],
      ],
      'repos/acme/api/pulls/108/reviews': [[]],
      'repos/acme/api/pulls/107/reviews': [
        [
          review(2, 'Reset the database before each test file runs.', 'bob'),
          review(2, 'LGTM, thanks!'),
          review(2, 'Not sent yet', 'chen', { state: 'PENDING', submitted_at: null }),
        ],
      ],
      'repos/acme/api/pulls/106/reviews': [
        [review(5, `${WHY}\n\n/mypi rule Commit messages say why, not what.`)],
      ],
      // An empty answer.
      'repos/acme/api/pulls/105/reviews': [''],
      'repos/acme/api/pulls/104/reviews': [
        [review(10, RESET, 'mypi[bot]'), review(10, '', 'chen', { state: 'APPROVED' })],
      ],
      'repos/acme/api/pulls/103/reviews': [
        [review(15, `Two things:\n\n- ${WHY}\n- Name the test after the behaviour.`)],
      ],
      'repos/acme/api/pulls/102/reviews': [[]],
      'repos/acme/api/pulls/101/reviews': [[]],
      'repos/acme/api/pulls/100/reviews': [[review(70, TOBE, 'bob')]],
      'repos/acme/api/pulls/90/reviews': [[review(120, WHY)]],
      'repos/acme/empty/pulls/comments': [[]],
      'repos/acme/empty/pulls': [''],
    },
  };
}
/** The same reviews, for a repository with no clone on this computer. */
function withOther(answers: FakeGh): FakeGh {
  const pages = { ...answers.pages };
  for (const [path, list] of Object.entries(answers.pages))
    if (path.startsWith('repos/acme/api/')) pages[path.replace('acme/api', 'acme/other')] = list;
  return { ...answers, pages };
}
/** The printout for the last 90 days. */
const PRINTOUT = [
  'Read 11 review remarks on 8 pull requests of acme/api, from the last 90 days.',
  '3 remarks were made on more than one pull request; 2 of them within 30 days.',
  '',
  'Said most often:',
  `  3 times on 3 pull requests: ${RESET}`,
  `  2 times on 2 pull requests: ${WHY}`,
  `  2 times on 2 pull requests: ${TOBE}`,
  '',
];
/** Each repeated remark as a terminal asks about it, for the repository's project. */
const ASKS = [
  `${RESET}\n  Said 3 times on 3 pull requests. It would apply to tests/, where it was said.\nMake this a rule for api? [y/N]`,
  `${WHY}\n  Said 2 times on 2 pull requests. It would apply everywhere in api.\nMake this a rule for api? [y/N]`,
  `${TOBE}\n  Said 2 times on 2 pull requests. It would apply to src/math/, where it was said.\nMake this a rule for api? [y/N]`,
];

/** Run the command line and keep its exit code. */
function run(env: Env, cwd: string, ...args: string[]) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) =>
    execFile(MYPI, args, { env, cwd, timeout: 60_000 }, (error, out, err) =>
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    ),
  );
}
/** `mypi team review-repeats …` in a real terminal; the screen stays after it ends. */
function inTerminal(env: Env, ...args: string[]) {
  terminal?.close();
  const words = ['team', 'review-repeats', ...args].map((a) => `'${a}'`).join(' ');
  terminal = openTerminal('sh', ['-c', `'${MYPI}' ${words}; echo "exit=$?"; sleep 120`], {
    cwd: repo,
    env,
    width: 200,
    height: 60,
  });
  return terminal;
}
/** Every note in a person's memory (none before its background service first started). */
function notes(env: Env) {
  const file = join(pickContext(mypiPaths(env))!.vault, 'mypi.sqlite');
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare('SELECT id, kind, type, project, text, paths FROM items ORDER BY id')
      .all() as {
      id: number;
      kind: string;
      type: string;
      project: string | null;
      text: string;
      paths: string | null;
    }[];
  } finally {
    db.close();
  }
}
/** The notes added since `before`. */
const added = (env: Env, before: ReturnType<typeof notes>) => {
  const after = notes(env);
  expect(after.slice(0, before.length)).toEqual(before);
  return after.slice(before.length);
};
/** Nothing a review said, nor the code beside it, ever reached the team's server. */
function nothingSent() {
  const sent = JSON.stringify([server.fake.seen, [...server.fake.records.values()]]);
  for (const text of ['database', 'Commit messages', 'toEqual', 'docstring', 'only-in-the-diff'])
    expect(sent).not.toContain(text);
}
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined && ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(value)}`);
    await sleep(300);
  }
}
/** Ann's handbook notes. */
const handbook = async () =>
  (
    JSON.parse(await mypi(ann, repo, 'team', 'handbook', '--json')) as {
      notes: { id: number; type: string; text: string; paths: string[] | null }[];
    }
  ).notes;

beforeAll(async () => {
  dir = await tempDir('mypi-review-repeats-');
  gh = fakeGh(dir.path, withOther(github()));
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = server.fake.addPerson('Ann', 'ann@example.com');
  server.fake.nextSignIn = person.id;
  const PATH = `${gh.bin}:${process.env.PATH ?? ''}`;
  const browser = join(ROOT, 'tests', 'helpers', 'fake-browser.mjs');
  ann = testEnv(join(dir.path, 'ann'), { PATH, BROWSER: browser });
  bob = testEnv(join(dir.path, 'bob'), { PATH, BROWSER: browser });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  // Ann signs in, works in the repository, starts the team Acme and shares the project with it.
  await mypi(ann, repo, 'login', server.base);
  await mypi(ann, repo, 'remember', '--project', 'The API listens on port 8080');
  await until(
    () =>
      Promise.resolve(
        [...server.fake.projects.values()].find((p) => p.remote === 'github.com/acme/api'),
      ),
    (p) => p !== undefined,
  );
  await mypi(ann, repo, 'team', 'create', 'Acme');
  await mypi(ann, repo, 'team', 'share', '--team', 'acme', '--yes');
  // The team's handbook arrives with a sync.
  await until(
    () => mypi(ann, repo, 'team', 'handbook'),
    (out) => out.includes("Acme's handbook is empty."),
  );
  // Bob is in no team.
  await mypi(bob, repo, 'setup');
}, 180_000);
afterAll(async () => {
  terminal?.close();
  for (const env of [ann, bob]) if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server?.close();
  await dir?.cleanup();
}, 60_000);

describe('mypi team review-repeats', () => {
  it('not a terminal: the printout and one sentence; nothing kept, nothing sent', async () => {
    const before = notes(ann);
    const calls = gh.calls().length;
    const { code, out } = await run(ann, repo, 'team', 'review-repeats');
    expect(code).toBe(0);
    expect(out).toBe(
      [
        ...PRINTOUT,
        'Nothing from these reviews was kept or sent.',
        'To make these team rules, run `mypi team review-repeats` yourself in a terminal.',
        '',
      ].join('\n'),
    );
    // The code beside an inline comment is never shown.
    expect(out).not.toContain('only-in-the-diff');
    // Only `gh api PATH` was run, to read: two pages of inline comments, then each pull request
    // changed in the last 90 days. Pull request 90 is older, so its reviews were not asked for.
    const asked = gh.calls().slice(calls);
    expect(asked.every((args) => args.length === 2 && args[0] === 'api')).toBe(true);
    const paths = asked.map((args) => args[1]!);
    const since = /since=([^&]+)/.exec(paths[0]!)![1]!;
    expect(Math.abs(Date.parse(since) - (Date.now() - 90 * DAY))).toBeLessThan(120_000);
    expect(paths.slice(0, 3)).toEqual([
      `repos/acme/api/pulls/comments?sort=created&direction=desc&since=${since}&per_page=100&page=1`,
      `repos/acme/api/pulls/comments?sort=created&direction=desc&since=${since}&per_page=100&page=2`,
      'repos/acme/api/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1',
    ]);
    expect(paths.slice(3).sort()).toEqual(
      [108, 107, 106, 105, 104, 103, 102, 101, 100]
        .map((n) => `repos/acme/api/pulls/${n}/reviews?per_page=100&page=1`)
        .sort(),
    );
    expect(notes(ann)).toEqual(before);
    nothingSent();
  }, 60_000);

  it('--days 30 reads the last 30 days only; --repo reads another repository', async () => {
    const calls = gh.calls().length;
    const { out } = await run(ann, repo, 'team', 'review-repeats', '--days', '30');
    expect(out.split('\n').slice(0, 6)).toEqual([
      'Read 10 review remarks on 7 pull requests of acme/api, from the last 30 days.',
      '2 remarks were made on more than one pull request; 2 of them within 30 days.',
      '',
      'Said most often:',
      `  3 times on 3 pull requests: ${RESET}`,
      `  2 times on 2 pull requests: ${WHY}`,
    ]);
    // Pull request 100 last changed 70 days ago: its reviews were not asked for.
    const asked = gh.calls().slice(calls);
    expect(asked.filter((args) => args[1]!.includes('/reviews?'))).toHaveLength(8);
    expect(asked.some((args) => args[1]!.includes('pulls/100/'))).toBe(false);
    const empty = await run(ann, repo, 'team', 'review-repeats', '--repo', 'acme/empty');
    expect(empty).toMatchObject({
      code: 0,
      out: 'No review remarks on acme/empty in the last 90 days.\n',
    });
    const wrong = await run(ann, repo, 'team', 'review-repeats', '--days', 'many');
    expect(wrong).toMatchObject({
      code: 1,
      err: 'Give --days a whole number of days, from 1 to 365.\n',
    });
  }, 60_000);

  it('gh missing, gh signed out, or a folder not from GitHub: one sentence and exit code 1', async () => {
    // A PATH with what the command line needs, and no gh.
    const bare = join(dir.path, 'no-gh');
    mkdirSync(bare);
    symlinkSync(process.execPath, join(bare, 'node'));
    for (const tool of ['git', 'dirname'])
      symlinkSync(
        execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(),
        join(bare, tool),
      );
    const missing = await run({ ...bob, PATH: bare }, repo, 'team', 'review-repeats');
    expect(missing).toEqual({
      code: 1,
      out: '',
      err: "Install GitHub's `gh` command and sign in with `gh auth login`, then run this again.\n",
    });
    gh.answer({ ...withOther(github()), signedOut: true });
    try {
      expect(await run(bob, repo, 'team', 'review-repeats')).toEqual({
        code: 1,
        out: '',
        err: 'Sign in to GitHub with `gh auth login`, then run this again.\n',
      });
    } finally {
      gh.answer(withOther(github()));
    }
    const elsewhere = await gitRepo(join(dir.path, 'elsewhere'), { 'README.md': '# x\n' });
    git(elsewhere, 'remote', 'add', 'origin', 'git@gitlab.example:acme/api.git');
    const notGithub = await run(bob, elsewhere, 'team', 'review-repeats');
    expect(notGithub.code).toBe(1);
    expect(notGithub.err).toContain("This folder's origin is not on GitHub.");
    expect(notGithub.err).toContain('--repo OWNER/NAME');
  }, 60_000);

  it.skipIf(!haveTmux)(
    'in a terminal: each repeated remark is offered for the repository; no keeps nothing',
    async () => {
      const before = notes(ann);
      const t = inTerminal(ann);
      await t.waitFor(ASKS[0]!);
      expect(t.screen()).toContain(
        [...PRINTOUT, 'Nothing is kept or sent unless you say yes.', '', ASKS[0]].join('\n'),
      );
      expect(t.screen()).not.toContain('Nothing from these reviews was kept or sent.');
      t.keys('Enter');
      await t.waitFor(ASKS[1]!);
      t.line('n');
      await t.waitFor(ASKS[2]!);
      t.line('no');
      const screen = await t.waitFor('exit=0');
      expect(screen).toContain('[y/N] no\n\nNothing from these reviews was kept or sent.\nexit=0');
      expect(screen).not.toContain('Saved #');
      expect(notes(ann)).toEqual(before);
      nothingSent();
    },
    90_000,
  );

  it.skipIf(!haveTmux)(
    "in a terminal: yes makes a rule in the repository's project, as remember --project --paths does",
    async () => {
      const before = notes(ann);
      const t = inTerminal(ann);
      await t.waitFor(ASKS[0]!);
      t.line('y');
      const saved = await t.waitFor(/Saved #(\d+) to api, for tests\/\./);
      const id = Number(/Saved #(\d+)/.exec(saved)![1]);
      expect(saved).toContain(
        `${ASKS[0]} y\nSaved #${id} to api, for tests/. It reaches Acme in a few minutes; keep it back with \`mypi memory private ${id}\`.`,
      );
      await t.waitFor(ASKS[1]!);
      t.line('n');
      await t.waitFor(ASKS[2]!);
      t.keys('Enter');
      const screen = await t.waitFor('exit=0');
      expect(screen).toContain(
        '[y/N]\n\nSaved 1 rule. Nothing else from these reviews was kept or sent.\nexit=0',
      );
      // One note more: a convention in the project of this repository (where Ann's own note
      // about it is), with where it applies; nothing in the handbook.
      const project = before.find((n) => n.text === 'The API listens on port 8080')!.project;
      expect(added(ann, before)).toEqual([
        { id, kind: 'project', type: 'convention', project, text: RESET, paths: '["tests/"]' },
      ]);
      expect(await handbook()).toEqual([]);
      // It waits 10 minutes before it goes to the team, as any note does; the rest never goes.
      nothingSent();
    },
    90_000,
  );

  it.skipIf(!haveTmux)(
    "in a terminal, with --handbook: yes makes a rule in the team's handbook, without paths",
    async () => {
      const before = notes(ann);
      const t = inTerminal(ann, '--handbook');
      const ask = (text: string, said: number) =>
        `${text}\n  Said ${said} times on ${said} pull requests. In the handbook it applies to every repository.\nMake this a rule for every repository of your team? [y/N]`;
      await t.waitFor(ask(RESET, 3));
      t.line('yes');
      const saved = await t.waitFor(/Saved #(\d+) to Acme's handbook/);
      const id = Number(/Saved #(\d+)/.exec(saved)![1]);
      expect(saved).toContain(
        `Saved #${id} to Acme's handbook, for every repository. It reaches Acme in a few minutes; keep it back with \`mypi memory private ${id}\`.`,
      );
      await t.waitFor(ask(WHY, 2));
      t.keys('Enter');
      await t.waitFor(ask(TOBE, 2));
      t.keys('Enter');
      await t.waitFor('Saved 1 rule. Nothing else from these reviews was kept or sent.\nexit=0');
      expect(t.screen()).not.toContain('It would apply to');
      expect(added(ann, before)).toMatchObject([
        { id, kind: 'project', type: 'convention', text: RESET, paths: null },
      ]);
      expect(await handbook()).toMatchObject([
        { id, type: 'convention', text: RESET, paths: null },
      ]);
      nothingSent();
    },
    90_000,
  );

  it.skipIf(!haveTmux)(
    'in a terminal, for another repository with no clone here: one sentence, nothing offered',
    async () => {
      const before = notes(ann);
      const t = inTerminal(ann, '--repo', 'acme/other');
      const screen = await t.waitFor('exit=0');
      expect(screen).toContain(
        [
          'Read 11 review remarks on 8 pull requests of acme/other, from the last 90 days.',
          ...PRINTOUT.slice(1),
          'Nothing from these reviews was kept or sent.',
          'To make rules for acme/other, run this in its clone; --handbook makes rules for every repository of your team.',
          'exit=0',
        ].join('\n'),
      );
      expect(screen).not.toContain('[y/N]');
      expect(notes(ann)).toEqual(before);
    },
    60_000,
  );

  it.skipIf(!haveTmux)(
    'in a terminal, in no team: the rule stays with the person until the project is shared',
    async () => {
      const before = notes(bob);
      const t = inTerminal(bob);
      await t.waitFor(ASKS[0]!);
      t.line('y');
      const saved = await t.waitFor(/Saved #(\d+) to api, for tests\/\./);
      const id = Number(/Saved #(\d+)/.exec(saved)![1]);
      expect(saved).toContain(
        `Saved #${id} to api, for tests/. Only you have it until you share api with a team: \`mypi team share\`.`,
      );
      await t.waitFor(ASKS[1]!);
      t.keys('Enter');
      await t.waitFor(ASKS[2]!);
      t.keys('Enter');
      await t.waitFor('Saved 1 rule. Nothing else from these reviews was kept or sent.\nexit=0');
      expect(added(bob, before)).toMatchObject([
        { id, kind: 'project', type: 'convention', text: RESET, paths: '["tests/"]' },
      ]);
    },
    90_000,
  );
});
