// The theme: the script that applies a chosen one before the first paint, and the module that
// changes it. Both without a browser; tests/e2e/pages.test.ts has them in a real one.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ROOT } from '../helpers/cli.js';

const WEB = join(ROOT, 'apps', 'web');
const ASSETS = join(WEB, 'public', 'assets');
/**
 * Every file of `public/assets`, with the sha256 of its content. A server may tell browsers to
 * keep a file from `/assets/` for a year, so a file there never changes under its name.
 * To change one: save it under the next name (theme.v2.js), name that in `index.html`, and put
 * the new name and hash here. The old line goes with the old file.
 */
const PINNED: Record<string, string> = {
  'theme.v1.js': '81102a81ebdc275b9ddf03749debc9c71602c552d4c71b87c9d2799fd118e7fe',
};
const page = readFileSync(join(WEB, 'index.html'), 'utf8');
const script = /<script src="\/assets\/(theme\.v\d+\.js)"><\/script>/.exec(page);

test('a file under public/assets carries a version in its name and never changes under it', () => {
  const files = readdirSync(ASSETS).sort();
  expect(files, 'new file: pin its hash in PINNED').toEqual(Object.keys(PINNED).sort());
  for (const file of files) {
    expect(file).toMatch(/\.v\d+\.[a-z0-9]+$/);
    const hash = createHash('sha256')
      .update(readFileSync(join(ASSETS, file)))
      .digest('hex');
    expect(hash, `${file} changed: save it under a new name and pin that`).toBe(PINNED[file]);
  }
});

test('the page names the theme script before its stylesheet and its own script, not inline', () => {
  expect(script, 'index.html has no <script src="/assets/theme.vN.js"></script>').not.toBeNull();
  expect(Object.keys(PINNED)).toContain(script![1]);
  // The build puts the stylesheet at the end of <head>; the page's own script is a module.
  expect(script!.index).toBeLessThan(page.indexOf('</head>'));
  expect(script!.index).toBeLessThan(page.indexOf('<script type="module"'));
  // The service's policy is `script-src 'self'`: a script with a body would not run.
  expect(page).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
});

test("the page's theme-color metas are the page colour of each theme", () => {
  const tokens = readFileSync(join(WEB, 'src', 'theme', 'tokens.css'), 'utf8');
  const [, light, dark] = /--surface: light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/.exec(tokens)!;
  const meta = (scheme: string) =>
    new RegExp(
      `<meta name="theme-color" media="\\(prefers-color-scheme: ${scheme}\\)" content="(#[0-9a-f]{6})" />`,
    ).exec(page)?.[1];
  expect([meta('light'), meta('dark')]).toEqual([light, dark]);
  expect(page).toContain('<meta name="color-scheme" content="light dark" />');
});

/** Run the theme script as a browser would, with what is stored (or a storage that throws). */
function runScript(stored: string | null | Error) {
  const root = { dataset: {} as Record<string, string> };
  runInNewContext(readFileSync(join(ASSETS, script![1]!), 'utf8'), {
    document: { documentElement: root },
    localStorage: {
      getItem(key: string) {
        if (stored instanceof Error) throw stored;
        return key === 'mypi.theme' ? stored : null;
      },
    },
  });
  return root.dataset.theme;
}
test('the script puts a chosen theme on <html>, and nothing else', () => {
  expect(runScript('dark')).toBe('dark');
  expect(runScript('light')).toBe('light');
  // No choice, Auto, or anything it does not know: the system decides.
  for (const stored of [null, 'auto', '', 'blue', 'Dark'])
    expect(runScript(stored)).toBeUndefined();
  // A browser that refuses storage throws on reading it.
  expect(runScript(new Error('SecurityError'))).toBeUndefined();
});

