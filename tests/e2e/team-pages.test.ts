// The pages a person in a team sees (0.29), in a real browser against a real background service
// signed in to the stand-in server: the small Team page, the team's runs behind the board (0.36: a teammate's run at
// work and a shared result), Knowledge's team handbook with "Who knows about…", and a shared
// project's link to its cloud page, and (0.34) a team rule's three numbers on its rows.
// tests/e2e/pages.test.ts has the same pages for no team.
// MYPI_UI_SHOTS=DIR also saves each page as DIR/team-<page>-<scheme>-<width>.png.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openDb, reachNote, setNoteUse } from '@mypi/memory';
import { api, standInBackend } from '../helpers/backend.js';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { uiLink } from '../helpers/web.js';

const ready = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
];
/** Bob's run at work (it takes suggestions), and the result he shared. */
const LIVE = 'faster deploys';
const RESULT = 'flaky tests';
/** A note of Alice's in the shared project, and one she adds to the handbook from the page. */
const NOTE = 'Deploys go out with make deploy';
const HANDBOOK = 'Every pull request needs one review';
/** A team rule of Bob's in the shared project (0.34): the team's sums show on its row. */
const RULE = 'Name each test after the behaviour';
const RULE_UID = 'n_bobrule00000001';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let env: Env;
let repo: string;
let chrome: Chrome;
let link: Awaited<ReturnType<typeof uiLink>>;
/** The shared project: its id on the server, and on this computer. */
let remote: string;
let scope: string;
/** Bob's account, and the uid of the result he shared. */
let bob: { id: string; token: string };
let result: string;

const until = async (check: () => boolean | Promise<boolean>, ms = 20_000) => {
  for (const end = Date.now() + ms; !(await check()); ) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};
const has = (selector: string) => `!!document.querySelector(${JSON.stringify(selector)})`;
const h1 = (text: string) =>
  `[...document.querySelectorAll('main h1')].some((h) => h.innerText.includes(${JSON.stringify(text)}))`;
const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
const both = (...all: string[]) => all.map((one) => `(${one})`).join(' && ');
const texts = (selector: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.innerText.trim())`,
  );
const attrs = (selector: string, name: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.getAttribute(${JSON.stringify(name)}))`,
  );
