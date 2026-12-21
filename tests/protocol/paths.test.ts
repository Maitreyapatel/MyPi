import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LIMITS,
  PATH_MATCH_LIMIT,
  pathMatcher,
  pathMatches,
  pathsProblem,
  patchProblem,
  PATTERN_WILDCARDS,
  patternUnder,
  patternWildcards,
  SYNC_FEATURES,
} from '@mypi/protocol';

// Where a note applies (0.34, STEP2 R6): one matcher, which servers vendor with the protocol.
const TABLE: [pattern: string, path: string, matches: boolean][] = [
  // A plain path, and case.
  ['src/db/schema.ts', 'src/db/schema.ts', true],
  ['src/db/schema.ts', 'src/db/Schema.ts', false],
  ['src/db/schema.ts', 'lib/src/db/schema.ts', false],
  ['src/db/schema.ts', 'src/db/schema.tsx', false],
  // `*`: any characters but `/`.
  ['src/db/*.ts', 'src/db/schema.ts', true],
  ['src/db/*.ts', 'src/db/.ts', true],
  ['src/db/*.ts', 'src/db/sub/schema.ts', false],
  ['src/*/index.ts', 'src/app/index.ts', true],
  ['src/*/index.ts', 'src/index.ts', false],
  ['src/*/index.ts', 'src/a/b/index.ts', false],
  ['*/README.md', 'docs/README.md', true],
  ['*/README.md', 'README.md', false],
  // `?`: one character but `/`.
  ['v?.json', 'v1.json', true],
  ['v?.json', 'v10.json', false],
  ['a?b/c', 'a/b/c', false],
  ['v?.json', 'v€.json', true],
  // `**`: any number of folders.
  ['tests/**', 'tests/a.test.ts', true],
  ['tests/**', 'tests/e2e/pages/a.test.ts', true],
  ['tests/**', 'tests', false],
  ['tests/**', 'tested/a.ts', false],
  ['tests/**', 'src/tests/a.ts', false],
  ['**/test_*.py', 'test_db.py', true],
  ['**/test_*.py', 'app/tests/test_db.py', true],
  ['**/test_*.py', 'app/tests/db_test.py', false],
  ['src/**/db.ts', 'src/db.ts', true],
  ['src/**/db.ts', 'src/a/b/c/db.ts', true],
  ['src/**/db.ts', 'src/a/b/c/xdb.ts', false],
  ['src/**/db.ts', 'srcx/db.ts', false],
  ['a/**/b/**/c', 'a/b/c', true],
  ['a/**/b/**/c', 'a/x/b/y/z/c', true],
  ['a/**/b/**/c', 'a/x/y/c', false],
  ['**', 'anything/at/all.ts', true],
  ['**/', 'anything/at/all.ts', true],
  // `**` that is not a whole folder name is a plain `*`.
  ['src/**.ts', 'src/db.ts', true],
  ['src/**.ts', 'src/db/schema.ts', false],
  // A last `/`: everything under that folder.
  ['tests/', 'tests/a.test.ts', true],
  ['tests/', 'tests/e2e/a.test.ts', true],
  ['tests/', 'tests', false],
  ['tests/', 'src/tests/a.ts', false],
  ['src/db/', 'src/db/schema.ts', true],
  // No `/`: that name in any folder, a file's or a folder's, as in `.gitignore`.
  ['*.sql', 'db/a.sql', true],
  ['*.sql', 'a.sql', true],
  ['*.sql', 'db/migrations/0001.sql', true],
  ['*.sql', 'db/a.sql.bak', false],
  ['Makefile', 'tools/Makefile', true],
  ['Makefile', 'tools/Makefile.am', false],
  ['fixtures', 'tests/fixtures/users.json', true],
  ['fixtures', 'tests/fixtures', true],
  ['fixtures', 'tests/fixture/users.json', false],
  // A leading `./` on the path is ignored; on the pattern it is not a folder name.
  ['tests/**', './tests/a.ts', true],
  ['*.sql', './db/a.sql', true],
  ['src/db/*.ts', '././src/db/x.ts', true],
  // Nothing matches an empty pattern or an empty path.
  ['', 'a.ts', false],
  ['**', '', false],
  ['*.ts', './', false],
  // Characters that mean something to a regular expression mean nothing here.
  ['src/(a|b)+.ts', 'src/(a|b)+.ts', true],
  ['src/(a|b)+.ts', 'src/a.ts', false],
  ['a.c', 'abc', false],
  ['[ab].ts', 'a.ts', false],
  ['[ab].ts', 'x/[ab].ts', true],
  ['$^{1}.ts', '$^{1}.ts', true],
  ['src\\d.ts', 'src\\d.ts', true],
  ['src\\d.ts', 'src1.ts', false],
];

