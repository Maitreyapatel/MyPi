import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A stand-in `gh` command (0.34) in `<root>/bin`. It answers `gh api PATH` from recorded pages
 * and notes each call; it never reaches GitHub. `pages` maps a path without its query, such as
 * `repos/acme/api/pulls/comments`, to its pages in order: the `page` asked picks one, and a page
 * past the last is `[]`. A page given as text is printed as it is ('' is an empty answer). A path
 * not recorded answers as GitHub does for a repository nobody can read. `signedOut` answers every
 * call as `gh` does when nobody signed in.
 */
export interface FakeGh {
  pages: Record<string, unknown[]>;
  signedOut?: boolean;
}
export function fakeGh(root: string, answers: FakeGh) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const state = join(root, 'gh-pages.json');
  const log = join(root, 'gh-calls.jsonl');
  const file = join(bin, 'gh');
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));
if (state.signedOut) {
  process.stderr.write('To get started with GitHub CLI, please run:  gh auth login\\n');
  process.exit(4);
}
if (args[0] !== 'api' || args.length !== 2) {
  process.stderr.write('The stand-in gh answers only gh api PATH.\\n');
  process.exit(2);
}
const url = new URL(args[1], 'https://api.github.invalid/');
const pages = state.pages[url.pathname.slice(1)];
if (!pages) {
  process.stderr.write('gh: Not Found (HTTP 404)\\n');
  process.exit(1);
}
const page = pages[Number(url.searchParams.get('page') || 1) - 1] ?? [];
process.stdout.write(typeof page === 'string' ? page : JSON.stringify(page));
`,
  );
  chmodSync(file, 0o755);
  const answer = (next: FakeGh) => writeFileSync(state, JSON.stringify(next));
  answer(answers);
  return {
    bin,
    /** Answer from now on with these pages. */
    answer,
    /** Every call so far: its arguments. */
    calls: (): string[][] =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
}