/** Set a field's value as typing would. */
const type = (selector: string, value: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
const press = (label: string, within = 'main') =>
  chrome.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`,
  );
/** Open an address afresh: a full load, as a first visit (the Ask panel open on a wide window). */
async function open(hash: string, ready: string) {
  await chrome.evaluate(
    '(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} })()',
  );
  await chrome.goto('about:blank');
  await chrome.goto(`${link.base}/${hash}`);
  await chrome.waitFor(ready);
  await chrome.waitFor(`document.fonts.status === 'loaded'`);
}
/**
 * The open page at each width, light and dark: it must not scroll sideways, and with
 * MYPI_UI_SHOTS each look is saved. Returns what is wrong.
 */
async function look(name: string, hash: string, ready: string) {
  const problems: string[] = [];
  for (const size of SIZES) {
    await chrome.resize(size);
    await open(hash, ready);
    for (const scheme of ['light', 'dark'] as const) {
      await chrome.setScheme(scheme);
      await new Promise((r) => setTimeout(r, 150));
      const wide = await chrome.evaluate<boolean>(
        'document.documentElement.scrollWidth > document.documentElement.clientWidth',
      );
      if (wide) problems.push(`${name} at ${size.width}, ${scheme}: scrolls sideways`);
      if (SHOTS)
        await writeFile(
          join(SHOTS, `team-${name}-${scheme}-${size.width}.png`),
          await chrome.screenshot(true),
        );
    }
  }
  await chrome.resize(SIZES[0]!);
  await chrome.setScheme('light');
  return problems;
}

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-team-pages-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const alice = server.fake.addPerson('Alice', 'alice@example.com');
  bob = server.fake.addPerson('Bob', 'bob@example.com');
  env = testEnv(join(dir.path, 'alice'), {
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'alice', 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  // Alice signs in, works in the repository, starts the team Acme and shares the project with it.
  server.fake.nextSignIn = alice.id;
  await mypi(env, repo, 'login', server.base);
  await mypi(env, repo, 'remember', '--project', NOTE);
  const shared = () =>
    [...server.fake.projects.values()].find((p) => p.remote === 'github.com/acme/api');
  await until(() => !!shared());
  await mypi(env, repo, 'team', 'create', 'Acme');
  await mypi(env, repo, 'team', 'share', '--team', 'acme', '--yes');
  const project = shared()!;
  expect(project.personal).toBe(false);
  remote = project.id;
  // Bob joins the team. He has a run at work that takes suggestions, and shared another's result.
  server.fake.joinTeam(String(project.team), bob.id);
  await api(server.base, bob.token, 'PUT', 'live', {
    project: remote,
    uid: `${bob.id}:t1`,
    card: {
      name: LIVE,
      state: 'running',
      metric: 'seconds',
      baseline: 120,
      best: 95,
      experiments: 3,
      steer: true,
    },
  });
  result = `${bob.id}:t2`;
  const pushed = await api<{ results: { ok: boolean }[] }>(server.base, bob.token, 'POST', 'push', {
    ops: [
      {
        opId: 'bob-result-1',
        kind: 'run',
        uid: result,
        project: remote,
        patch: {
          name: RESULT,
          goal: 'Fewer flaky tests',
          state: 'done',
          metric: 'failures',
          direction: 'minimize',
          baseline: 9,
          best: 2,
          experiments: 6,
          finished: Date.now(),
        },
      },
    ],
  });
  expect(pushed.body.results.map((r) => r.ok)).toEqual([true]);
  link = await uiLink(env, repo);
  chrome = await openChrome({ ...SIZES[0]!, scheme: 'light' });
  await chrome.goto(link.url);
  await chrome.waitFor(h1('Today'));
  // This computer's id for the project, from its page in the rail.
  scope = decodeURIComponent(
    (
      await chrome.waitFor<string>(
        `[...document.querySelectorAll('.shell-projects a')].find((a) => a.innerText.trim() === 'api')?.getAttribute('href')`,
      )
    ).replace('#/p/', ''),
  );
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
}, 180_000);
afterAll(async () => {
  await chrome?.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server?.close();
  await dir?.cleanup();
}, 60_000);

describe.skipIf(!ready)('the pages of a person in a team', () => {
  it('Team keeps the shared projects and the private workspace, and says where the rest went', async () => {
    const page = both(h1('Team'), has('main .team-project'));
    await open('#/team', page);
    expect(await texts('main h2')).toEqual(['Shared projects']);
    // The project's name leads to its page's Settings; its members are listed.
    expect(await attrs('main a.team-project-name', 'href')).toEqual([
      `#/p/${encodeURIComponent(scope)}/settings`,
    ]);
    expect(await chrome.evaluate<boolean>(says('Alice (owner), Bob'))).toBe(true);
    // What moved: Today, the board and the handbook, each a link.
    expect(await attrs('main .team-moved a', 'href')).toEqual([
      '#/',
      '#/board',
      '#/memories/handbook',
    ]);
    // The team pages on the server.
    expect(await attrs('main .team-head a', 'href')).toEqual([`${server.base}/app#/teams`]);
    // None of what moved is here any more.
    for (const gone of ['Needs you', 'Running now', 'Research results', 'Who knows about'])
      expect(await chrome.evaluate<boolean>(says(gone)), gone).toBe(false);
    // The foot of the rail marks Team, and no place.
    expect(await texts(".shell-foot a[aria-current='page']")).toEqual(['Team']);
    expect(await look('team', '#/team', page)).toEqual([]);
  }, 90_000);

  it("the board leads to the team's runs: a teammate's run at work, which takes a suggestion, and a shared result", async () => {
    await open('#/board', both(h1('Board'), has('main .board-links a')));
    // His run has no goal: its card stands with those at work, and leads to the same list.
    await chrome.waitFor(says(LIVE));
    expect(await attrs('main .board-column.of-work a', 'href')).toEqual(['#/board/results']);
    expect(await texts('main .board-links a')).toEqual([
      'What your team finished',
      'Set aside, and done before',
      'Results from before',
    ]);
    // The page of what a team finished is the server's (0.37).
    expect((await attrs('main .board-links a', 'href'))[0]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/app#\/results$/,
    );
    await chrome.evaluate(`document.querySelector('main .board-links a:last-child').click()`);
    const rows = `document.querySelectorAll('main ul.work-rows .work-row').length === 2`;
    await chrome.waitFor(both(`location.hash === '#/board/results'`, rows));
    const row = (title: string) =>
      chrome.evaluate<{ href: string | null; text: string }>(
        `(() => { const r = [...document.querySelectorAll('main ul.work-rows .work-row')].find((el) => el.innerText.includes(${JSON.stringify(title)})); return { href: r.getAttribute('href'), text: r.innerText }; })()`,
      );
    // Bob's run at work has no page here: it shows his name and its numbers, and takes a comment.
    const live = await row(LIVE);
    expect(live.href).toBe(null);
    expect(live.text).toContain('Bob');
    // His shared result opens its page.
    const done = await row(RESULT);
    expect(done.href).toBe(`#/team/run/${encodeURIComponent(result)}`);
    expect(done.text).toContain('api');
    expect(await look('results', '#/board/results', both(h1('Results from before'), rows))).toEqual(
      [],
    );
    // A suggestion to Bob's run, as a direction: it reaches the server as his run's comment.
    await open('#/board/results', rows);
    await type("main .work-more input[aria-label='Comment']", 'Try a warm cache');
    await chrome.evaluate(
      `document.querySelector("main .work-more input[type='checkbox']").click()`,
    );
    await press('Send');
    await until(() =>
      [...server.fake.records.values()].some(
        (r) => r.kind === 'comment' && r.data.text === 'Try a warm cache',
      ),
    );
    const comment = [...server.fake.records.values()].find((r) => r.kind === 'comment')!;
    expect(comment.data).toMatchObject({ on: `run:${bob.id}:t1`, direction: true });
    // The result's page leads back to them.
    await open(`#/team/run/${encodeURIComponent(result)}`, h1(RESULT));
    expect(await attrs('main .muted a', 'href')).toEqual(['#/board/results']);
    // A shared result is one of the runs: the rail marks Research runs, under Work.
    expect(await texts(".shell-places a[aria-current='page']")).toEqual(['Research runs']);
    expect(await look('result', `#/team/run/${encodeURIComponent(result)}`, h1(RESULT))).toEqual(
      [],
    );
  }, 120_000);

  it('Knowledge has the team handbook: a note is added there, and Who knows finds a teammate', async () => {
    const page = both(h1('Team handbook'), has('main li.handbook'));
    // Knowledge's page (0.30) leads to it, and so does the list beside Knowledge's other pages.
    // `#/memories`, the old address, opens Knowledge's page.
    const handbook = () =>
      chrome.evaluate<boolean>(`!!document.querySelector("main a[href='#/memories/handbook']")`);
    await open('#/memories', has('main .knowledge-links'));
    expect(await chrome.evaluate<string>('location.hash')).toBe('#/knowledge');
    expect(await handbook()).toBe(true);
    await open('#/memories/all', has('main .mem-list nav'));
    expect(await handbook()).toBe(true);
    await open('#/memories/handbook', page);
    expect(await texts('main li.handbook h2')).toEqual(['Acme']);
    await type("main li.handbook input[aria-label='New note for the Acme handbook']", HANDBOOK);
    await press('Add');
    await chrome.waitFor(says(HANDBOOK));
    // Who knows about flaky tests or deploys: Bob's shared result, and Alice's note.
    await type("main .who-knows input[aria-label='Topic']", 'flaky deploys');
    await press('Find');
    await chrome.waitFor(`document.querySelectorAll('main ul.experts li').length >= 2`);
    const experts = await texts('main ul.experts li');
    // By name, each with why (0.35), and you last.
    expect(experts[0]).toMatch(/^Bob shared 1 run about flaky deploys: run "flaky tests"/);
    expect(experts.at(-1)).toMatch(/^You shared \d notes? about flaky deploys/);
    expect(await look('handbook', '#/memories/handbook', page)).toEqual([]);
  }, 90_000);

  it("a team rule's row shows its three numbers: the team's sums, or this computer's own", async () => {
    // Bob's computer shared a team rule; Alice's computer pulls it.
    const pushed = await api<{ results: { ok: boolean }[] }>(
      server.base,
      bob.token,
      'POST',
      'push',
      {
        ops: [
          {
            opId: 'bob-rule-1',
            kind: 'note',
            uid: RULE_UID,
            project: remote,
            patch: {
              text: RULE,
              type: 'convention',
              status: 'active',
              source: 'manual',
              learned: Date.now(),
            },
          },
        ],
      },
    );
    expect(pushed.body.results.map((r) => r.ok)).toEqual([true]);
    const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
    try {
      await until(() => !!db.prepare('SELECT 1 FROM items WHERE uid = ?').get(RULE_UID));
      // The team's sums, as its server gave them; Alice's own handbook rule has only her counts.
      setNoteUse(db, RULE_UID, { reached: 14, cited: 3, again: 1 });
      const own = db.prepare('SELECT id FROM items WHERE text = ?').get(HANDBOOK) as { id: number };
      reachNote(db, 'claude:cc-rules-1', own.id, 'edit');
      reachNote(db, 'codex:cx-rules-1', own.id, 'prompt');
    } finally {
      db.close();
    }
    const knowledge = `#/p/${encodeURIComponent(scope)}/knowledge`;
    const row = `[...document.querySelectorAll('main article.note')].find((a) => a.innerText.includes(${JSON.stringify(RULE)}))`;
    const summed = `${row}?.querySelector('.note-use')?.innerText === 'Reached 14 · Cited 3 · Said again 1'`;
    await open(knowledge, summed);
    // It reads "convention" until the page knows which projects a team has.
    await chrome.waitFor(`${row}.querySelector('.note-meta .badge').innerText === 'team rule'`);
    // A note that is no team rule has no such line.
    expect(
      await chrome.evaluate<boolean>(
        `[...document.querySelectorAll('main article.note')].find((a) => a.innerText.includes(${JSON.stringify(NOTE)}))?.querySelector('.note-use') === null`,
      ),
    ).toBe(true);
    expect(await look('rule-row', knowledge, summed)).toEqual([]);
    // The handbook: Alice's rule, before the server has sums for it.
    const handbook = both(
      h1('Team handbook'),
      `[...document.querySelectorAll('main .handbook-notes li')].some((li) => li.innerText.includes(${JSON.stringify(HANDBOOK)}) && li.querySelector('.note-use')?.innerText === 'Reached 2 · Cited 0 on this computer')`,
    );
    await open('#/memories/handbook', handbook);
    expect(await look('handbook-use', '#/memories/handbook', handbook)).toEqual([]);
    expect(chrome.errors).toEqual([]);
  }, 90_000);

  it("a shared project's Settings say where it syncs and open its cloud page", async () => {
    const hash = `#/p/${encodeURIComponent(scope)}/settings`;
    const page = has('main a.button[target="_blank"]');
    await open(hash, page);
    expect(await chrome.evaluate<boolean>(says('Shared with Acme'))).toBe(true);
    expect(await attrs('main a.button[target="_blank"]', 'href')).toEqual([
      `${server.base}/app#/p/${encodeURIComponent(remote)}`,
    ]);
    expect(await texts('main a.button[target="_blank"]')).toEqual(['Open its cloud page']);
    expect(await look('project-settings', hash, page)).toEqual([]);
    expect(chrome.errors).toEqual([]);
  }, 90_000);

  it('merging a project of hers into one of the team asks with the list of what the team gets (0.35.7)', async () => {
    // Her fork of the repository, in her private workspace. It has the same name, so MyPi offers to merge the two.
    const fork = await gitRepo(join(dir.path, 'fork', 'api'), { 'README.md': '# my fork\n' });
    git(fork, 'remote', 'add', 'origin', 'git@github.com:alice/api.git');
    const notes = ['The parser drops the last line', 'Staging runs on port 4310'];
    for (const note of notes) await mypi(env, fork, 'remember', '--project', note);
    const mine = () =>
      [...server.fake.projects.values()].find((p) => p.remote === 'github.com/alice/api');
    await until(() => !!mine());
    const offered = `[...document.querySelectorAll('main .notice button')].some((b) => b.innerText === 'Merge into api · api')`;
    await open('#/p', both(h1('Projects'), offered));
    await press('Merge into api · api');
    const asked = `[...document.querySelectorAll('main .notice li')].length === 2`;
    await chrome.waitFor(asked);
    expect((await texts('main .notice li')).sort()).toEqual([...notes].sort());
    expect(await chrome.evaluate<boolean>(says('Acme gets these 2 notes:'))).toBe(true);
    expect(await texts('main .notice button')).toEqual(['Merge and share with Acme', 'Cancel']);
    if (SHOTS)
      for (const size of SIZES) {
        await chrome.resize(size);
        await writeFile(
          join(SHOTS, `team-merge-asks-light-${size.width}.png`),
          await chrome.screenshot(true),
        );
      }
    await chrome.resize(SIZES[0]!);
    // One more note since she read them: nothing goes, and it says so.
    await mypi(env, fork, 'remember', '--project', 'The export runs at night');
    await press('Merge and share with Acme');
    await chrome.waitFor(says('There are other notes to share by now'));
    expect(mine()).toMatchObject({ personal: true });
    // The new list is there by itself. Now she has read it.
    await chrome.waitFor(`[...document.querySelectorAll('main .notice li')].length === 3`);
    await press('Merge and share with Acme');
    await until(() => !!mine()?.mergedInto);
    await chrome.waitFor(`!(${offered})`);
    // All three, though some had not reached the server before the merge.
    const theirs = () =>
      [...server.fake.records.values()]
        .filter((r) => r.project === remote && !r.deleted)
        .map((r) => String(r.data.text));
    const all = [...notes, 'The export runs at night'];
    await until(() => all.every((text) => theirs().includes(text)));
    // The one refusal, and nothing else.
    expect(chrome.errors.map((e) => e.replace(/.* /, '').replace(/^http:..[^/]*/, ''))).toEqual([
      '/api/team/merge',
    ]);
  }, 90_000);
});