/**
 * The rules of a pattern read as they are written, with a regular expression: slow for hostile
 * patterns, so for tests only.
 */
function plainly(pattern: string, path: string): boolean {
  if (pattern === '**') return path !== '';
  const text = (part: string) =>
    Array.from(part.replace(/\*+/g, '*'))
      .map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : c.replace(/[/.]/g, '\\$&')))
      .join('');
  if (!pattern.includes('/'))
    return new RegExp(`^(?:.*/)?${text(pattern)}(?:/.*)?$`, 'su').test(path);
  const parts = (pattern.endsWith('/') ? `${pattern}**` : pattern).split('/');
  const last = parts.pop()!;
  const folders = parts.map((part) => (part === '**' ? '(?:.*/)?' : `${text(part)}/`)).join('');
  return new RegExp(`^${folders}${last === '**' ? '.+' : text(last)}$`, 'su').test(path);
}

describe('pathMatches', () => {
  for (const [pattern, path, matches] of TABLE)
    it(`${JSON.stringify(pattern)} ${matches ? 'matches' : 'does not match'} ${JSON.stringify(path)}`, () =>
      expect(pathMatches(pattern, path)).toBe(matches));

  it('takes at most 8 wildcards: `*`, `**` and `?` are one each', () => {
    expect(PATTERN_WILDCARDS).toBe(8);
    expect(patternWildcards('src/db/schema.ts')).toBe(0);
    expect(patternWildcards('**/*.test.*')).toBe(3);
    expect(patternWildcards('????-*.sql')).toBe(5);
    expect(patternWildcards('a***b')).toBe(1);
    expect(pathMatches('*/*/*/*/*/*/*/*', 'a/b/c/d/e/f/g/h')).toBe(true);
    // A record may hold one with more, from elsewhere: it matches nothing.
    expect(pathMatches('*/*/*/*/*/*/*/*/*', 'a/b/c/d/e/f/g/h/i')).toBe(false);
    expect(pathMatches('?????????', 'abcdefghi')).toBe(false);
    expect(patternUnder('a/*/*/*/*/*/*/*/*/*', 'a')).toBe(false);
    expect(pathMatcher('*/*/*/*/*/*/*/*/*')).toBeNull();
  });

  it('does little work for the worst patterns it takes, on the longest paths', () => {
    const deep = 'a/'.repeat(PATH_MATCH_LIMIT / 2 - 1);
    const paths = [
      'a'.repeat(PATH_MATCH_LIMIT),
      `${'a'.repeat(PATH_MATCH_LIMIT - 1)}b`,
      `${deep}aa`,
      `${`${'a'.repeat(250)}/`.repeat(16)}aa`,
    ];
    // Each would take exponential time in a matcher that tries every wildcard again.
    const worst = [
      `${'*a'.repeat(8)}b`,
      `${`*${'a'.repeat(23)}`.repeat(8)}b`,
      `**/${`*${'a'.repeat(26)}`.repeat(7)}b`,
      `**/*${'a'.repeat(190)}b`,
      `**/${'a/'.repeat(97)}b`,
      `${`**/${'a/'.repeat(11)}`.repeat(7)}**/b`,
      `${'**/*a*/'.repeat(2)}**/*b`,
      `${'?'.repeat(8)}${'a'.repeat(191)}b`,
    ];
    for (const pattern of worst) {
      expect(pathsProblem([pattern])).toBeNull();
      for (const path of paths) {
        // Counted, not timed: at most the pattern's length times the path's, twice over.
        const most = 2 * (pattern.length + 2) * (path.length + 1);
        const work = { left: most };
        const answer = pathMatcher(pattern)!.matches(path, work);
        expect(work.left, pattern).toBeGreaterThan(0);
        expect(answer).toBe(pathMatches(pattern, path));
      }
    }
    expect(pathMatches(`${'*a'.repeat(8)}b`, paths[0]!)).toBe(false);
    expect(pathMatches(`${'*a'.repeat(8)}b`, paths[1]!)).toBe(true);
    expect(pathMatches(`**/${'a/'.repeat(97)}b`, paths[2]!)).toBe(false);
    expect(pathMatches(`**/${'a/'.repeat(97)}aa`, paths[2]!)).toBe(true);
  });

  it('ends without a match when the work it may do is used up', () => {
    const matcher = pathMatcher('src/**/*.ts')!;
    const work = { left: 1000 };
    expect(matcher.matches('src/db/schema.ts', work)).toBe(true);
    const used = 1000 - work.left;
    expect(used).toBeLessThan(40);
    expect(matcher.matches('src/db/schema.ts', { left: used })).toBe(true);
    expect(matcher.matches('src/db/schema.ts', { left: used - 1 })).toBe(false);
    expect(matcher.under('src/db', { left: 0 })).toBe(false);
  });

  it('answers as a plain reading of the rules does, for 20,000 random patterns', () => {
    // A small generator with a fixed start: the same patterns in every run.
    let seed = 34;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const pick = (from: string[], most: number) =>
      Array.from({ length: 1 + next(most) }, () => from[next(from.length)]).join('');
    let matched = 0;
    for (let i = 0; i < 20_000; i++) {
      const pattern = pick(['a', 'b', 'ab', '/', '*', '**', '?', '/**/', '**/', '😀'], 7);
      if (patternWildcards(pattern) > PATTERN_WILDCARDS) continue;
      const path = pick(['a', 'b', 'ab', '/', 'a/', 'b/', '😀'], 7);
      const expected = plainly(pattern, path);
      expect(pathMatches(pattern, path), JSON.stringify([pattern, path])).toBe(expected);
      if (expected) matched++;
    }
    expect(matched).toBeGreaterThan(1000);
  });

  it('a path longer than any real one matches nothing', () => {
    expect(pathMatches('**', 'a'.repeat(PATH_MATCH_LIMIT))).toBe(true);
    expect(pathMatches('**', 'a'.repeat(PATH_MATCH_LIMIT + 1))).toBe(false);
  });

  it('builds no regular expression from a pattern, and imports nothing: servers vendor it', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../packages/protocol/src/paths.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/^\s*import\b/m);
    expect(source).not.toMatch(/new RegExp|RegExp\(/);
  });
});

