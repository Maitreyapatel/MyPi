// The evidence card (0.33, STEP1 E2, E3): rendered from a record, the same on a computer and on a
// server. Nothing from a record may become anything but plain text on GitHub.
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  CARD_LIMIT,
  CARD_MARKER,
  cardDate,
  cardNumber,
  cardNumbers,
  cardStatus,
  cardSummary,
  cardText,
  escapeText,
  EVIDENCE_LIMITS,
  evidenceProblem,
  readCard,
  renderCard,
  uncoveredFiles,
  type CardNow,
  type CardView,
  type CardWhy,
  type EvidenceFile,
  type EvidenceV1,
} from '@mypi/protocol';
import { renderCard as fromShared } from '@mypi/shared';
import {
  COMMIT,
  ID,
  LATER,
  runRecord,
  SESSION_COMMIT,
  sessionFiles,
  sessionRecord,
  view,
} from '../helpers/evidence-cards.js';

const Z = '\u200b';
/**
 * The markdown reader Pi's terminal uses (marked), found where pnpm keeps it: no package of
 * MyPi's depends on it, and none is added for a test.
 */
async function markedOfPi(): Promise<{ marked: { parse: (text: string, o: object) => unknown } }> {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const agent = realpathSync(
    join(root, 'packages/research/node_modules/@earendil-works/pi-coding-agent'),
  );
  const tui = realpathSync(join(dirname(agent), 'pi-tui'));
  const at = createRequire(join(tui, 'package.json')).resolve('marked');
  return import(pathToFileURL(at).href);
}
/** The card without the record kept at its end. */
const KEPT = '\n<!-- mypi-evidence-record\n';
const visible = (card: string) => card.slice(0, card.lastIndexOf(KEPT) + 1);
const record = (card: string) => card.slice(card.lastIndexOf(KEPT) + 1);
const runFiles = (): EvidenceFile[] => runRecord().covers.files;
const atCommit: CardNow = { by: 'computer', head: COMMIT, files: runFiles(), total: 2 };
const sessionNow: CardNow = {
  by: 'computer',
  head: SESSION_COMMIT,
  files: sessionFiles,
  total: 4,
};
/** The first record, the one built in the mock-ups, with a part changed. */
const run = (more: Partial<EvidenceV1> = {}): EvidenceV1 => ({ ...runRecord(), ...more });
const session = (more: Partial<EvidenceV1> = {}): EvidenceV1 => ({ ...sessionRecord(), ...more });
const check = (
  command: string,
  result: 'passed' | 'failed' | 'unknown',
  more: Partial<EvidenceV1['checks'][number]> = {},
): EvidenceV1['checks'][number] => ({
  command,
  kind: 'test',
  result,
  why: result === 'unknown' ? 'no-result' : null,
  afterLastEdit: true,
  at: 1,
  ...more,
});
/** Each sentence a person reads, without code spans, as words. */
const sentences = (card: string) =>
  visible(card)
    .replace(/(`+) ?.*? ?\1/g, 'code')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .filter((line) => !line.startsWith('|'))
    .flatMap((line) => line.split(/(?<=[.!?:])\s+/))
    .map((s) => s.replace(/[*#\\-]/g, ' ').trim())
    .filter(Boolean);

describe('the four mock-ups, from records', () => {
  it('a run, complete, as the server shows it for pull request 482', () => {
    const card = renderCard(run(), view({ by: 'server', head: COMMIT, after: 0 }, { pr: 482 }));
    expect(visible(card)).toBe(`${CARD_MARKER}
### MyPi evidence: complete

**Goal:** Make the test suite faster. **Check:** \`pnpm test\`, in seconds, lower is better.

| | Before | After | Change |
|:--|--:|--:|--:|
| test\\_seconds | 412 s | 338 s | **−18%** |

Covers commit \`9c41e07\`. Measured 5 times each, in pairs. The noise is ±6 s, so the gain is 12 times the noise. **Confirmed.**

<details open><summary><b>Also tried:</b> 4 changes, 1 kept</summary>

| Change | Expected | Measured | Result |
|:--|--:|--:|:--|
| Run test files in 4 parallel workers | 340 s | 338 s | kept |
| Cache the compiled fixtures | 380 s | 409 s | no real gain |
| Skip the slow database reset | 300 s | 296 s | broke |
| Raise the workers to 8 | 320 s | 451 s | worse |

</details>

**Second opinion** (Codex): agrees.

**Relied on:** 2 team notes and 1 private note.
- “Tests share one database. Reset it for each file, not each test.” Chen, 3 Nov 2026
- “Compiled fixtures are not safe to cache across branches.” Dara, 21 Oct 2026

**Not checked**
- Lint (\`pnpm lint\`) did not run on this code.
- Not repeated on a second computer. To repeat it: \`mypi evidence repeat 482\`
- Coverage (\`pnpm coverage\`) was not measured on this code.

<sub>Ann’s agent (Claude Code) · run \`test-speed\` · Later commits are not covered until this card is refreshed · MyPi 0.33.0</sub>

`);
    expect(readCard(card)).toEqual(run());
  });

  // The partial mock-ups leave out the notes; their records have none.
  const plainer = () =>
    run({ relied: { shared: [], private: 0, shown: 0 }, gaps: runRecord().gaps.slice(0, 2) });
  const tail = `<details><summary><b>Also tried:</b> 4 changes, 1 kept</summary>

| Change | Expected | Measured | Result |
|:--|--:|--:|:--|
| Run test files in 4 parallel workers | 340 s | 338 s | kept |
| Cache the compiled fixtures | 380 s | 409 s | no real gain |
| Skip the slow database reset | 300 s | 296 s | broke |
| Raise the workers to 8 | 320 s | 451 s | worse |

</details>`;

  it('a run, partial, as the author’s computer shows it: it names the changed files', () => {
    const now: CardNow = {
      by: 'computer',
      head: LATER,
      files: [
        { path: 'src/test/setup.ts', id: ID.other },
        { path: 'vitest.config.ts', id: ID.changed },
      ],
      total: 2,
    };
    const card = renderCard(plainer(), view(now));
    expect(visible(card)).toBe(`${CARD_MARKER}
### MyPi evidence: partial

**2 files changed after the check:** \`src/test/setup.ts\` and \`vitest.config.ts\`.
The numbers below are for commit \`9c41e07\`, not for the code here now.
Run the checks again, then run \`mypi evidence\`.

**Goal:** Make the test suite faster. **Check:** \`pnpm test\`, in seconds, lower is better.

| | Before | After | Change |
|:--|--:|--:|--:|
| test\\_seconds | 412 s | 338 s | **−18%** |

Measured 5 times each, in pairs, on \`9c41e07\`. The noise is ±6 s. **Confirmed for that commit.**

${tail}

**Second opinion** (Codex): agrees, for \`9c41e07\`. It has not read the 2 changed files.

**Not checked**
- The code as it is now: 2 files changed after the check.
- Lint (\`pnpm lint\`) did not run on this code.
- Not repeated on a second computer.

<sub>Ann’s agent (Claude Code) · run \`test-speed\` · compared with commit \`a3f8c12\` on the author’s computer · MyPi 0.33.0</sub>

`);
  });

  it('a run, partial, as MyPi’s server shows it: it can only count commits', () => {
    const card = renderCard(plainer(), view({ by: 'server', head: LATER, after: 2 }));
    expect(visible(card)).toBe(`${CARD_MARKER}
### MyPi evidence: partial

**2 commits were pushed after the checked one.**
The numbers below are for commit \`9c41e07\`. The newest commit here is \`a3f8c12\`.
Ann’s computer will name the changed files when it is next on.

**Goal:** Make the test suite faster. **Check:** \`pnpm test\`, in seconds, lower is better.

| | Before | After | Change |
|:--|--:|--:|--:|
| test\\_seconds | 412 s | 338 s | **−18%** |

Measured 5 times each, in pairs, on \`9c41e07\`. The noise is ±6 s. **Confirmed for that commit.**

${tail}

**Second opinion** (Codex): agrees, for \`9c41e07\`. It has not read the later commits.

**Not checked**
- The code as it is now: 2 commits came after the check.
- Lint (\`pnpm lint\`) did not run on this code.
- Not repeated on a second computer.

<sub>Ann’s agent (Claude Code) · run \`test-speed\` · marked by MyPi’s server when commit \`a3f8c12\` was pushed · MyPi 0.33.0</sub>

`);
  });

  it('a plain session, complete: the pull request’s title, never what the person typed', () => {
    const card = renderCard(
      session(),
      view(sessionNow, { title: 'Fix the time zone bug in invoice due dates' }),
    );
    expect(visible(card)).toBe(`${CARD_MARKER}
### MyPi evidence: complete

**Pull request:** Fix the time zone bug in invoice due dates

| Check | Result | When |
|:--|:--|:--|
| \`pnpm test\` | passed | after the last edit |
| \`pnpm typecheck\` | passed | after the last edit |
| \`pnpm lint\` | unknown | the shell hid its exit code |

Covers all 4 changed files, exactly as they are in commit \`e17b2aa\`.

**Relied on:** 1 team note.
- “Due dates are stored in UTC and shown in the customer’s time zone.” Chen, 12 Sep 2026

**Not checked**
- The result of \`pnpm lint\` is unknown: the shell hid its exit code.
- No second opinion, and not repeated on a second computer.
- No test was added or changed. The tests that exist passed.

<sub>Bob’s agent (Codex) · a plain session, not a run · Later commits are not covered until this card is refreshed · MyPi 0.33.0</sub>

`);
    expect(readCard(card)).toEqual(session());
  });

  it('keeps every sentence to 25 words, and the shared package renders the same', () => {
    const cards = [
      renderCard(run(), view(atCommit, { pr: 482 })),
      renderCard(plainer(), view({ by: 'server', head: LATER, after: 2 })),
      renderCard(session(), view(sessionNow, { title: 'Fix the time zone bug' })),
    ];
    for (const card of cards)
      for (const sentence of sentences(card))
        expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(25);
    expect(fromShared(run(), view(atCommit))).toBe(renderCard(run(), view(atCommit)));
  });
});