/** A page as far as theme.ts reads it: storage, <html>, the two metas, the body's colour. */
function fakePage(options: { stored?: string; storage?: 'closed' } = {}) {
  const store = new Map<string, string>(options.stored ? [['mypi.theme', options.stored]] : []);
  const closed = () => {
    throw new Error('SecurityError');
  };
  const root = { dataset: {} as Record<string, string | undefined> };
  const metas = ['#f6f7f3', '#141a17'].map((content) => ({
    content,
    dataset: {} as Record<string, string>,
  }));
  const listeners: ((event: { key: string | null }) => void)[] = [];
  vi.stubGlobal(
    'localStorage',
    options.storage === 'closed'
      ? { getItem: closed, setItem: closed, removeItem: closed }
      : {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => void store.set(key, value),
          removeItem: (key: string) => void store.delete(key),
        },
  );
  vi.stubGlobal('document', {
    documentElement: root,
    body: {},
    querySelectorAll: (selector: string) => (selector.includes('theme-color') ? metas : []),
  });
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event: { key: string | null }) => void) =>
      type === 'storage' && listeners.push(listener),
  });
  // What the stylesheet would give the body under the theme on <html> (a light system).
  vi.stubGlobal('getComputedStyle', () => ({
    backgroundColor: root.dataset.theme === 'dark' ? 'rgb(20, 26, 23)' : 'rgb(246, 247, 243)',
  }));
  return {
    store,
    root,
    bars: () => metas.map((meta) => meta.content),
    /** Another tab changed the storage. */
    otherTab(key: string | null, value?: string) {
      if (key && value) store.set(key, value);
      else if (key) store.delete(key);
      for (const listener of listeners) listener({ key });
    },
  };
}
const load = () => import('../../apps/web/src/theme/theme.js');
beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

test('no choice is Auto, a stored choice is read, anything else is Auto', async () => {
  fakePage();
  expect((await load()).getTheme()).toBe('auto');
  vi.resetModules();
  fakePage({ stored: 'dark' });
  expect((await load()).getTheme()).toBe('dark');
  vi.resetModules();
  fakePage({ stored: 'blue' });
  expect((await load()).getTheme()).toBe('auto');
});

test('choosing a theme stores it, marks <html> and colours the bars; Auto undoes all three', async () => {
  const at = fakePage();
  const theme = await load();
  const heard: string[] = [];
  const stop = theme.onTheme(() => heard.push(theme.getTheme()));
  expect([at.root.dataset.theme, at.bars()]).toEqual([undefined, ['#f6f7f3', '#141a17']]);
  theme.setTheme('dark');
  expect(at.store.get('mypi.theme')).toBe('dark');
  expect([at.root.dataset.theme, at.bars()]).toEqual([
    'dark',
    ['rgb(20, 26, 23)', 'rgb(20, 26, 23)'],
  ]);
  theme.setTheme('light');
  expect([at.root.dataset.theme, at.bars()]).toEqual([
    'light',
    ['rgb(246, 247, 243)', 'rgb(246, 247, 243)'],
  ]);
  theme.setTheme('auto');
  expect(at.store.has('mypi.theme')).toBe(false);
  expect('theme' in at.root.dataset).toBe(false);
  expect(at.bars()).toEqual(['#f6f7f3', '#141a17']);
  expect(heard).toEqual(['dark', 'light', 'auto']);
  stop();
  theme.setTheme('dark');
  expect(heard).toHaveLength(3);
});

test('a page that starts with a stored choice colours the bars, and follows another tab', async () => {
  const at = fakePage({ stored: 'dark' });
  const theme = await load();
  // The script has already put the theme on <html> by now.
  at.root.dataset.theme = 'dark';
  theme.watchTheme();
  theme.watchTheme();
  expect(at.bars()).toEqual(['rgb(20, 26, 23)', 'rgb(20, 26, 23)']);
  const heard: string[] = [];
  theme.onTheme(() => heard.push(theme.getTheme()));
  at.otherTab('mypi.theme', 'light');
  expect([theme.getTheme(), at.root.dataset.theme]).toEqual(['light', 'light']);
  // Another key is not ours; a cleared storage (key null) is.
  at.otherTab('mypi.rail', 'open');
  expect(heard).toEqual(['light']);
  at.store.delete('mypi.theme');
  at.otherTab(null);
  expect([theme.getTheme(), 'theme' in at.root.dataset]).toEqual(['auto', false]);
  expect(heard).toEqual(['light', 'auto']);
});

test('without storage a choice still holds for the page', async () => {
  const at = fakePage({ storage: 'closed' });
  const theme = await load();
  expect(theme.getTheme()).toBe('auto');
  theme.setTheme('dark');
  expect([theme.getTheme(), at.root.dataset.theme]).toEqual(['dark', 'dark']);
});
