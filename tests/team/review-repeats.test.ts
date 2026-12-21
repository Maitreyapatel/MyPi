// `mypi team review-repeats` (0.34, STEP2 R12): which review remarks say the same, by words only,
// and how many were made again within 30 days. Made-up remarks on a made-up acme/api.
import { describe, expect, it } from 'vitest';
import {
  commonFolder,
  firstLine,
  groupRemarks,
  readRemarks,
  remarksIn,
  remarkWords,
  repeatsLines,
  repeatsOf,
  repoOf,
  sameRemark,
  wordStem,
  type Remark,
} from '@mypi/team';

/**
 * The table the threshold was chosen on: true when the two remarks should count as one. The rule
 * (3 in 5 words shared) puts every "same" pair at 0.6 or above and every "different" one at 0.5 or
 * below. The last rows are what words cannot tell, kept here so a change to the rule shows.
 */
const PAIRS: [same: boolean, a: string, b: string][] = [
  [true, 'Reset the database for each test file.', 'Please reset the DB between test files'],
  [
    true,
    'Reset the database for each test file.',
    'Reset the database before each test file runs.',
  ],
  [true, 'Use `toBe` not `toEqual` for numbers.', 'use `toBe` instead of `toEqual` here'],
  [
    true,
    'Commit messages should say why, not what.',
    'The commit message should explain why rather than what',
  ],
  [true, 'Add a test for this.', 'Please add a test.'],
  [true, 'Missing error handling here', 'Handle the error case'],
  [true, 'Nit: trailing whitespace', 'trailing whitespace again'],
  [true, 'Can we add a test for the empty list?', 'Please add a test for an empty list'],
  [true, 'Dates should be stored in UTC.', 'Store dates in UTC, please.'],
  [true, "Don't log the token.", 'Never log tokens!'],
  [
    true,
    'This should use the `logger`, not `console.log`.',
    'Use `logger` instead of `console.log`',
  ],
  [true, 'Name the test after the behaviour.', 'Test names should describe the behaviour'],
  [true, 'Avoid `any` here.', 'Please avoid using `any`.'],
  [true, 'Move this into a helper function.', 'Could this move into a helper?'],
  [false, 'Add a test for this.', 'Add a comment for this.'],
  [false, 'Rename this variable', 'Remove this variable'],
  [false, 'Use UTC for dates', 'Use a constant for the timeout'],
  [false, 'Reset the database for each test file.', 'Split this test file in two.'],
  [false, 'Use `toBe` not `toEqual` for numbers.', 'Use `toEqual` for objects.'],
  [false, 'Missing error handling here', 'Missing a docstring here'],
  [false, 'Commit messages should say why, not what.', 'Squash the commits before merging.'],
  [false, 'This query runs in a loop; batch it.', 'This function is too long; split it.'],
  [false, 'Please add a changelog entry.', 'Please add a test.'],
  [false, 'Use the `logger` here.', 'Use the `config` here.'],
  [false, "Don't log the token.", 'Log the request id.'],
  [false, 'Store dates in UTC.', 'Store the user id in the session.'],
  // What words cannot tell: the opposite advice, and the same advice in other words.
  [true, 'Use `any` here.', "Don't use `any` here."],
  [false, 'Reset the database for each test file.', 'Each test should start with a clean DB.'],
];

describe('which remarks say the same', () => {
  it.each(PAIRS)('%s: "%s" and "%s"', (same, a, b) => {
    expect(sameRemark(a, b)).toBe(same);
    expect(sameRemark(b, a)).toBe(same);
  });

  it('words: case, spaces and punctuation go; code in backticks stays one word', () => {
    expect(remarkWords('Please   RESET the DB, between test-files!')).toEqual([
      'reset',
      'db',
      'between',
      'test',
      'fil',
    ]);
    expect(remarkWords('Use `toEqual( a, b )` and `toBe`')).toEqual([
      '`toEqual( a, b )`',
      '`toBe`',
      'us',
    ]);
    // Code blocks, quoted lines and links are not the remark's words.
    expect(
      remarkWords(
        '> You wrote this\nUse a helper\n```ts\nconst x = 1;\n```\nhttps://example.com/x',
      ),
    ).toEqual(['us', 'helper']);
    expect(['tests', 'testing', 'tested'].map(wordStem)).toEqual(['test', 'test', 'test']);
    expect(['use', 'uses', 'used', 'using'].map(wordStem)).toEqual(['us', 'us', 'us', 'us']);
    expect(['resetting', 'added', 'passed', 'needs', 'classes'].map(wordStem)).toEqual([
      'reset',
      'add',
      'pass',
      'need',
      'class',
    ]);
  });
});