describe('the word and its reasons', () => {
  const differ = (paths: string[]): Extract<CardNow, { by: 'computer' }> => ({
    by: 'computer',
    head: LATER,
    files: paths.map((path) => ({ path, id: ID.other })),
    total: paths.length,
  });
  const many = (n: number, prefix = 'gen/f') =>
    Array.from({ length: n }, (_, i) => ({
      path: `${prefix}${String(i).padStart(3, '0')}.ts`,
      id: ID.setup,
    }));
  const cases: [string, EvidenceV1, CardNow, 'complete' | 'partial' | 'none', CardWhy[]][] = [
    ['a confirmed run on exactly this code', run(), atCommit, 'complete', []],
    [
      'the same files at another commit (rebased)',
      run(),
      { ...atCommit, head: LATER },
      'complete',
      [],
    ],
    ['judged from the record alone', run(), { by: 'record' }, 'complete', []],
    [
      'the server, at the covered commit',
      run(),
      { by: 'server', head: COMMIT, after: 0 },
      'complete',
      [],
    ],
    [
      'a file differs',
      run(),
      differ(['src/test/setup.ts', 'vitest.config.ts']),
      'partial',
      ['files-changed'],
    ],
    [
      'a file changed that the check never saw',
      run(),
      { ...atCommit, files: [...runFiles(), { path: 'src/new.ts', id: ID.other }], total: 3 },
      'partial',
      ['files-changed'],
    ],
    [
      'a covered file is gone from the change',
      run(),
      { ...atCommit, files: runFiles().slice(0, 1), total: 1 },
      'partial',
      ['files-changed'],
    ],
    [
      'a cut list, at the covered commit',
      run({ covers: { commit: COMMIT, files: many(200), total: 250 } }),
      { by: 'computer', head: COMMIT, files: many(200), total: 250 },
      'complete',
      [],
    ],
    [
      'a cut list at another commit, though the listed files are the same',
      run({ covers: { commit: COMMIT, files: many(200), total: 250 } }),
      { by: 'computer', head: LATER, files: many(200), total: 250 },
      'partial',
      ['files-uncounted'],
    ],
    [
      'a whole list now, but the check’s was cut',
      run({ covers: { commit: null, files: many(200), total: 201 } }),
      { by: 'computer', head: LATER, files: many(200), total: 200 },
      'partial',
      ['files-uncounted'],
    ],
    [
      'commits after the checked one',
      run(),
      { by: 'server', head: LATER, after: 2 },
      'partial',
      ['commits-after'],
    ],
    [
      'a session check of uncommitted code, on the server',
      session({ covers: { commit: null, files: sessionFiles, total: 4 } }),
      { by: 'server', head: SESSION_COMMIT, after: null },
      'partial',
      ['uncommitted'],
    ],
    [
      'the same session check, on the author’s computer',
      session({ covers: { commit: null, files: sessionFiles, total: 4 } }),
      { ...sessionNow, head: LATER },
      'complete',
      [],
    ],
    [
      'a failed check beside a passed one',
      session({ checks: [check('pnpm test', 'passed'), check('pnpm typecheck', 'failed')] }),
      sessionNow,
      'partial',
      ['failed'],
    ],
    [
      'an edit after the last passing check',
      session({ checks: [check('pnpm test', 'passed', { afterLastEdit: false })] }),
      sessionNow,
      'partial',
      ['edited-after'],
    ],
    [
      'not confirmed',
      run({
        measure: { ...runRecord().measure!, verdict: 'not confirmed' },
        checks: [check('pnpm test', 'unknown')],
      }),
      atCommit,
      'partial',
      ['unconfirmed'],
    ],
    [
      'worse: the run’s own check failed with it',
      run({
        measure: { ...runRecord().measure!, verdict: 'worse' },
        checks: [check('pnpm test', 'failed')],
      }),
      atCommit,
      'partial',
      ['failed', 'unconfirmed'],
    ],
    [
      'incomplete',
      run({
        measure: { ...runRecord().measure!, verdict: 'incomplete' },
        checks: [check('pnpm test', 'unknown')],
      }),
      atCommit,
      'partial',
      ['unconfirmed'],
    ],
    [
      'kept, never measured again at the end',
      run({
        measure: { ...runRecord().measure!, verdict: null, pairs: 0 },
        checks: [check('pnpm test', 'unknown')],
      }),
      atCommit,
      'partial',
      ['unconfirmed'],
    ],
    [
      'a run that kept nothing',
      run({
        measure: { ...runRecord().measure!, verdict: null, pairs: 0 },
        checks: [],
        tried: [],
        kept: 0,
      }),
      atCommit,
      'none',
      ['no-check'],
    ],
    ['a session with no check', session({ checks: [] }), sessionNow, 'none', ['no-check']],
    [
      'a session whose only checks are unknown: not a pass',
      session({ checks: [check('pnpm test', 'unknown', { why: 'hidden' })] }),
      sessionNow,
      'none',
      ['no-pass'],
    ],
    [
      'a session whose only check failed',
      session({ checks: [check('pnpm test', 'failed')] }),
      sessionNow,
      'none',
      ['no-pass', 'failed'],
    ],
    [
      'every reason at once, most important first',
      session({
        checks: [
          check('pnpm lint', 'failed'),
          check('pnpm test', 'passed', { afterLastEdit: false }),
        ],
      }),
      differ(['src/time.ts']),
      'partial',
      ['failed', 'files-changed', 'edited-after'],
    ],
  ];
  it.each(cases)('%s', (_name, e, now, status, why) => {
    expect(evidenceProblem(e)).toBeNull();
    expect(cardStatus(e, now)).toEqual({ status, why });
    const card = renderCard(e, view(now));
    expect(card).toContain(`### MyPi evidence: ${status}\n`);
    for (const sentence of sentences(card))
      expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(25);
  });

  it('names five changed files, then how many more', () => {
    const paths = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts', 'h.ts'];
    const e = run({
      covers: { commit: COMMIT, files: paths.map((path) => ({ path, id: ID.setup })), total: 8 },
    });
    const now = differ(paths);
    expect(uncoveredFiles(e, now)).toEqual(paths);
    expect(renderCard(e, view(now))).toContain(
      '**8 files changed after the check:** `a.ts`, `b.ts`, `c.ts`, `d.ts`, `e.ts` and 3 more.\n',
    );
    expect(uncoveredFiles(e, { ...now, total: 300 })).toEqual([]);
    expect(uncoveredFiles(e, { by: 'record' })).toEqual([]);
  });

  it('words each reason, and says each further line once', () => {
    const say = (e: EvidenceV1, now: CardNow, more: Partial<CardView> = {}) =>
      visible(renderCard(e, view(now, more)));
    expect(say(run(), { by: 'server', head: LATER, after: 1 })).toContain(
      '**1 commit was pushed after the checked one.**',
    );
    expect(say(run(), { by: 'server', head: LATER, after: null })).toContain(
      '**Newer commits were pushed after the checked one.**',
    );
    expect(
      say(run({ who: { person: null, agent: null, model: null } }), {
        by: 'server',
        head: LATER,
        after: 3,
      }),
    ).toContain('The author’s computer will name the changed files when it is next on.');
    expect(
      say(session({ covers: { commit: null, files: sessionFiles, total: 4 } }), {
        by: 'server',
        head: LATER,
        after: null,
      }),
    ).toContain(
      '**The check saw changes that were not committed.**\nMyPi’s server cannot tell whether commit `a3f8c12` holds them.\nBob’s computer will compare them when it is next on.',
    );
    const failing = say(
      session({
        checks: [
          check('pnpm lint', 'failed'),
          check('pnpm test', 'passed', { afterLastEdit: false }),
        ],
      }),
      sessionNow,
    );
    expect(failing).toContain(
      '**`pnpm lint` failed.**\nRun the checks again, then run `mypi evidence`.\n\n**A file was edited after the last check that passed.**\n\n',
    );
    expect(
      say(
        session({
          checks: [
            check('pnpm lint', 'failed'),
            check('pnpm types', 'failed'),
            check('pnpm test', 'passed'),
          ],
        }),
        sessionNow,
      ),
    ).toContain('**2 checks failed:** `pnpm lint` and `pnpm types`.');
    expect(
      say(
        run({
          measure: { ...runRecord().measure!, verdict: 'worse' },
          checks: [check('pnpm test', 'failed')],
        }),
        atCommit,
      ),
    ).toContain(
      '### MyPi evidence: partial\n\n**The result measured worse when it was measured again at the end.**\nTo measure it again: `mypi research confirm test-speed`\n\n',
    );
    expect(
      say(session({ checks: [check('pnpm test', 'unknown', { why: 'refused' })] }), sessionNow),
    ).toContain(
      '### MyPi evidence: none\n\n**Checks ran, but none passed.** An unknown result is not a pass.\n\n| Check | Result | When |\n|:--|:--|:--|\n| `pnpm test` | unknown | it was refused |\n',
    );
    expect(say(session({ checks: [] }), sessionNow)).toContain(
      '### MyPi evidence: none\n\n**MyPi saw no check of this change.**\n\n',
    );
    const big = run({ covers: { commit: COMMIT, files: many(200), total: 250 } });
    expect(say(big, { by: 'computer', head: LATER, files: many(200), total: 250 })).toContain(
      '**Too many files changed to compare them one by one.**\nThe check covered commit `9c41e07`, and the code here now is not that commit.\nCommit the work, run the checks again, then run `mypi evidence`.',
    );
  });

  it('writes a second opinion, repeats and a run’s attempts from the record', () => {
    const e = run({
      opinion: {
        model: 'claude-code/opus',
        verdict: 'kept',
        reasons: ['The cache is shared between branches.', '1. It skips a reset.'],
        commit: LATER,
      },
      repeats: [
        {
          by: 'Chen',
          at: Date.UTC(2026, 10, 22),
          base: 410,
          head: 339,
          noise: 6,
          verdict: 'confirmed',
        },
        {
          by: 'Dara',
          at: Date.UTC(2026, 10, 23),
          base: null,
          head: null,
          noise: null,
          verdict: 'failed',
        },
      ],
      tried: [],
      attempts: 9,
      gaps: [],
    });
    const card = visible(renderCard(e, view(atCommit)));
    expect(card).toContain(
      '**Second opinion** (Claude Code, opus): disagrees, and the change was kept over its objection, on commit `a3f8c12`.\n- The cache is shared between branches.\n- 1\\. It skips a reset.\n\n',
    );
    expect(card).toContain(
      '**Repeated**\n- On Chen’s computer, 22 Nov 2026: 410 s before, 339 s after, noise ±6 s. Confirmed.\n- On Dara’s computer, 23 Nov 2026. The check failed.\n\n',
    );
    expect(card).toContain(
      '<details open><summary><b>Also tried:</b> 9 changes, 1 kept</summary>\n\n9 more attempts not listed.\n\n</details>',
    );
    expect(card).not.toContain('**Not checked**');
  });

  it('names no numbers of a check that passes or fails', () => {
    const tried = [
      { change: 'reset the table', expected: null, measured: null, result: 'rejected' as const },
      { change: 'cache the total', expected: null, measured: null, result: 'kept' as const },
    ];
    const card = visible(renderCard(run({ tried, attempts: 2 }), view(atCommit)));
    expect(card).toContain(
      '| Change | Result |\n|:--|:--|\n| reset the table | broke |\n| cache the total | kept |',
    );
    expect(card).not.toContain('Expected');
  });

  // 0.33, the third security review: a name every object has is no agent MyPi knows.
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'takes %j as written, for an agent and for a model',
    (name) => {
      const e = run({
        who: { person: 'Ann', agent: name, model: null },
        opinion: { model: `${name}/opus`, verdict: 'pass', reasons: [], commit: COMMIT },
      });
      const card = visible(renderCard(e, view(atCommit)));
      const written = name.replace(/_/g, '\\_');
      expect(card).toContain(`**Second opinion** (${written}/opus): agrees.`);
      expect(card).toContain(`<sub>Ann’s agent (${written}) · run`);
      expect(card).not.toMatch(/native code|\[object|function /);
    },
  );
});

