// A team's board in a real browser (0.36, tests/e2e/board*.test.ts): a real background service of Ann's, signed in to the
// stand-in server, and Ben, who does his part by calls of his own. Each file gets all of it anew.
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActBody, GoalBody, GoalDetail } from '@mypi/shared';
import { api, standInBackend } from './backend.js';
import { chromePath, openChrome, type Chrome } from './chrome.js';
import { mypi, ROOT, testEnv, type Env } from './cli.js';
import { git, gitRepo, tempDir } from './tmp.js';
import { uiLink } from './web.js';

export const ready = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
export let dir: Awaited<ReturnType<typeof tempDir>>;
export let server: Awaited<ReturnType<typeof standInBackend>>;
export let env: Env;
export let repo: string;
export let chrome: Chrome;
export let link: Awaited<ReturnType<typeof uiLink>>;
export let ann: { id: string; token: string };
export let ben: { id: string; token: string };
/** The shared project's id on the server. */
export let project: string;

export const j = (value: unknown) => JSON.stringify(value);
export const has = (selector: string) => `!!document.querySelector(${j(selector)})`;
export const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${j(text)})`;
export const texts = (selector: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${j(selector)})].map((el) => el.innerText.trim())`,
  );
/** Wait for what the server has, which another program is about to write. */
export const until = async <T>(
  what: string,
  read: () => T | undefined | false | null,
): Promise<T> => {
  for (const end = Date.now() + 15_000; Date.now() < end; ) {
    const value = read();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
};
export const goals = () => [...server.fake.goals.goals.values()];
/** The goal on the server, once it is as `is` says. */
export const goalIs = (
  text: string,
  is: (goal: ReturnType<typeof goals>[number]) => boolean = () => true,
) => until(`“${text}”`, () => goals().find((goal) => goal.text === text && is(goal)));
/** Press a button by its words, once it is there and may be pressed. */
export async function press(words: string, within = 'main') {
  const button = `[...document.querySelectorAll(${j(within)} + ' :is(button, a)')].find((b) => b.innerText.trim() === ${j(words)} && !b.disabled)`;
  await chrome.waitFor(`!!${button}`);
  await chrome.evaluate(`${button}.click()`);
}
export const type = (selector: string, text: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${j(selector)});
    Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${j(text)});
    field.dispatchEvent(new Event(field.localName === 'select' ? 'change' : 'input', { bubbles: true }));
  })()`);
/** A field by the words of its label. */
export const field = (label: string) =>
  `[...document.querySelectorAll('main label')].find((l) => l.innerText.trim().startsWith(${j(label)}))`;
export const fill = (label: string, text: string) =>
  chrome.evaluate(`(() => {
    const field = ${field(label)}.querySelector('input, select');
    Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${j(text)});
    field.dispatchEvent(new Event(field.localName === 'select' ? 'change' : 'input', { bubbles: true }));
  })()`);
/** Open an address afresh: a full load, with nothing kept from the page before. */
export async function open(hash: string, shows: string) {
  await chrome.evaluate(
    '(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} })()',
  );
  await chrome.goto('about:blank');
  await chrome.goto(`${link.base}/${hash}`);
  await chrome.waitFor(shows);
}
export const steps = () => texts('main .board-steps [aria-current="step"]');
export const isAt = (step: string) =>
  chrome.waitFor(
    `document.querySelector('main .board-steps [aria-current="step"]')?.innerText === ${j(step)}`,
  );
/** Ben does something with his own computer. */
export const byBen = {
  add: async (text: string, more: Partial<GoalBody> = {}) =>
    (
      await api<GoalDetail>(server.base, ben.token, 'POST', `projects/${project}/goals`, {
        id: `g_ben${text.replace(/\W/g, '').padEnd(20, '0')}`,
        text,
        check: { kind: 'command', command: 'pnpm test imports' },
        ...more,
      })
    ).body,
  act: (goal: string, body: ActBody) =>
    api<GoalDetail>(server.base, ben.token, 'POST', `goals/${goal}/act`, body),
  told: (goal: string, body: object) =>
    api<GoalDetail>(server.base, ben.token, 'PUT', `goals/${goal}/told`, body),
};

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-board-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  ann = server.fake.addPerson('Ann', 'ann@example.com');
  ben = server.fake.addPerson('Ben', 'ben@example.com');
  env = testEnv(join(dir.path, 'ann'), {
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'ann', 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  server.fake.nextSignIn = ann.id;
  await mypi(env, repo, 'login', server.base);
  await mypi(env, repo, 'remember', '--project', 'Deploys go out with make deploy');
  const shared = () =>
    [...server.fake.projects.values()].find((p) => p.remote === 'github.com/acme/api');
  await until('the project', shared);
  await mypi(env, repo, 'team', 'create', 'Acme');
  await mypi(env, repo, 'team', 'share', '--team', 'acme', '--yes');
  project = shared()!.id;
  server.fake.joinTeam(String(shared()!.team), ben.id);
  link = await uiLink(env, repo);
  chrome = await openChrome({ width: 1280, height: 900, scheme: 'light' });
  await chrome.goto(link.url);
  await chrome.waitFor(has('main .today'));
}, 90_000);
afterAll(async () => {
  await chrome?.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server?.close();
  await dir?.cleanup();
}, 60_000);
beforeEach(async () => {
  if (!ready) return;
  await chrome.answer({});
  chrome.asked.length = 0;
  chrome.errors.length = 0;
});
