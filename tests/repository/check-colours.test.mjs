import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bare, problemsIn, tokensIn } from '../../scripts/check-colours.mjs';

const script = fileURLToPath(new URL('../../scripts/check-colours.mjs', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));
const tokens = tokensIn(`
  /* --gone: not a token, only a comment */
  :root {
    --ink: light-dark(#171c19, #edefe8);
    --surface: light-dark(#f6f7f3, #141a17);
    --s-1: #5f8f1f;
    --s-2: #2f7fc0;
  }
`);
const problems = (file, text) => problemsIn(file, text, tokens).map((found) => found.problem);

test('the tokens file gives its tokens, not what its comments name', () => {
  assert.deepEqual([...tokens], ['--ink', '--surface', '--s-1', '--s-2']);
});

test('a colour typed in a stylesheet fails, in each way to type one', () => {
  const css = `
    .a { color: #abc; }
    .b { background: rgb(23 28 25 / 0.12); }
    .c { border-color: hsl(120deg 50% 50%); }
    .d { color: oklch(0.7 0.1 140); }
    .e { color: white; }
    .f { fill: rgba(var(--x), 0.5); }
  `;
  const found = problemsIn('a.css', css, tokens);
  assert.deepEqual(
    found.map((p) => p.line),
    [2, 3, 4, 5, 6, 7, 7],
  );
  assert.match(found[0].problem, /the colour #abc is typed here/);
  assert.match(found[1].problem, /the colour rgb\(…\) is typed here/);
  assert.match(found[4].problem, /the colour white is typed here/);
  assert.match(found[6].problem, /var\(--x\) is not a token/);
});

test('what is not a colour passes', () => {
  const css = `
    /* was #141a17, then rgb(20 26 23) */
    #add:hover, .white, a[href='#fff'] { white-space: nowrap; color: var(--ink); }
    .mix { border-color: color-mix(in srgb, currentColor 35%, transparent); }
    .from { color: rgb(from var(--ink) r g b / 50%); }
    .math { width: calc(tan(45deg) * 1rem); background: none; fill: transparent; }
    @media (max-width: 760px) { .top nav { color: var(--surface); } }
  `;
  assert.deepEqual(problems('a.css', css), []);
  const tsx = `
    // Fixed in #1234: the bars had no colour.
    const href = '#/help/install#fff-and-more';
    const tone = { color: \`var(--s-\${(i % 8) + 1})\` };
    const other = 'var(--s-' + n + ')';
    const entity = '&#160;';
    const shade = color(theme) + lab(alpha);
  `;
  assert.deepEqual(problems('a.tsx', tsx), []);
});

test('a colour typed in a script or a page fails', () => {
  assert.equal(problems('a.tsx', `<circle fill="#c9f25c" />`).length, 1);
  assert.equal(problems('a.ts', 'const c = `rgb(${r} ${g} ${b})`;').length, 1);
  assert.equal(problems('logo.svg', '<circle fill="#c9f25c"/>').length, 1);
  assert.equal(problems('a.html', '<body style="background: #fff">').length, 1);
});

test('a token the tokens file does not define fails, with or without a fallback', () => {
  assert.match(problems('a.css', '.a { color: var(--ink2); }')[0], /var\(--ink2\) is not a token/);
  assert.match(
    problems('a.css', '.a { font-family: var(--mono, monospace); }')[0],
    /var\(--mono\) is not a token/,
  );
  // A name finished at run time needs some token that starts with it.
  assert.match(problems('a.tsx', 'const c = `var(--t-${n})`;')[0], /var\(--t-…\) is not a token/);
});

test('the tokens file, a favicon and the theme-color metas may hold colours', () => {
  const file = ':root { --ink: #171c19; --same: var(--ink); --bad: var(--nope); }';
  const found = problemsIn('tokens.css', file, tokensIn(file), { isTokens: true });
  assert.deepEqual(
    found.map((p) => p.problem),
    ['var(--nope) is not a token of the tokens file. Is it misspelt?'],
  );
  assert.deepEqual(problems('theme/favicon.svg', '<circle fill="#c9f25c"/>'), []);
  const html = `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141a17" />
    <meta name="color-scheme" content="light dark" />`;
  assert.deepEqual(problems('index.html', html), []);
  assert.equal(problems('index.html', `${html}<meta name="x" content="#141a17" />`).length, 1);
});

test('comments go, and the lines keep their numbers', () => {
  const text = 'a /* one\ntwo */ b // three\nc';
  assert.equal(bare(text, '.ts'), `a ${' '.repeat(6)}\n${' '.repeat(6)} b ${' '.repeat(8)}\nc`);
  assert.equal(bare("'http://x' // y", '.ts'), "'http://x'     ");
});

test('from the command line: this repository passes, a typed colour exits 1 with its place', () => {
  const out = execFileSync(
    process.execPath,
    [
      script,
      '--tokens',
      'apps/web/src/theme/tokens.css',
      '--root',
      'apps/web/src',
      'apps/web/index.html',
      'apps/web/public',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.match(out, /^Colours come from apps\/web\/src\/theme\/tokens\.css: \d+ files checked\./);
  const dir = mkdtempSync(join(tmpdir(), 'mypi-colours-'));
  try {
    const file = (name, text) => {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    };
    file('theme/tokens.css', ':root { --ink: #171c19; }');
    file('src/a.css', '.a { color: var(--ink); }\n.b { color: #171c19; }\n');
    file('src/node_modules/x/b.css', '.c { color: #fff; }');
    file('src/notes.md', 'A colour in a guide, #fff, is not read.');
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });
    const failed = run('--tokens', 'theme/tokens.css', '--root', 'src', 'theme');
    assert.equal(failed.status, 1);
    assert.equal(
      failed.stderr,
      'src/a.css:2: the colour #171c19 is typed here. Use a token: var(--…).\n',
    );
    assert.equal(run('--tokens', 'theme/tokens.css').status, 2);
    assert.equal(run('--tokens', 'theme/tokens.css', '--root', 'nowhere').status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