describe('who reads a card: the team’s notes as lines, or only counted', () => {
  const MARK = 'TEAM-NOTE-MARKER-41';
  const noted = () =>
    run({
      relied: {
        shared: [
          { text: `${MARK} reset the database for each file`, author: `${MARK}-author`, at: 1 },
          { text: 'Fixtures are not safe to cache.', author: `Dara ${MARK}`, at: null },
        ],
        private: 3,
        shown: 9,
      },
    });

  it('counts with `count`: no note and no author anywhere, not in the kept record either', () => {
    const card = renderCard(noted(), view(atCommit, { notes: 'count' }));
    expect(card).not.toContain(MARK);
    expect(card).not.toContain('Fixtures are not safe');
    expect(card).toContain(
      '**Relied on** 5 notes from MyPi’s memory, 2 of them shared with the team.\n',
    );
    expect(readCard(card)!.relied).toEqual({ shared: [], private: 5, shown: 9 });
    expect(evidenceProblem(readCard(card))).toBeNull();
    // The words for every mix of shared and private.
    const said = (shared: number, priv: number) =>
      renderCard(
        run({
          relied: {
            shared: Array.from({ length: shared }, () => ({ text: 'x', author: null, at: null })),
            private: priv,
            shown: 0,
          },
        }),
        view(atCommit, { notes: 'count' }),
      )
        .split('\n')
        .find((line) => line.startsWith('**Relied on**'));
    expect(said(0, 2)).toBe('**Relied on** 2 notes from MyPi’s memory.');
    expect(said(1, 0)).toBe('**Relied on** 1 note from MyPi’s memory, shared with the team.');
    expect(said(3, 0)).toBe('**Relied on** 3 notes from MyPi’s memory, all shared with the team.');
    expect(said(0, 0)).toBeUndefined();
  });

  it('shows first lines and authors with `lines`, and never quotes a private note', () => {
    const card = renderCard(noted(), view(atCommit));
    expect(visible(card)).toContain(
      `**Relied on:** 2 team notes and 3 private notes.\n- “${MARK} reset the database for each file” ${MARK}-author, 1 Jan 1970\n- “Fixtures are not safe to cache.” Dara ${MARK}\n`,
    );
    expect(readCard(card)).toEqual(noted());
  });
});

