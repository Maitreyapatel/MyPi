#!/usr/bin/env node
// Colours live in one file. Every colour a page uses is a token of the tokens file, so a theme
// changes in one place and nothing is left behind in the other theme.
//
//   node scripts/check-colours.mjs --tokens FILE --root PATH...
//
// Fails on:
//   - a colour typed outside the tokens file: #hex, rgb(), hsl() and their kin, and a named
//     colour in a stylesheet. Allowed, because they cannot read a token: a favicon.svg, and the
//     theme-color metas of an HTML page;
//   - a var(--x) the tokens file does not define. A misspelt token fails silently in CSS: the
//     property falls back, and nobody is told.
// It reads .css, .ts, .tsx, .js, .mjs, .html and .svg files, without their comments.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const READ = new Set(['.css', '.ts', '.tsx', '.js', '.mjs', '.html', '.svg']);
const SKIP = new Set(['node_modules', 'dist', '.git', '.local']);
const HEX = /(?<![\w&#])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w-])/gi;
// A colour function with numbers in it. `rgb(from var(--ink) …)` derives a colour from a token,
// as color-mix() does, and is fine. A word before a bracket in a script is a call, not a colour.
const FUNCTION =
  /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*(?!from\b)(?:[-+.\d]|\$\{|var\(|calc\(|none\b|srgb|display-p3|rec2020|a98-rgb|prophoto-rgb|xyz)/gi;
// The named colours of CSS. `transparent` and `currentColor` are not in it: they are no palette.
const NAMES = `
  aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet
  brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan
  darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
  darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue
  darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey
  dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray
  green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush
  lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray
  lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine
  mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy
  oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise
  palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red
  rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue
  slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise
  violet wheat white whitesmoke yellow yellowgreen
`;
const NAMED = new RegExp(`(?<![\\w-])(?:${NAMES.trim().split(/\s+/).join('|')})(?![\\w(-])`, 'gi');
const USE = /var\(\s*(--[\w-]*)(\$\{)?/g;

/** Every file to read under a path (a file is a list of one), in a stable order. */
export function walk(path) {
  if (statSync(path).isFile()) return READ.has(extname(path)) ? [path] : [];
  return readdirSync(path)
    .sort()
    .filter((name) => !SKIP.has(name))
    .flatMap((name) => walk(join(path, name)));
}
/** Blank out a match, keeping its line breaks, so line numbers stay true. */
const blank = (text, pattern) => text.replace(pattern, (match) => match.replace(/[^\n]/g, ' '));
/** A file's text without its comments. Scripts lose `//` comments that follow white space. */
export function bare(text, kind) {
  if (kind === '.html' || kind === '.svg') return blank(text, /<!--[\s\S]*?-->/g);
  const noBlocks = blank(text, /\/\*[\s\S]*?\*\//g);
  return kind === '.css' ? noBlocks : blank(noBlocks, /(?<=^|\s)\/\/.*$/gm);
}
/** The values of a stylesheet's declarations, each blanked elsewhere: no selector is in them. */
function values(css) {
  let out = '';
  let from = -1;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (from < 0) {
      if (c === ':') from = i;
      out += c === '\n' ? '\n' : ' ';
    } else if (c === '{') {
      // It was a selector with a pseudo-class, not a declaration.
      out = out.slice(0, from) + css.slice(from, i).replace(/[^\n]/g, ' ') + ' ';
      from = -1;
    } else if (c === ';' || c === '}') {
      out += ' ';
      from = -1;
    } else out += c;
  }
  return out;
}
/** The tokens a tokens file defines. */
export function tokensIn(css) {
  return new Set([...bare(css, '.css').matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map((m) => m[1]));
}
/**
 * What is wrong in one file: `{ line, problem }` for each colour typed in it (unless it is the
 * tokens file or a favicon) and each var() of a token that is not defined.
 */
export function problemsIn(file, text, tokens, { isTokens = false } = {}) {
  const kind = extname(file);
  let source = bare(text, kind);
  // The theme-color metas tell the browser the colour of its own bars: they cannot read a token.
  if (kind === '.html')
    source = blank(source, /<meta\b[^>]*\bname\s*=\s*["']?theme-color\b[^>]*>/gi);
  const found = [];
  const line = (index) => source.slice(0, index).split('\n').length;
  if (!isTokens && basename(file) !== 'favicon.svg') {
    // In a stylesheet only a declaration's value can hold a colour: `#add` may be an id.
    const where = kind === '.css' ? values(source) : source;
    const typed = [...where.matchAll(HEX), ...where.matchAll(FUNCTION)];
    if (kind === '.css') typed.push(...where.matchAll(NAMED));
    for (const match of typed) {
      const what = match[0].includes('(') ? `${match[0].split('(')[0]}(…)` : match[0];
      found.push({
        line: line(match.index),
        problem: `the colour ${what} is typed here. Use a token: var(--…).`,
      });
    }
  }
  for (const match of source.matchAll(USE)) {
    const [, name, open] = match;
    // `var(--s-${n})` and 'var(--s-' + n: the name is finished at run time.
    const known =
      open || name.endsWith('-')
        ? [...tokens].some((token) => token.startsWith(name) && token !== name)
        : tokens.has(name);
    if (!known)
      found.push({
        line: line(match.index),
        problem: `var(${name}${open ? '…' : ''}) is not a token of the tokens file. Is it misspelt?`,
      });
  }
  return found.sort((a, b) => a.line - b.line);
}

const main = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (main) {
  const args = process.argv.slice(2);
  const after = (flag) => {
    const at = args.indexOf(flag);
    const rest = at < 0 ? [] : args.slice(at + 1);
    const end = rest.findIndex((arg) => arg.startsWith('--'));
    return end < 0 ? rest : rest.slice(0, end);
  };
  const [tokensFile] = after('--tokens');
  const roots = after('--root');
  if (!tokensFile || !roots.length) {
    console.error('Usage: node scripts/check-colours.mjs --tokens FILE --root PATH...');
    process.exit(2);
  }
  const missing = [tokensFile, ...roots].filter((path) => !existsSync(path));
  if (missing.length) {
    console.error(`No such file or folder: ${missing.join(', ')}`);
    process.exit(2);
  }
  const tokens = tokensIn(readFileSync(tokensFile, 'utf8'));
  if (!tokens.size) {
    console.error(`${tokensFile} defines no token.`);
    process.exit(2);
  }
  const files = [...new Set(roots.flatMap(walk).map((file) => resolve(file)))];
  const problems = files.flatMap((file) =>
    problemsIn(file, readFileSync(file, 'utf8'), tokens, {
      isTokens: file === resolve(tokensFile),
    }).map((found) => `${relative('.', file)}:${found.line}: ${found.problem}`),
  );
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
  } else
    console.log(`Colours come from ${relative('.', tokensFile)}: ${files.length} files checked.`);
}