describe('remarks from a review', () => {
  it('a summary gives a remark for each paragraph and list item; lines for MyPi are left out', () => {
    const body = [
      'Two things:',
      '',
      '- Commit messages should say why, not what.',
      '- Name the test',
      '  after the behaviour.',
      '',
      '> quoted from someone',
      '/mypi rule Commit messages say why.',
      '```ts',
      '',
      '- not an item',
      '```',
    ].join('\r\n');
    expect(remarksIn(body, 'summary')).toEqual([
      'Two things:',
      'Commit messages should say why, not what.',
      'Name the test\n  after the behaviour.',
      '```ts\n\n- not an item\n```',
    ]);
    // An inline comment is one remark.
    expect(remarksIn('- Reset the DB\n- per file', 'inline')).toEqual([
      '- Reset the DB\n- per file',
    ]);
    expect(remarksIn(null, 'summary')).toEqual([]);
    expect(remarksIn('', 'inline')).toEqual([]);
  });

  it('a character that could steer the terminal becomes a space', () => {
    const [text] = remarksIn('Use\u001b[2J UTC\u202e for dates', 'inline');
    expect(text).toBe('Use [2J UTC for dates');
    expect(firstLine('```\ncode\n```\n\n  - Use   UTC  \nsecond')).toBe('Use UTC');
  });

  it('a rule applies to the folder its inline comments share', () => {
    expect(commonFolder(['tests/db/users.test.ts', 'tests/api/orders.test.ts', null])).toBe(
      'tests/',
    );
    expect(commonFolder(['src/db/pool.ts'])).toBe('src/db/');
    expect(commonFolder(['src/a.ts', 'tests/a.test.ts'])).toBeNull();
    expect(commonFolder(['README.md'])).toBeNull();
    expect(commonFolder([null])).toBeNull();
  });
});

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-21T12:00:00Z');
const remark = (
  text: string,
  pull: number,
  daysAgo: number,
  path: string | null = null,
): Remark => ({
  text,
  pull,
  at: NOW - daysAgo * DAY,
  path,
});

describe('groups and the 30-day window', () => {
  const remarks = [
    remark('Reset the database for each test file.', 101, 20, 'tests/db/users.test.ts'),
    remark('Please reset the DB between test files', 104, 10, 'tests/api/orders.test.ts'),
    remark('Reset the database before each test file runs.', 107, 2),
    remark('Use `toBe` instead of `toEqual` here.', 100, 70),
    remark('Use `toBe` not `toEqual` for numbers.', 102, 20, 'src/math/round.test.ts'),
    remark('Commit messages should say why, not what.', 103, 15),
    remark('Commit messages should say why, not what.', 106, 5),
    // Twice on one pull request: said more than once, but not again on another.
    remark('Add a docstring to this function.', 108, 1, 'src/api/users.ts'),
    remark('Add a docstring to this function.', 108, 1, 'src/api/users.ts'),
    // Thanks, and remarks too short to group, stay out.
    remark('LGTM, thanks!', 107, 2),
    remark('Typo', 105, 3),
  ];

  it('groups each with the first remark it is like, and counts pull requests', () => {
    const groups = groupRemarks(remarks);
    expect(
      groups.map((g) => [firstLine(g.example.text), g.remarks.length, g.pulls, g.soon]),
    ).toEqual([
      ['Use `toBe` instead of `toEqual` here.', 2, 2, false],
      ['Reset the database for each test file.', 3, 3, true],
      ['Commit messages should say why, not what.', 2, 2, true],
      ['Add a docstring to this function.', 2, 1, false],
    ]);
    // The rule's folder comes from the inline comments only.
    expect(commonFolder(groups[1]!.remarks.map((r) => r.path))).toBe('tests/');
  });

  it('30 days apart is within the window; a day more is not', () => {
    const pair = (days: number) =>
      groupRemarks([
        remark('Store dates in UTC.', 1, days),
        remark('Store dates in UTC.', 2, 0),
      ])[0]!.soon;
    expect(pair(30)).toBe(true);
    expect(pair(31)).toBe(false);
  });

  it('the printout: what was read, how many were said again, then the same ones listed', () => {
    expect(repeatsLines(repeatsOf('acme/api', 90, remarks))).toEqual([
      'Read 9 review remarks on 8 pull requests of acme/api, from the last 90 days.',
      '3 remarks were made on more than one pull request; 2 of them within 30 days.',
      '',
      'Said most often:',
      '  3 times on 3 pull requests: Reset the database for each test file.',
      '  2 times on 2 pull requests: Commit messages should say why, not what.',
      '  2 times on 2 pull requests: Use `toBe` instead of `toEqual` here.',
    ]);
    expect(repeatsLines(repeatsOf('acme/api', 30, remarks.slice(5, 9)))).toEqual([
      'Read 4 review remarks on 3 pull requests of acme/api, from the last 30 days.',
      '1 remark was made on more than one pull request, within 30 days.',
      '',
      'Said most often:',
      '  2 times on 2 pull requests: Commit messages should say why, not what.',
    ]);
    expect(repeatsLines(repeatsOf('acme/api', 90, remarks.slice(7)))).toEqual([
      'Read 2 review remarks on 1 pull request of acme/api, from the last 90 days.',
      'No remark was made on more than one pull request.',
    ]);
    expect(repeatsLines(repeatsOf('acme/api', 90, remarks.slice(3, 5)))).toEqual([
      'Read 2 review remarks on 2 pull requests of acme/api, from the last 90 days.',
      '1 remark was made on more than one pull request, over 30 days apart.',
      '',
      'Said most often:',
      '  2 times on 2 pull requests: Use `toBe` instead of `toEqual` here.',
    ]);
    expect(repeatsLines(repeatsOf('acme/api', 90, []))).toEqual([
      'No review remarks on acme/api in the last 90 days.',
    ]);
  });

  it('shows the 10 made most often', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      [1, 2, ...(i < 3 ? [3] : [])].map((pull) =>
        remark(`Rename \`thing${i}\` to \`other${i}\``, pull * 100 + i, i),
      ),
    ).flat();
    const top = repeatsOf('acme/api', 90, many).top;
    expect(top).toHaveLength(10);
    expect(top.slice(0, 3).map((g) => g.remarks.length)).toEqual([3, 3, 3]);
  });
});