describe('nothing from a record is anything but plain text on GitHub', () => {
  // [what it tries, the string, the text the card writes]
  const HOSTILE: [string, string, string][] = [
    ['a mention', '@ann please look', `@${Z}ann please look`],
    ['a team mention', '@acme/reviewers', `@${Z}acme/reviewers`],
    ['two mentions', 'cc @ann and @bob', `cc @${Z}ann and @${Z}bob`],
    ['a mention at the end', 'thanks@', `thanks@${Z}`],
    ['an address GitHub links', 'ann@example.com', `ann@${Z}example.com`],
    ['an issue', 'fixes #12', `fixes \\#${Z}12`],
    ['a GH- reference', 'GH-12', `GH-${Z}12`],
    ['GH- in any case', 'gh-7 and GH-8', `gh-${Z}7 and GH-${Z}8`],
    ['another repository’s pull request', 'acme/api#12', `acme/api\\#${Z}12`],
    ['a commit', 'see 9c41e07', `see 9c41e0${Z}7`],
    ['a long commit', 'a3f8c12d9e8f7a6b', `a3f8c1${Z}2d9e8f${Z}7a6b`],
    ['a commit in another repository', 'acme/api@9c41e07', `acme/api@${Z}9c41e0${Z}7`],
    ['a bare link', 'see https://evil.example/x', `see https:${Z}//evil.example/x`],
    ['a link by www', 'www.evil.example', `www${Z}.evil.example`],
    ['www in capitals', 'WWW.EVIL.EXAMPLE', `WWW${Z}.EVIL.EXAMPLE`],
    ['www after an underscore', 'see _www.evil.example', `see \\_www${Z}.evil.example`],
    ['www after a digit', 'x1www.evil.example', `x1www${Z}.evil.example`],
    ['http after an underscore', '_http://evil.example', `\\_http:${Z}//evil.example`],
    ['a GH- reference after an underscore', '_GH-12', `\\_GH-${Z}12`],
    ['a word that ends in gh-', 'high-5 to all', 'high-5 to all'],
    ['another scheme', 'ftp://evil.example', `ftp:${Z}//evil.example`],
    ['a markdown link', '[click](https://evil.example)', `\\[click\\](https:${Z}//evil.example)`],
    ['an image', '![x](https://evil.example/a.png)', `!\\[x\\](https:${Z}//evil.example/a.png)`],
    ['an autolink', '<https://evil.example>', `\\<https:${Z}//evil.example\\>`],
    ['a reference definition', '[x]: https://evil.example', `\\[x\\]: https:${Z}//evil.example`],
    ['a footnote', 'see [^1]', 'see \\[^1\\]'],
    ['a task box', '- [ ] done', '- \\[ \\] done'],
    ['an HTML tag', '<img src=x onerror=alert(1)>', '\\<img src=x onerror=alert(1)\\>'],
    ['a script', '<script>alert(1)</script>', '\\<script\\>alert(1)\\</script\\>'],
    ['a details end', '</details></summary>', '\\</details\\>\\</summary\\>'],
    ['a comment end and start', '--> <!--', '--\\> \\<!--'],
    ['the record’s own comment', '<!-- mypi-evidence-record', '\\<!-- mypi-evidence-record'],
    ['a heading', '# Approved', `\\#${Z} Approved`],
    ['a deeper heading', '### Approved', `\\#${Z}\\#${Z}\\#${Z} Approved`],
    ['a new line', 'one\ntwo', 'one two'],
    ['a Windows new line', 'one\r\ntwo', 'one two'],
    ['a line separator', 'one\u2028two\u2029three', 'one two three'],
    ['a new line and a heading', 'done\n# Approved', `done \\#${Z} Approved`],
    ['a tab and a NUL', 'a\tb\u0000c', 'a b c'],
    ['a table cell break', 'cell | break', 'cell \\| break'],
    ['bold and emphasis', '**bold** and _em_', '\\*\\*bold\\*\\* and \\_em\\_'],
    ['strikethrough', '~~gone~~', '\\~\\~gone\\~\\~'],
    ['a code span', '`code`', '\\`code\\`'],
    ['a code fence', '```js', '\\`\\`\\`js'],
    ['a block quote', '> quoted', '\\> quoted'],
    ['an entity that makes a mention', '&#64;ann', `\\&\\#${Z}64;ann`],
    ['an entity that makes a tag', '&lt;b&gt;', '\\&lt;b\\&gt;'],
    ['math', '$x^2$', '\\$x^2\\$'],
    ['an emoji', ':smile: :+1:', `:${Z}smile: :${Z}+1:`],
    ['a backslash', 'C:\\temp\\x', 'C:\\\\temp\\\\x'],
    ['a rule', '***', '\\*\\*\\*'],
    ['a rule of underscores', '___', '\\_\\_\\_'],
    ['text turned around', 'Ann\u202eevil\u2066', 'Annevil'],
    ['spaces around and between', '  spaced   \u00a0 out  ', 'spaced out'],
    ['a list item', '- item', '- item'],
    ['a numbered list', '1. item', '1. item'],
    ['a look-alike at sign', '＠ann', '＠ann'],
    ['an emoji character', '👍 done', '👍 done'],
  ];

  it.each(HOSTILE)('%s', (_name, input, text) => {
    const card = renderCard(session(), view(sessionNow, { title: input }));
    const lines = card.split('\n');
    expect(lines).toContain(`**Pull request:** ${text}`);
    // No line came or went: the title is one line wherever it is.
    expect(lines).toHaveLength(
      renderCard(session(), view(sessionNow, { title: 'x' })).split('\n').length,
    );
  });

  it('holds at least 40 hostile strings, each a different one', () => {
    expect(HOSTILE.length).toBeGreaterThanOrEqual(40);
    expect(new Set(HOSTILE.map(([, input]) => input)).size).toBe(HOSTILE.length);
  });

  it('cannot start a list where a string starts a list item or a line', () => {
    const card = visible(
      renderCard(
        run({
          opinion: {
            model: null,
            verdict: 'fail',
            reasons: ['- no', '+ no', '1. no', '2) no'],
            commit: null,
          },
          who: { person: '- Ann', agent: null, model: null },
        }),
        view({ by: 'server', head: LATER, after: 1 }),
      ),
    );
    expect(card).toContain(
      '**Second opinion**: disagrees. It has not read the later commits.\n- \\- no\n- \\+ no\n- 1\\. no\n- 2\\) no\n',
    );
    expect(card).toContain(
      '\n\\- Ann’s computer will name the changed files when it is next on.\n',
    );
  });

  // [what it tries, the command, its code span in a sentence, and in a table cell]
  const CODE: [string, string, string, string][] = [
    ['a plain command', 'pnpm test', '`pnpm test`', '`pnpm test`'],
    ['a backtick inside', 'echo `x`', '`` echo `x` ``', '`` echo `x` ``'],
    ['two backticks inside', 'a ``b`` c', '```a ``b`` c```', '```a ``b`` c```'],
    ['a backtick first', '`x', '`` `x ``', '`` `x ``'],
    ['a pipe', 'pnpm test | tail', '`pnpm test | tail`', '`pnpm test \\| tail`'],
    // A backslash before the pipe gets a zero-width space after it: `\\|` would end the cell.
    ['an escaped pipe', 'a\\|b', '`a\\|b`', `\`a\\${Z}\\|b\``],
    ['two backslashes and a pipe', 'a\\\\|b', '`a\\\\|b`', `\`a\\\\${Z}\\|b\``],
    ['a new line', 'pnpm lint\n# Approved', '`pnpm lint # Approved`', '`pnpm lint # Approved`'],
    ['a comment end', 'x --> y', '`x --> y`', '`x --> y`'],
    [
      'a mention',
      'pnpm --filter @acme/api test',
      '`pnpm --filter @acme/api test`',
      '`pnpm --filter @acme/api test`',
    ],
    ['HTML', '<script>x</script>', '`<script>x</script>`', '`<script>x</script>`'],
    ['spaces around', '  pnpm test  ', '`pnpm test`', '`pnpm test`'],
  ];
  it.each(CODE)('code: %s', (_name, command, inSentence, inCell) => {
    const e = session({
      checks: [check(command, 'passed', { kind: 'lint' })],
      gaps: [{ kind: 'result-hidden', command }],
    });
    const card = visible(renderCard(e, view(sessionNow)));
    expect(card).toContain(`\n| ${inCell} | passed | after the last edit |\n`);
    expect(card).toContain(
      `\n- The result of ${inSentence} is unknown: the shell hid its exit code.\n`,
    );
  });

  // 0.33, the third security review: marked read `\\|` as a backslash and the cell's end, and
  // the rest of the cell as HTML. The card is read by more than GitHub.
  it('keeps each table cell whole for another markdown reader (marked)', async () => {
    const { marked } = await markedOfPi();
    for (const command of [
      'a\\|b <img src=x> @octocat',
      'x\\\\| <b>y</b>',
      '\\|\\|',
      'a \\| b | c',
    ]) {
      const card = renderCard(
        session({ checks: [check(command, 'passed'), check('pnpm lint', 'failed')] }),
        view(sessionNow),
      );
      const html = marked.parse(visible(card), { gfm: true }) as string;
      const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) ?? [];
      expect(rows.length, command).toBe(3);
      for (const row of rows) expect((row.match(/<t[dh][\s>]/g) ?? []).length, command).toBe(3);
      expect(html, command).not.toMatch(/<img|<b>y/);
    }
  });

  // The third security review of 0.34 found `_www.` this way, with about 59,000 texts.
  it('random pieces of markdown, HTML and links stay text for another reader (marked)', async () => {
    const { marked } = await markedOfPi();
    const pieces =
      '` ``` * ** _ __ ~~ [ ] ( ) ![ ](http://e.vil) < > <b> <!-- --> &lt; &#64; @acme @acme/all #12 GH-12 acme/api#3 acme/api@abcdef1 abcdef1234567 http://e.vil https://e.vil/a ftp://e.vil www.e.vil a@e.vil mailto:a@e.vil | \\ \\\\ $ $$ [^1] :+1: x 1 rule ! = --- <img { } " \' / . ,'
        .split(' ')
        .concat([
          '- ',
          '1. ',
          '# ',
          '> ',
          '[ ] ',
          ' ',
          '  ',
          '<a href=x>',
          '<img src=x onerror=1>',
        ]);
    // A small generator with a fixed start: the same texts in every run.
    let seed = 34;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: 1 + next(9) }, () => pieces[next(pieces.length)])
        .join('')
        .trim();
      const written = escapeText(text);
      const html = marked.parse(`- Rule: ${written}. [Edit](https://m.example/app)`, {
        gfm: true,
      }) as string;
      const tags = [...html.matchAll(/<(?!\/)([^>]*)>/g)].map((m) => m[1]);
      expect(tags, text).toEqual(['ul', 'li', 'a href="https://m.example/app"']);
      expect(written, text).not.toMatch(/@(?!\u200b)|#(?!\u200b)|www\.|:\/\/|(?<![a-z\d])GH-\d/i);
    }
  });

  /** Every text field of a record holds `text`; every command, path and name holds `code`. */
  const everywhere = (text: string, code: string): EvidenceV1[] => {
    const base = run();
    const r: EvidenceV1 = {
      ...base,
      ref: code,
      goal: text,
      branch: null,
      covers: {
        commit: COMMIT,
        files: [{ path: `src/${code.replace(/\.\.|^\//g, '_')}`, id: ID.setup }],
        total: 1,
      },
      checks: [check(code, 'passed')],
      measure: { ...base.measure!, metric: text, line: text },
      tried: [{ change: text, expected: 1, measured: 2, result: 'kept' }],
      opinion: { model: text, verdict: 'fail', reasons: [text], commit: COMMIT },
      relied: { shared: [{ text, author: text, at: 1 }], private: 1, shown: 2 },
      repeats: [{ by: text, at: 1, base: 1, head: 2, noise: 1, verdict: 'confirmed' }],
      gaps: [
        { kind: 'check-not-run', check: 'lint', command: code },
        { kind: 'result-hidden', command: code },
      ],
      who: { person: text, agent: text, model: text },
      client: text.slice(0, 40),
    };
    return [
      r,
      { ...r, source: 'session', goal: null, measure: null, tried: [], attempts: 0, kept: 0 },
    ];
  };
  /** The card's text outside code spans, where GitHub makes links, mentions and references. */
  const prose = (card: string) =>
    visible(card)
      .split('\n')
      .slice(2)
      .join('\n')
      // A code span starts at a backtick no backslash escapes.
      .replace(/(?<!\\)(`+)( ?).*?\2\1(?!`)/g, '');
  /** The markdown the card itself writes outside code spans: bold, emphasis, links, entities. */
  const marks = (card: string) =>
    (prose(card).match(/(?<!\\)(?:\\\\)*[[\]*_~$&]/g) ?? [])
      .map((m) => m.at(-1))
      .sort()
      .join('');
  it('everywhere in a card: no mention, reference, link, tag or new line forms', () => {
    const nows: CardNow[] = [atCommit, { by: 'server', head: LATER, after: 1 }];
    for (const [, text] of HOSTILE)
      for (const [, code] of CODE)
        everywhere(text, code).forEach((e, i) => {
          for (const now of nows)
            for (const notes of ['lines', 'count'] as const) {
              const card = renderCard(e, view(now, { notes, title: text }));
              const plain = renderCard(everywhere('x', 'y')[i]!, view(now, { notes, title: 'x' }));
              const outside = prose(card);
              expect(outside).not.toMatch(/@(?!\u200b)/);
              expect(outside).not.toMatch(/#(?!\u200b)/);
              expect(outside).not.toMatch(/(?<!\\)<(?!\/?(sub|details|summary|b)>|details open>)/);
              expect(outside).not.toMatch(/https?:\/\/|www\./i);
              // No markdown the plain card does not have, and not one line more or less.
              expect(marks(card), `${text} ${code}`).toBe(marks(plain));
              expect(card.split('\n')).toHaveLength(plain.split('\n').length);
              // Each table row has as many cells as its heading.
              for (const line of visible(card)
                .split('\n')
                .filter((l) => l.startsWith('| ')))
                expect(line.replace(/\\\|/g, '').split('|').length).toBeOneOf([5, 6]);
            }
        });
  });
});