// Where a session works (0.34, STEP2 R7): its folder names the rules that may name files there.
const UNDER: [pattern: string, folder: string, under: boolean][] = [
  ['tests/**', 'tests', true],
  ['tests/', 'tests', true],
  ['tests/', 'tests/', true],
  ['tests/**', 'tests/db', true],
  ['tests/**', './tests/db', true],
  ['tests/*.ts', 'tests', true],
  ['tests/*.ts', 'tests/db', false],
  ['tests/db/', 'tests', true],
  ['tests/db/*.ts', 'tests', true],
  ['tests/db/*.ts', 'tests/db', true],
  ['tests/db/*.ts', 'tests/api', false],
  ['src/**/db/*.ts', 'src/a/b', true],
  ['*/README.md', 'docs', true],
  ['*/README.md', 'docs/api', false],
  ['tests/a.test.ts', 'tests', true],
  ['tests/a.test.ts', 'tests/a.test.ts', false],
  ['tests/**', 'tested', false],
  ['tests/**', 'src/tests', false],
  ['src/db/schema.ts', 'src', true],
  // A name in any folder is about no folder in particular.
  ['*.sql', 'db', false],
  ['fixtures', 'tests', false],
  ['**', 'src', false],
  ['**/fixtures/', 'tests', false],
  // No folder: the repository's top is no place of its own.
  ['tests/**', '', false],
  ['tests/**', '/', false],
];

describe('patternUnder', () => {
  for (const [pattern, folder, under] of UNDER)
    it(`${JSON.stringify(pattern)} ${under ? 'may' : 'may not'} name files in ${JSON.stringify(folder)}`, () =>
      expect(patternUnder(pattern, folder)).toBe(under));

  it('does little work for the worst pattern it takes and the longest folder', () => {
    const longFolder = 'a/'.repeat(PATH_MATCH_LIMIT / 2 - 1).slice(0, -1);
    const pattern = `a*/${'a*/'.repeat(7)}${'a/'.repeat(80)}b`;
    expect(pathsProblem([pattern])).toBeNull();
    const work = { left: 2 * pattern.length * longFolder.length };
    expect(pathMatcher(pattern)!.under(longFolder, work)).toBe(false);
    expect(work.left).toBeGreaterThan(0);
    expect(patternUnder('a/**/b', longFolder)).toBe(true);
    expect(patternUnder('a/*b', longFolder)).toBe(false);
    expect(patternUnder('a/**', 'a'.repeat(PATH_MATCH_LIMIT))).toBe(false);
  });
});

