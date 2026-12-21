// Nothing leaves the computer until its person said so for that project (T14, 0.33). This test
// reads MyPi's source: every call to a function that sends evidence (a card, or a repeat of a
// card's check) sits behind `maySend` in the same function, and nothing else builds a request to
// the server's evidence routes.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
/** The functions that send evidence: a card, and a repeat on a second computer (STEP1 E7). */
const SENDERS = ['postEvidence', 'postRepeat'];
const POST = SENDERS[0]!;
const HOME = 'packages/team/src/evidence.ts';

/** Comments out, with their length kept, so positions stay the same. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, ' '));
/**
 * Whether code builds an address of the server's evidence route. An address of the app's own pages
 * (`#/research/RUN/overview/evidence`, 0.33) is no request to the server.
 */
const buildsRoute = (source: string) => {
  const text = code(source)
    .replace(/(['"`])#\/[^'"`\n]*\1/g, '')
    // The background service's route of that name, whole in its quotes, is no request to the
    // server; which files may name it is checked on its own.
    .replace(DAEMON_REPEAT, '');
  return /\/evidence\/?[`'"?]/.test(text) || /evidence\/repeat/.test(text);
};
/** The background service's repeat route, as its name is written (with or without its slash). */
const DAEMON_REPEAT = /(['"`])\/?evidence\/repeat\1/g;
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
/** The lines of calls to a sending function that do not sit behind `maySend`. */
function ungated(source: string, post = POST): number[] {
  const text = code(source);
  const lines: number[] = [];
  for (const m of text.matchAll(new RegExp(`\\b${post}\\s*\\(`, 'g'))) {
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

  it('in MyPi: one place sends each, behind maySend, and nothing else calls the evidence routes', () => {
    expect(ALL.length).toBeGreaterThan(100);
    const home = readFileSync(join(ROOT, HOME), 'utf8');
    for (const post of SENDERS) {
      const calling = ALL.filter((f) =>
        new RegExp(`\\b${post}\\b`).test(code(readFileSync(f, 'utf8'))),
      );
      expect(
        calling.map((f) => relative(ROOT, f)),
        post,
      ).toEqual([HOME]);
      expect(ungated(home, post), post).toEqual([]);
      // It is called, and not exported for others to call.
      expect(code(home).match(new RegExp(`\\b${post}\\s*\\(`, 'g'))!.length).toBeGreaterThan(1);
      expect(home).not.toMatch(new RegExp(`export\\s+(async\\s+)?function\\s+${post}`));
    }
    // The server's evidence routes are built in that file only.
    expect(buildsRoute('api.post(`projects/${id}/evidence`, body)')).toBe(true);
    expect(buildsRoute("const at = 'projects/' + id + '/evidence';")).toBe(true);
    expect(buildsRoute('api.post(`projects/${id}/evidence/repeat`, body)')).toBe(true);
    expect(buildsRoute("const at = `projects/${id}/evidence/` + 'repeat';")).toBe(true);
    expect(buildsRoute("const at = 'projects/' + id + '/evidence/' + kind;")).toBe(true);
    expect(buildsRoute('href: `#/research/${run}/overview/evidence`')).toBe(false);
    // The background service's route of that name is no request to the server.
    expect(buildsRoute("routes.set('/evidence/repeat', send)")).toBe(false);
    expect(buildsRoute("call('/evidence/repeat', body)")).toBe(false);
    const building = ALL.filter((f) => buildsRoute(readFileSync(f, 'utf8')));
    expect(building.map((f) => relative(ROOT, f))).toEqual([HOME]);
    // The background service's repeat route is named by its own file, the command, and the lists
    // of routes and of what remote use may call (where it is `never`) only.
    const naming = ALL.filter((f) => code(readFileSync(f, 'utf8')).match(DAEMON_REPEAT));
    expect(naming.map((f) => relative(ROOT, f)).sort()).toEqual([
      'apps/mypi/src/commands/evidence-repeat.ts',
      'apps/mypi/src/daemon/http.ts',
      'packages/remote/src/ops.ts',
      'packages/team/src/evidence-routes.ts',
    ]);
  });

  it('a repeat sends through sendRepeat, which asks maySend before postRepeat', () => {
    const text = code(readFileSync(join(ROOT, HOME), 'utf8'));
    const start = text.indexOf('export async function sendRepeat');
    expect(start).toBeGreaterThan(0);
    const body = text.slice(start, text.indexOf('\n}\n', start));
    expect(body.indexOf('maySend(')).toBeGreaterThan(0);
    expect(body.indexOf('maySend(')).toBeLessThan(body.indexOf('postRepeat('));
    // The one-time question is answered first, too.
    expect(body).toMatch(/\.open\) return \{ state: 'held', why: 'question' \}/);
  });
});