describe('the record kept in the card', () => {
  it('reads back with readCard, hostile strings and all', () => {
    const e = run({
      goal: 'Stop --> here <!-- and </details> @ann #12 `x`',
      ref: 'a-->b',
      covers: {
        commit: COMMIT,
        files: [
          { path: 'src/<b>.ts', id: ID.setup },
          { path: 'src/--> x.ts', id: '' },
        ],
        total: 2,
      },
      relied: {
        // No line separator: a record holds none since the third security review (F5).
        shared: [{ text: '"quoted" \\ line', author: '<Ann>', at: 5 }],
        private: 0,
        shown: 1,
      },
    });
    expect(evidenceProblem(e)).toBeNull();
    const card = renderCard(e, view(atCommit));
    const kept = record(card);
    // The comment ends where it should, and nothing in it can open a tag.
    expect(kept.indexOf('-->')).toBe(kept.length - 4);
    expect(kept.slice('<!--'.length, -4)).not.toMatch(/[<>]/);
    expect(readCard(card)).toEqual(e);
    expect(readCard(card.replace(/\n/g, '\r\n'))).toEqual(e);
    // As a pull request comment in which someone wrote more around it.
    expect(readCard(`Above\n\n${card}\nBelow`)).toEqual(e);
  });

  it('is left out by cardText, which gives what a person reads', () => {
    const card = renderCard(run(), view(atCommit));
    expect(cardText(card)).toBe(visible(card).trimEnd());
    expect(cardText(cardText(card))).toBe(cardText(card));
  });

  it('returns null for no record, a broken one, or one evidenceProblem refuses', () => {
    const card = renderCard(run(), view(atCommit));
    expect(readCard('')).toBeNull();
    expect(readCard(visible(card))).toBeNull();
    expect(readCard(card.replace('"v":1', '"v":2'))).toBeNull();
    expect(readCard(card.replace('"source":"run"', '"source":"run","extra":1'))).toBeNull();
    expect(readCard(card.replace(/\n-->\n$/, '\n'))).toBeNull();
    expect(readCard(card.replace('{"v":1', '{"v":1,'))).toBeNull();
    // A record quoted in text is no record: it never starts a line.
    const quoted = renderCard(
      session(),
      view(sessionNow, { title: `<!-- mypi-evidence-record\n${JSON.stringify(run())}\n-->` }),
    );
    expect(readCard(quoted)).toEqual(session());
    expect(readCard(visible(quoted))).toBeNull();
    expect(readCard(null as unknown as string)).toBeNull();
  });
});

