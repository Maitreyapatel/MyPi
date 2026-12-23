// A request for work, all the way (0.35, STEP3 A9), with two real background services, a browser each, a
// stand-in server and a stand-in model behind Pi: Ann asks from Ben's page. He reads the plan, adds a
// condition, and presses Start. The real worker does the work in a sandbox where there is one, and both
// read how it ends. Then the same from his terminal, with his MyPi stopped in the middle.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { bwrapAvailable } from '@mypi/research';
import type { RequestView, TaskView, ThreadItem, ThreadPage } from '@mypi/shared';
import { requestName } from '../../apps/mypi/src/daemon/work-plan.js';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { MYPI, mypi, ROOT, type Env } from '../helpers/cli.js';
import { messageText } from '../helpers/fake-openai.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';
import { git } from '../helpers/tmp.js';
import { service, twoServices, type TwoServices } from '../helpers/two-services.js';
import { uiLink } from '../helpers/web.js';

const ready = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const CONDITION = 'Leave the old name in a comment, for BRINDLEMOOR.';
let two: TwoServices;
let ann: { env: Env; chrome: Chrome };
let ben: { env: Env; chrome: Chrome };
let terminal: Terminal | undefined;

type Person = typeof ann;
const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
const go = (who: Person, hash: string) =>
  who.chrome.evaluate(`location.hash = ${JSON.stringify(hash)}`);
const type = (who: Person, selector: string, text: string) =>
  who.chrome.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
const press = async (who: Person, words: string, within = 'main') => {
  const button = `[...document.querySelectorAll(${JSON.stringify(`${within} :is(button, a, label)`)})].find((b) => b.innerText.trim().startsWith(${JSON.stringify(words)}) && !b.disabled)`;
  await who.chrome.waitFor(`!!${button}`, 60_000);
  await who.chrome.evaluate(`${button}.click()`);
};
const shot = async (who: Person, name: string) => {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `journey-${name}.png`), await who.chrome.screenshot(true));
};
async function until<T>(
  what: string,
  ask: () => Promise<T | false | undefined | null>,
  ms = 60_000,
) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const found = await ask();
    if (found) return found;
  }
  throw new Error(`It did not happen: ${what}`);
}
const request = async () => {
  const { threads } = await service<{ threads: ThreadItem[] }>(two.ben, '/threads/list', {
    all: true,
  });
  return threads.filter((t) => t.kind === 'work');
};
const plan = (id: string) => service<RequestView>(two.ben, '/threads/plan', { id });
const planned = (id: string) =>
  until('the plan', async () => {
    const view = await plan(id).catch(() => null);
    return view?.state === 'ready' && view;
  });
const stateFor = async (env: Env, id: string) =>
  (await service<ThreadPage>(env, '/threads/get', { id })).state;
const run = async (id: string) =>
  (await service<{ tasks: TaskView[] }>(two.ben, '/research/list')).tasks.find(
    (t) => t.request === id,
  );

beforeAll(async () => {
  if (!ready) return;
  two = await twoServices('mypi-work-', '', () => null, {
    files: {
      'src/orders.js': "exports.field = () => 'status';\n",
      'test/orders.test.js': "if (!require('../src/orders.js').field()) process.exit(1);\n",
      'package.json': '{ "scripts": { "test": "node test/orders.test.js" } }\n',
      'package-lock.json': '{}\n',
    },
    plan: (request) => {
      const { folder } = JSON.parse(
        messageText(request.messages.find((m) => m.role === 'user')!.content),
      ) as { folder: string };
      return {
        goal: 'The orders module names its field state in place of status.',
        check: {
          test: {
            path: 'state.test.js',
            text: "const { field } = require('../../../src/orders.js');\nif (field() !== 'state') throw new Error(`it is ${field()}`);\n",
            command: `node ${folder}/state.test.js`,
          },
        },
        files: ['src/**', 'test/**'],
        why: 'It is set in one place.',
        unsure: '',
      };
    },
    work: () => [
      {
        name: 'write',
        arguments: { path: 'src/orders.js', content: "exports.field = () => 'state';\n" },
      },
      {
        name: 'submit_experiment',
        arguments: { hypothesis: 'Name the field state', summary: 'Done' },
      },
    ],
  });
  const person = async (env: Env, repo: string): Promise<Person> => {
    const link = await uiLink(env, repo);
    const chrome = await openChrome({ width: 1280, height: 900, scheme: 'light' });
    await chrome.goto(link.url);
    await chrome.waitFor(`!!document.querySelector('main h1')`);
    return { env, chrome };
  };
  ann = await person(two.ann, two.repos.ann);
  ben = await person(two.ben, two.repos.ben);
}, 240_000);
afterAll(async () => {
  terminal?.close();
  await ann?.chrome.close();
  await ben?.chrome.close();
  await two?.close();
}, 60_000);