describe('pathsProblem', () => {
  it('takes 1 to 8 patterns inside the repository', () => {
    // A field a server lists as `note-paths`: older servers refuse a note that carries it.
    expect(SYNC_FEATURES).toContain('note-paths');
    expect([LIMITS.notePaths, LIMITS.notePath]).toEqual([8, 200]);
    expect(pathsProblem(['tests/**'])).toBeNull();
    expect(
      pathsProblem(['tests/', '*.sql', 'src/db/*.ts', '**/test_*.py', '.github/**']),
    ).toBeNull();
    expect(pathsProblem(Array.from({ length: 8 }, (_, i) => `src/m${i}/**`))).toBeNull();
    expect(pathsProblem(['x'.repeat(200)])).toBeNull();
    expect(pathsProblem(['docs/My Notes/*.md'])).toBeNull();
    expect(pathsProblem(['????-??-??.sql', '**/*/**/*/**/*/**/*.ts'])).toBeNull();
    // A long path with capitals is a path, not a secret: judged one folder name at a time.
    expect(pathsProblem(['src/components/InvoiceHeader2024Layout.tsx'])).toBeNull();
  });
  it('refuses, in a sentence, what is not a list of patterns inside the repository', () => {
    const refused: [unknown, RegExp][] = [
      [[], /1 to 8 patterns/],
      ['tests/**', /1 to 8 patterns/],
      [null, /1 to 8 patterns/],
      [Array.from({ length: 9 }, (_, i) => `src/m${i}/**`), /1 to 8 patterns/],
      [[''], /1 to 200 characters/],
      [['x'.repeat(201)], /1 to 200 characters/],
      [[42], /1 to 200 characters/],
      [['/etc/**'], /not inside the repository/],
      [['C:/repo/**'], /not inside the repository/],
      [['c:repo'], /not inside the repository/],
      [['src\\db\\*.ts'], /Put \/ between folders/],
      [['../other/**'], /\. or \.\. part/],
      [['src/../../etc'], /\. or \.\. part/],
      [['./tests/**'], /\. or \.\. part/],
      [['src//db'], /empty part/],
      [['tests//'], /empty part/],
      [['tests/\u202e**'], /control character or one that hides text/],
      [['tests/\n**'], /control character or one that hides text/],
      [['tests/\u200b**'], /control character or one that hides text/],
      [['tests/**', 'tests/**'], /there twice/],
      [['*/*/*/*/*/*/*/*/*'], /more than 8 wildcards. Use fewer \* and \?\./],
      [[`**/${'*?'.repeat(90)}`], /more than 8 wildcards/],
      [[`keys/${['ghp', 'abcdefghij0123456789'].join('_')}/**`], /seems to contain/],
    ];
    for (const [list, problem] of refused) expect(pathsProblem(list)).toMatch(problem);
  });
  it('a note patch carries paths, or null to clear them; a secret in a pattern is refused', () => {
    expect(patchProblem('note', { text: 'Reset the database.', paths: ['tests/**'] })).toBeNull();
    expect(patchProblem('note', { paths: null })).toBeNull();
    // A long path is judged as a path, not by the patch's own scan of the note's text.
    expect(
      patchProblem('note', { paths: ['src/components/InvoiceHeader2024Layout.tsx'] }),
    ).toBeNull();
    expect(patchProblem('note', { paths: [] })).toContain('"paths" is not valid');
    expect(patchProblem('note', { paths: ['/etc'] })).toContain('"paths" is not valid');
    const token = ['ghp', 'abcdefghij0123456789'].join('_');
    expect(patchProblem('note', { paths: [`keys/${token}`] })).toContain('"paths" is not valid');
    // The text is still scanned as before.
    expect(patchProblem('note', { text: `Use ${token}`, paths: ['tests/**'] })).toContain(
      'seems to contain',
    );
  });
});