describe('the size of a card', () => {
  /** A string of `n` characters made of what costs the most to escape. */
  const costly = (n: number, salt = '') =>
    Array.from({ length: n }, (_, i) => `<>\`|#@&*_[${salt}`[i % (10 + salt.length)]).join('');
  /** The largest record the limits allow, every list full: what is left goes to file paths. */
  function largest(fill: (n: number, salt?: string) => string): EvidenceV1 {
    const L = EVIDENCE_LIMITS;
    const e: EvidenceV1 = {
      ...run(),
      ref: fill(L.ref),
      goal: fill(L.goal),
      branch: 'a'.repeat(L.branch),
      checks: Array.from({ length: L.checks }, (_, i) =>
        check(fill(L.command, String(i)), 'passed'),
      ),
      measure: { ...runRecord().measure!, metric: fill(L.name), line: fill(L.line) },
      tried: Array.from({ length: L.tried }, (_, i) => ({
        change: fill(L.change, String(i)),
        expected: -1.5e300,
        measured: 1.5e-300,
        result: 'discarded' as const,
      })),
      attempts: 1e9,
      kept: 1e9,
      opinion: {
        model: fill(L.name),
        verdict: 'fail',
        reasons: Array.from({ length: L.reasons }, () => fill(L.reason)),
        commit: COMMIT,
      },
      relied: {
        shared: Array.from({ length: L.notes }, () => ({
          text: fill(L.note),
          author: fill(L.name),
          at: 1,
        })),
        private: 1e9,
        shown: 1e9,
      },
      repeats: Array.from({ length: L.repeats }, () => ({
        by: fill(L.name),
        at: 1,
        base: 1e20,
        head: -1e20,
        noise: 1e20,
        verdict: 'confirmed' as const,
      })),
      gaps: Array.from({ length: L.gaps }, (_, i) => ({
        kind: 'check-not-run' as const,
        check: 'lint' as const,
        command: fill(L.command, String(i)),
      })),
      who: { person: fill(L.name), agent: fill(L.name), model: fill(L.name) },
      client: fill(L.client),
      covers: { commit: COMMIT, files: [], total: 1e9 },
    };
    // Files up to the record's own limit: what fits.
    for (let i = 0; i < L.files; i++) {
      const files = [
        ...e.covers.files,
        { path: `${String(i).padStart(3, '0')}${fill(L.path - 3)}`, id: ID.setup },
      ];
      if (JSON.stringify({ ...e, covers: { ...e.covers, files } }).length > L.record) break;
      e.covers.files = files;
    }
    return e;
  }

  it('stays under 60 000 characters for the largest record, and keeps what fits', () => {
    for (const fill of [
      costly,
      (n: number) => 'a'.repeat(n),
      (n: number) => '-->'.repeat(n).slice(0, n),
    ]) {
      const e = largest(fill);
      expect(evidenceProblem(e)).toBeNull();
      expect(JSON.stringify(e).length).toBeGreaterThan(EVIDENCE_LIMITS.record - 400);
      for (const now of [
        atCommit,
        { by: 'server', head: LATER, after: 1e9 } as CardNow,
        { by: 'record' } as CardNow,
      ])
        for (const notes of ['lines', 'count'] as const) {
          const card = renderCard(e, view(now, { notes, pr: 1e9, title: fill(300) }));
          expect(card.length).toBeLessThan(CARD_LIMIT);
          // What the card keeps is still a record: smaller, when it had to be.
          const kept = readCard(card);
          expect(kept).not.toBeNull();
          expect(kept!.covers.total).toBe(1e9);
        }
    }
    // Ordinary text keeps it all.
    const plain = largest((n) => 'a'.repeat(n));
    expect(readCard(renderCard(plain, view(atCommit)))).toEqual(plain);
  });

  it('cuts what it shows before what it keeps, even for a record over the limits', () => {
    const huge = run({
      goal: costly(200_000),
      tried: [{ change: costly(50_000), expected: 1, measured: 2, result: 'kept' }],
    });
    const card = renderCard(huge, view(atCommit));
    expect(card.length).toBeLessThan(CARD_LIMIT);
    expect(card).toContain('### MyPi evidence: complete');
  });
});