describe.skipIf(!ready)('Ann requests work from Ben', () => {
  let id = '';
  it('Ben reads the plan and changes it; Start is off until it is saved', async () => {
    await go(ann, `#/people/${two.ids.ben}`);
    await ann.chrome.waitFor(`!!document.querySelector('main .ask-box textarea')`);
    await type(ann, '.ask-box textarea', 'Please call the field state. ASKERMARK waits for it.');
    await press(ann, 'Request work', 'main .ask-box');
    await ann.chrome.waitFor(says("I've passed this to Ben Ode."));
    id = (await until('the request', async () => (await request())[0])).id;
    await planned(id);
    // Today says that there is one, and does not start it.
    await go(ben, '#/');
    await ben.chrome.waitFor(says('Ann requests work: Please call the field state.'));
    await ben.chrome.waitFor(says('Your MyPi wrote a plan.'));
    const item = await ben.chrome.evaluate<string>(
      `[...document.querySelectorAll('main .need')].find((n) => n.innerText.includes('requests work')).innerText`,
    );
    expect(item).toContain('Open');
    expect(item).not.toMatch(/Start|Send/);
    await go(ben, `#/threads/${id}`);
    await ben.chrome.waitFor(
      says(bwrapAvailable() ? 'It fails today, as it should.' : 'It is tried when'),
    );
    expect(await ann.chrome.evaluate<string>('document.body.innerText')).not.toMatch(/plan\b/i);
    await type(ben, 'main .plan .plan-part:has([placeholder]) textarea', CONDITION);
    await ben.chrome.waitFor(says('Save your changes first.'));
    // What he typed stays while he looks at another page.
    await go(ben, '#/people');
    await ben.chrome.waitFor(says('Open threads'));
    await go(ben, `#/threads/${id}`);
    await ben.chrome.waitFor(says('Save your changes first.'));
    await shot(ben, 'plan-changed');
    await press(ben, 'Save', 'main .plan');
    await ben.chrome.waitFor(`!${says('Save your changes first.')}`);
    await until('that it is saved', async () => (await plan(id)).plan?.condition === CONDITION);
    await until('its trial', async () => (await plan(id)).plan?.trial);
    expect(await run(id)).toBeUndefined();
  }, 120_000);

  it('Start: a run in a copy, and both read how it goes; nothing of the condition gets out', async () => {
    if (!bwrapAvailable()) await press(ben, 'Run it all the same', 'main .plan');
    await press(ben, 'Start', 'main .plan');
    await ann.chrome.waitFor(says("Ben Ode's MyPi is working on it."), 60_000);
    const task = await until('the run', () => run(id));
    expect(task).toMatchObject({ askedBy: 'Ann', name: requestName(id), kind: 'build' });
    await ann.chrome.waitFor(says('The work is done. Ben Ode looks at it now.'), 120_000);
    await ben.chrome.waitFor(says('The check passed 3 of 3 times.'));
    await shot(ben, 'checked');
    await shot(ann, 'asker-checked');
    const done = (await run(id))!;
    expect([done.state, done.kept]).toEqual(['done', 1]);
    const log = git(two.repos.ben, 'log', '-p', '--format=%B', `main..${done.branch}`);
    expect(log).toContain("+exports.field = () => 'state';");
    const { text } = await service<{ text: string }>(two.ben, '/research/report', {
      task: done.id,
    });
    for (const word of ['BRINDLEMOOR', 'ASKERMARK', '.mypi/'])
      expect(log.includes(word), word).toBe(false);
    for (const word of ['BRINDLEMOOR', 'ASKERMARK', 'Ann'])
      expect(text.includes(word), word).toBe(false);
    // His own folder is as it was.
    expect(git(two.repos.ben, 'status', '--porcelain')).toBe('');
    // The run's page, and the list, say for whom it is.
    await press(ben, 'See the result');
    await ben.chrome.waitFor(says('Asked for by Ann'));
    // What MyPi notes about a run before it starts has nothing to say here: its check is its own.
    const page = await ben.chrome.evaluate<string>(`document.querySelector('main').innerText`);
    expect(page).not.toMatch(/does not exist|read-only/);
    await shot(ben, 'run');
    await press(ben, 'Research runs', '.shell-places');
    await ben.chrome.waitFor(`document.querySelector('main h1')?.innerText === 'Research runs'`);
    await ben.chrome.waitFor(says('Asked for by Ann'));
    await shot(ben, 'runs');
  }, 240_000);

  it.skipIf(!haveTmux)(
    'from his terminal: it asks first; his MyPi stops and comes back, and all agree',
    async () => {
      const { id: other } = await service<{ id: string }>(two.ann, '/threads/request', {
        person: 'Ben',
        text: 'Call it state here too.',
      });
      await planned(other);
      const inTerminal = (...args: string[]) => {
        terminal?.close();
        terminal = openTerminal(
          'sh',
          ['-c', '"$@"; echo "exit=$?"; sleep 60', 'sh', MYPI, 'team', ...args],
          {
            cwd: two.repos.ben,
            env: two.ben,
            width: 110,
            height: 60,
          },
        );
        return terminal;
      };
      expect(await inTerminal('thread', other.slice(0, 11)).waitFor(/exit=\d/)).toContain(
        'Done when this passes: node .mypi/research/',
      );
      // An agent that runs the command is refused, whatever it adds.
      await expect(mypi(two.ben, two.repos.ben, 'team', 'start', other, '--yes')).rejects.toThrow(
        'Only you start work',
      );
      const no = inTerminal('start', other.slice(0, 11));
      await no.waitFor(bwrapAvailable() ? 'Start it? [y/N]' : 'Go on? [y/N]');
      no.line('n');
      await no.waitFor('Nothing started.');
      expect(await run(other)).toBeUndefined();
      const yes = inTerminal('start', other.slice(0, 11));
      if (!bwrapAvailable()) {
        await yes.waitFor('Go on? [y/N]');
        yes.line('y');
      }
      await yes.waitFor('Start it? [y/N]');
      yes.line('y');
      await yes.waitFor(/Started\. Ann reads/, 60_000);
      expect(await stateFor(two.ben, other)).toBe('working');
      // The service stops while the worker goes on by itself, and nobody tells Ann how it ended.
      await mypi(two.ben, two.repos.ben, 'daemon', 'stop');
      await sleep(8000);
      expect(await stateFor(two.ann, other)).toBe('working');
      // The next command starts it again.
      await mypi(two.ben, two.repos.ben, 'team', 'threads');
      await until(
        'that Ann hears of it',
        async () => (await stateFor(two.ann, other)) === 'checked',
        120_000,
      );
      expect((await run(other))!.state).toBe('done');
      expect((await request()).map((t) => t.state).sort()).toEqual(['checked', 'checked']);
    },
    240_000,
  );
});
