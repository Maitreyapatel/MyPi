// People, threads and Your MyPi in a browser the person paired (0.35): the same pages through MyPi Cloud,
// without what only the person at the computer may do. There, who gets what is text, with where to
// change it. Reading a draft, sending it and editing the page's text work; a browser that may only look
// gets no button at all.
// MYPI_UI_SHOTS=DIR also saves each look as DIR/paired-<page>-<scheme>-<width>.png.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { pairedPage } from '../helpers/paired-page.js';
import { peopleStates } from '../helpers/people-pages.js';
import { tempDir } from '../helpers/tmp.js';

const ready = !!chromePath();
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
let dir: Awaited<ReturnType<typeof tempDir>>;
let paired: Awaited<ReturnType<typeof pairedPage>>;
let chrome: Chrome;

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-paired-');
  paired = await pairedPage(dir.path);
  chrome = await openChrome({ width: 1280, height: 800, scheme: 'light' });
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await paired?.close();
  await dir?.cleanup();
});
const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
const texts = (selector: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText.trim())`,
  );
/** Open one of the states of tests/helpers/people-pages.ts as this browser gets it. */
async function open(name: string, mode: 'view' | 'full', waitFor?: string) {
  const state = peopleStates().find((s) => s.name === name)!;
  paired.set(mode, { 'chat/list': { chats: [] }, ...state.answers });
  await chrome.goto('about:blank');
  await chrome.goto(`${paired.base}/${state.hash}`);
  await chrome.waitFor(says(waitFor ?? state.says));
  await chrome.waitFor(`document.fonts.status === 'loaded'`);
}
async function look(name: string) {
  for (const [width, scheme] of [
    [1280, 'light'],
    [1280, 'dark'],
    [390, 'light'],
  ] as const) {
    const size = { width, height: width === 390 ? 844 : 800, mobile: width === 390 };
    await chrome.resize(size);
    await chrome.setScheme(scheme);
    // Ask MyPi covers the page of a phone while it is open.
    if (size.mobile)
      await chrome.evaluate(`document.querySelector('.rail [title="Close"]')?.click()`);
    await new Promise((r) => setTimeout(r, 200));
    expect(
      await chrome.evaluate<number>(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth',
      ),
      `${name} at ${width}`,
    ).toBe(0);
    if (!SHOTS) continue;
    const height = await chrome.evaluate<number>('document.documentElement.scrollHeight');
    await chrome.resize({ ...size, height: Math.max(height, size.height) });
    await writeFile(
      join(SHOTS, `paired-${name}-${scheme}-${width}.png`),
      await chrome.screenshot(true),
    );
  }
  await chrome.resize({ width: 1280, height: 800 });
  await chrome.setScheme('light');
}

describe.skipIf(!ready)('a paired browser', () => {
  it('reads who gets what as text, with where to change it, and has no control for it', async () => {
    await open('your-mypi-team', 'full', 'Acme: on');
    expect(await texts('main .switch-text li')).toEqual([
      'Answer questions: yes',
      'Look in my code: yes',
      'Take on work: yes',
    ]);
    expect(await chrome.evaluate(says('Change this at your computer (desk)'))).toBe(true);
    expect(await texts('main input, main select')).toEqual([]);
    await look('your-mypi-team');
    await open('your-mypi-projects', 'full');
    expect(await chrome.evaluate(says('Change this at your computer (desk)'))).toBe(true);
    expect(await texts('main .use-text')).toEqual([
      'Anyone in the team',
      'Its people',
      'Ask me first',
      'Ask me first',
    ]);
    expect(await texts('main :is(input, select, button)')).toEqual([]);
    await look('your-mypi-projects');
    // Nothing of class `never` was even asked for.
    expect(paired.asked.map((a) => a.route)).not.toContain('team/agent/allow');
  }, 60_000);

  it('edits the page about you, and reads and sends a draft', async () => {
    await open('your-mypi', 'full');
    expect(await texts('main .my-page button')).toEqual(['Save', 'Write a first draft for me']);
    await open('draft', 'full');
    expect(await texts('main .draft-actions button')).toEqual(['Send to Ann', 'Drop']);
    await look('draft');
  }, 60_000);

  it('reads what you may want to add after an answer, and sends or drops it, as any draft', async () => {
    await open('draft-second-look', 'full');
    expect(await texts('main .draft-actions button')).toEqual(['Send to Ann', 'Drop']);
    expect((await texts('main .draft-used .badge'))[0]).toBe('private');
    await look('draft-second-look');
    await open('today-threads', 'full', 'You may want to add something.');
    const item = (await texts('main .need')).find((t) => t.startsWith('After an answer'))!;
    for (const button of ['Drop', 'Open']) expect(item.split(/\s+/)).toContain(button);
    await look('today-second-look');
  }, 60_000);

  it('reads the plan of a request, and has no way to start, change or decline it', async () => {
    for (const mode of ['full', 'view'] as const) {
      await open('request-plan-asks', mode);
      expect(await texts('main .plan button')).toEqual(['Copy']);
      expect(await texts('main .plan .copy-line code')).toEqual(['mypi team start th_example0']);
      // All of it is text, the command and the test whole; what may be ticked is there to read.
      expect(await texts('main .plan textarea')).toEqual([]);
      expect(await texts('main .plan .plan-command')).toContain('node --test test/uploads.test.js');
      expect(
        await chrome.evaluate(
          `[...document.querySelectorAll('main .plan input')].every((f) => f.disabled)`,
        ),
      ).toBe(true);
      await look(`request-plan-${mode}`);
      await open('request-no-plan', mode);
      expect(await texts('main .plan-none :is(button, select)')).toEqual(
        mode === 'full' ? ['Answer instead'] : [],
      );
    }
    for (const { route } of paired.asked) expect(route).not.toMatch(/start|decline|plan\//);
  }, 60_000);

  it('opens no pull request: it reads the command for it, and where one is', async () => {
    await open('request-checked', 'full');
    expect(await texts('main .request-run :is(button, a)')).toEqual([
      'Copy',
      'See the result',
      'Answer instead',
    ]);
    expect(await texts('main .request-run .copy-line code')).toEqual([
      'mypi research pr request-4f1c9a',
    ]);
    await look('request-checked');
    await open('request-proposed', 'view');
    expect(await texts('main .said a')).toEqual(['github.com/acme/api #482']);
    expect(paired.asked.map((a) => a.route)).not.toContain('research/pr');
  }, 60_000);

  it('that may only look, reads the draft and has no button to send, drop or delete', async () => {
    await open('draft', 'view');
    expect(await chrome.evaluate('document.querySelector("main .draft textarea").readOnly')).toBe(
      true,
    );
    expect(await texts('main button')).toEqual([]);
    expect(await chrome.evaluate(says('This browser can read here. It cannot send.'))).toBe(true);
    await look('draft-view-only');
    // Also what it may want to add after an answer that went by itself.
    await open('draft-second-look', 'view');
    expect(await chrome.evaluate(says('You may want to add:'))).toBe(true);
    expect(await texts('main button')).toEqual([]);
    await open('today-threads', 'view');
    const item = (await texts('main .need')).find((t) => t.startsWith('After an answer'))!;
    expect(item.split(/\s+/)).toContain('Open');
    expect(item).not.toContain('Drop');
    await open('person', 'view');
    expect(await texts('main button')).toEqual([]);
    expect(await chrome.evaluate(says('This browser can read here. It cannot ask.'))).toBe(true);
    await open('your-mypi', 'view');
    expect(await texts('main button')).toEqual([]);
    expect(await chrome.evaluate('document.querySelector("main textarea").readOnly')).toBe(true);
  }, 60_000);
});