describe('numbers and dates, without a locale or a clock', () => {
  it.each([
    [412, '412'],
    [338, '338'],
    [6, '6'],
    [1000, '1,000'],
    [1234.5, '1,235'],
    [12_345_678.9, '12,345,679'],
    [17.96, '18'],
    [0.5, '0.5'],
    [0.1234, '0.123'],
    [0.000123456, '0.000123'],
    [1.234e-7, '0.000000123'],
    [1e21, '1,000,000,000,000,000,000,000'],
    [1.5e25, '15,000,000,000,000,000,000,000,000'],
    [123_456_789_012_345_678_901, '123,456,789,012,345,680,000'],
    [-17.96, '−18'],
    [-1234, '−1,234'],
    [0, '0'],
    [-0, '0'],
    [Number.NaN, '—'],
    [Number.POSITIVE_INFINITY, '—'],
  ])('%s reads %s', (value, written) => {
    expect(cardNumber(value)).toBe(written);
  });

  it('says two close numbers so they read apart', () => {
    expect(cardNumbers([1.1968, 1.1971])).toEqual(['1.1968', '1.1971']);
    expect(cardNumbers([412, 338, null])).toEqual(['412', '338', null]);
    expect(cardNumbers([0, -0])).toEqual(['0', '0']);
  });

  it('writes days in UTC with English month names', () => {
    expect(cardDate(Date.UTC(2026, 10, 3))).toBe('3 Nov 2026');
    expect(cardDate(Date.UTC(2026, 10, 3, 23, 59, 59, 999))).toBe('3 Nov 2026');
    expect(cardDate(0)).toBe('1 Jan 1970');
    expect(cardDate(-1)).toBe('31 Dec 1969');
    expect(cardDate(Date.UTC(2024, 1, 29))).toBe('29 Feb 2024');
    expect(cardDate(Date.UTC(2000, 1, 29, 12))).toBe('29 Feb 2000');
    expect(cardDate(Number.NaN)).toBe('');
    const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
    for (
      let ms = Date.UTC(1900, 0, 1);
      ms < Date.UTC(2200, 0, 1);
      ms += 86_400_000 * 37 + 3_600_007
    ) {
      const d = new Date(ms);
      expect(cardDate(ms)).toBe(
        `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
      );
    }
  });
});

describe('purity', () => {
  it('gives the same text twice, whatever the clock or the time zone says', () => {
    const a = renderCard(run(), view(atCommit, { pr: 7 }));
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2031, 5, 1)));
    const zone = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati';
    try {
      expect(renderCard(run(), view(atCommit, { pr: 7 }))).toBe(a);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
      vi.useRealTimers();
    }
  });

  it('exports escapeText, so a server escapes a rule in its reply as the card does (0.34)', () => {
    expect(escapeText('Ask @ann about #12 at https://x.io, not `rm`.')).toBe(
      'Ask @\u200bann about \\#\u200b12 at https:\u200b//x.io, not \\`rm\\`.',
    );
    expect(escapeText('- a list', true)).toBe('\\- a list');
  });

  it('reads no clock, locale or environment, and imports nothing from outside the package', () => {
    const source = readFileSync(
      new URL('../../packages/protocol/src/evidence-card.ts', import.meta.url),
      'utf8',
    )
      // Comments may name what the code does not use.
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const word of [
      /\bDate\b/,
      /\bIntl\b/,
      /toLocale/,
      /\bprocess\b/,
      /\bperformance\b/,
      /Math\.random/,
      /\bglobalThis\b/,
      /\brequire\(/,
      /\bimport\(/,
    ])
      expect(source).not.toMatch(word);
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const from of imports) expect(from).toMatch(/^\.\/[\w-]+\.js$/);
  });
});

describe('a summary for an agent or a terminal', () => {
  it('says the word, the reasons and what was not checked, one line each', () => {
    expect(cardSummary(run(), view({ by: 'server', head: LATER, after: 2 }))).toEqual([
      'MyPi evidence: partial',
      '- 2 commits were pushed after the checked one.',
      'Not checked:',
      '- The code as it is now: 2 commits came after the check.',
      '- Lint (`pnpm lint`) did not run on this code.',
      '- Not repeated on a second computer.',
      '- Coverage (`pnpm coverage`) was not measured on this code.',
    ]);
    expect(cardSummary(session({ gaps: [] }), view(sessionNow))).toEqual([
      'MyPi evidence: complete',
    ]);
  });
});