describe('reading GitHub, page by page', () => {
  /** A stand-in for `gh api`: pages by path, and every path asked. */
  const fake = (pages: Record<string, unknown[][]>) => {
    const asked: string[] = [];
    const gh = (path: string) => {
      asked.push(path);
      const url = new URL(path, 'https://api.github.invalid/');
      const page = Number(url.searchParams.get('page'));
      return Promise.resolve(pages[url.pathname.slice(1)]?.[page - 1] ?? []);
    };
    return { gh, asked };
  };
  const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
  const user = { login: 'bob', type: 'User', id: 7 };

  it('reads inline comments and summaries in the window, and stops at its start', async () => {
    const inline = (id: number, pull: number, daysAgo: number, extra: object = {}) => ({
      id,
      user,
      body: 'Reset the database for each test file.',
      path: 'tests/a.test.ts',
      diff_hunk: '@@ -1 +1 @@\n-const secretCode = 1;',
      created_at: at(daysAgo),
      pull_request_url: `https://api.github.com/repos/acme/api/pulls/${pull}`,
      ...extra,
    });
    const { gh, asked } = fake({
      'repos/acme/api/pulls/comments': [
        [
          ...Array.from({ length: 99 }, (_, i) =>
            inline(i + 1, 3, 1, { body: 'Done.', in_reply_to_id: 1 }),
          ),
          inline(200, 3, 2),
        ],
        [
          inline(201, 2, 4, { user: { login: 'acme-ci[bot]', type: 'Bot' } }),
          inline(202, 2, 5),
          inline(203, 1, 40),
          inline(204, 1, 45),
        ],
      ],
      'repos/acme/api/pulls': [
        [
          { number: 3, updated_at: at(1), title: 'Not read' },
          { number: 2, updated_at: at(5) },
          { number: 1, updated_at: at(40) },
        ],
      ],
      'repos/acme/api/pulls/3/reviews': [
        [
          { user, body: 'Reset the database before each test file runs.', submitted_at: at(1) },
          {
            user: { login: 'mypi[bot]', type: 'Bot' },
            body: 'Reset the DB per test file.',
            submitted_at: at(1),
          },
          { user, body: 'Pending, not sent yet', submitted_at: null, state: 'PENDING' },
        ],
      ],
      'repos/acme/api/pulls/2/reviews': [[]],
    });
    const { remarks, cut } = await readRemarks('acme/api', 30, gh, NOW);
    expect(cut).toBe(false);
    // Only the text, the pull request, the time and an inline comment's path are kept.
    expect(remarks.sort((a, b) => b.at - a.at)).toEqual([
      {
        text: 'Reset the database before each test file runs.',
        pull: 3,
        at: NOW - DAY,
        path: null,
      },
      {
        text: 'Reset the database for each test file.',
        pull: 3,
        at: NOW - 2 * DAY,
        path: 'tests/a.test.ts',
      },
      {
        text: 'Reset the database for each test file.',
        pull: 2,
        at: NOW - 5 * DAY,
        path: 'tests/a.test.ts',
      },
    ]);
    expect(asked).toEqual([
      `repos/acme/api/pulls/comments?sort=created&direction=desc&since=${at(30)}&per_page=100&page=1`,
      `repos/acme/api/pulls/comments?sort=created&direction=desc&since=${at(30)}&per_page=100&page=2`,
      'repos/acme/api/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1',
      'repos/acme/api/pulls/3/reviews?per_page=100&page=1',
      'repos/acme/api/pulls/2/reviews?per_page=100&page=1',
    ]);
  });

  it('the repository: --repo, or this folder’s origin on GitHub', () => {
    expect(repoOf('acme/api', '/')).toBe('acme/api');
    expect(repoOf('https://github.com/acme/api.git', '/')).toBe('acme/api');
    expect(() => repoOf('acme', '/')).toThrow('"acme" is not a repository.');
    expect(() => repoOf('acme/..', '/')).toThrow('"acme/.." is not a repository.');
    expect(repoOf('acme/.github', '/')).toBe('acme/.github');
    expect(() => repoOf(undefined, '/')).toThrow("This folder's origin is not on GitHub.");
  });
});
