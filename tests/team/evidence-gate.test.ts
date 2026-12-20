// Nothing leaves the computer until its person said so for that project (T14, 0.33). This test
// reads MyPi's source: every call to the function that posts a card sits behind `maySend` in the
// same function, and nothing else builds a request to the server's evidence route.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const POST = 'postEvidence';
const HOME = 'packages/team/src/evidence.ts';

/** Comments out, with their length kept, so positions stay the same. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, ' '));
/**
 * Whether code builds an address of the server's evidence route. An address of the app's own pages
 * (`#/research/RUN/overview/evidence`, 0.33) is no request to the server.
 */
const buildsRoute = (source: string) =>
  /\/evidence[`'"?]/.test(code(source).replace(/(['"`])#\/[^'"`\n]*\1/g, ''));
/** Where the function around `at` starts: the brace that opens the nearest function body. */
function bodyStart(source: string, at: number): number {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = source[i];
    if (c === '}') depth++;
    else if (c === '{' && depth > 0) depth--;
    else if (c === '{') {
      // A block: is it a function's? Its head is the text since the statement before it.
      const head = source.slice(Math.max(0, i - 400), i);
      const last = head.slice(Math.max(head.lastIndexOf(';'), head.lastIndexOf('}')) + 1);
      if (/\bfunction\b|=>\s*$/.test(last)) return i;
    }
  }
  return 0;
}
/** The lines of calls to the post function that do not sit behind `maySend`. */
function ungated(source: string): number[] {
  const text = code(source);
  const lines: number[] = [];
  for (const m of text.matchAll(new RegExp(`\\b${POST}\\s*\\(`, 'g'))) {
    const at = m.index;
    // Its definition is no call.
    if (/\bfunction\s*$/.test(text.slice(Math.max(0, at - 30), at))) continue;
    const start = bodyStart(text, at);
    if (!/\bmaySend\s*\(/.test(text.slice(start, at)))
      lines.push(text.slice(0, at).split('\n').length);
  }
  return lines;
}
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return /\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}
const ALL = ['apps', 'packages'].flatMap((top) =>
  readdirSync(join(ROOT, top), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      try {
        return sources(join(ROOT, top, d.name, 'src'));
      } catch {
        return [];
      }
    }),
);

describe('every path that sends evidence asks maySend first', () => {
  it('the check itself fails on a call that does not', () => {
    expect(ungated(`async function a(api) {\n  return ${POST}(api, 't', {});\n}`)).toEqual([2]);
    expect(
      ungated(`const b = async (api) => {\n  // maySend(sync, p)\n  await ${POST}(api);\n};`),
    ).toEqual([3]);
    // A check in another function does not count for this one.
    expect(
      ungated(
        `function c() { return maySend(s, p); }\nasync function d(api) { await ${POST}(api); }`,
      ),
    ).toEqual([2]);
    expect(
      ungated(
        `async function e(api) {\n  if (maySend(s, p) === 'no') return;\n  await ${POST}(api);\n}`,
      ),
    ).toEqual([]);
    expect(ungated(`async function ${POST}(api) {}`)).toEqual([]);
  });

  it('in MyPi: one place posts, behind maySend, and nothing else calls the evidence route', () => {
    expect(ALL.length).toBeGreaterThan(100);
    const calling = ALL.filter((f) =>
      new RegExp(`\\b${POST}\\b`).test(code(readFileSync(f, 'utf8'))),
    );
    expect(calling.map((f) => relative(ROOT, f))).toEqual([HOME]);
    const home = readFileSync(join(ROOT, HOME), 'utf8');
    expect(ungated(home)).toEqual([]);
    // It is called, and not exported for others to call.
    expect(code(home).match(new RegExp(`\\b${POST}\\s*\\(`, 'g'))!.length).toBeGreaterThan(1);
    expect(home).not.toMatch(new RegExp(`export\\s+(async\\s+)?function\\s+${POST}`));
    // The server's evidence route is built in that file only.
    expect(buildsRoute('api.post(`projects/${id}/evidence`, body)')).toBe(true);
    expect(buildsRoute("const at = 'projects/' + id + '/evidence';")).toBe(true);
    expect(buildsRoute('href: `#/research/${run}/overview/evidence`')).toBe(false);
    const building = ALL.filter((f) => buildsRoute(readFileSync(f, 'utf8')));
    expect(building.map((f) => relative(ROOT, f))).toEqual([HOME]);
  });
});
