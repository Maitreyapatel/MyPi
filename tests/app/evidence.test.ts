// Evidence in the app's pages (0.33, STEP1 E9): each state of the Evidence section, read from
// answers of `evidence/get` made by the real card functions, and the limit for remote use. Made-up
// people and a made-up repository: Ann, Bob, Chen, acme/api.
import { describe, expect, it } from 'vitest';
import { STANDING_POLICIES, type CardNow, type EvidenceV1 } from '@mypi/shared';
import { classOf, offeredOps, refusal } from '@mypi/remote';
import {
  postedView,
  type EvidenceChoice as TeamChoice,
  type EvidenceChoices,
  type EvidenceSent,
} from '@mypi/team';
import type { EvidenceAnswer as DaemonAnswer } from '../../apps/mypi/src/daemon/evidence-route.js';
import {
  cardMarkdown,
  checkRows,
  coversLine,
  isSent,
  noEvidenceLine,
  posting,
  sentLine,
  sessionShows,
  standing,
  summaryParts,
  webUrl,
  whyLine,
  type EvidenceAnswer,
  type EvidenceChoice,
  type EvidenceChoices as PageChoices,
  type EvidencePosted,
  type EvidenceSentAnswer,
} from '../../apps/web/src/evidence/evidence.js';
import {
  cardAlign,
  cardDetails,
  cardTokens,
  type CardToken,
} from '../../apps/web/src/card-text.js';
import { codeHere, evidenceAnswer, runRecord, sessionRecord } from '../helpers/evidence-cards.js';

const choiceOf = (patch: Partial<EvidenceChoice> = {}): EvidenceChoice => ({
  project: 'git:0a1b2c3d',
  name: 'api',
  choice: 'ask',
  default: 'ask',
  open: false,
  connected: true,
  offered: true,
  may: 'ask',
  off: null,
  ...patch,
});
/** What `evidence/get` answers, with the team plugin's part: posting is "ask each time". */
const answerOf = (
  e: EvidenceV1 | null,
  now: CardNow,
  more: Partial<EvidenceAnswer> = {},
): EvidenceAnswer => ({
  ...evidenceAnswer(e, now),
  posted: null,
  choice: choiceOf(),
  ready: true,
  ...more,
});
const here = codeHere;

describe('the answer the page reads is the one the computer gives', () => {
  it('as types: the route, with what the team plugin adds', () => {
    // A field the page reads that the computer stopped giving fails the type check here.
    type Team = { posted: ReturnType<typeof postedView>; choice: TeamChoice; ready: boolean };
    const asPage = (answer: DaemonAnswer & Team): EvidenceAnswer => answer;
    const choice = (c: TeamChoice): EvidenceChoice => c;
    const sent = (s: EvidenceSent & { choice: TeamChoice }): EvidenceSentAnswer => s;
    const choices = (c: EvidenceChoices): PageChoices => c;
    expect([asPage, choice, sent, choices].every((f) => typeof f === 'function')).toBe(true);
  });
});

describe('the Evidence section, state by state', () => {
  it('complete: the word alone, what it covers, its checks and what nobody checked', () => {
    const e = runRecord();
    const answer = answerOf(e, here(e));
    expect(answer.status).toBe('complete');
    expect(whyLine(answer)).toBeNull();
    expect(coversLine(e)).toBe('Covers commit `9c41e07`, 2 changed files.');
    expect(checkRows(e)).toEqual([
      { command: 'pnpm test', result: 'passed', tone: 'good', note: null },
    ]);
    // "Not checked" in the card's own words.
    expect(summaryParts(answer.summary).notChecked).toEqual([
      'Lint (`pnpm lint`) did not run on this code.',
      'Not repeated on a second computer.',
      'Coverage (`pnpm coverage`) was not measured on this code.',
    ]);
    expect(cardMarkdown(answer.card!)).toContain('**Not checked**\n- Lint (`pnpm lint`)');
  });

  it('partial: one sentence on why, the card’s first reason', () => {
    const e = runRecord();
    const answer = answerOf(e, here(e, true));
    expect(answer.status).toBe('partial');
    expect(whyLine(answer)).toBe('1 file changed after the check: `src/test/setup.ts`.');
    expect(summaryParts(answer.summary).notChecked[0]).toBe(
      'The code as it is now: 1 file changed after the check.',
    );
    // A failed check makes it partial too, and says so first.
    const failed: EvidenceV1 = {
      ...sessionRecord(),
      checks: [
        ...sessionRecord().checks,
        { ...sessionRecord().checks[0]!, command: 'pnpm e2e', result: 'failed' },
      ],
    };
    const session = answerOf(failed, here(failed));
    expect(session.status).toBe('partial');
    expect(whyLine(session)).toBe('`pnpm e2e` failed.');
  });

  it("a session: covered files, each check's result, and why one is unknown", () => {
    const e = sessionRecord();
    expect(coversLine(e)).toBe('Covers commit `e17b2aa`, 4 changed files.');
    expect(coversLine({ ...e, covers: { ...e.covers, commit: null } })).toBe(
      'Covers 4 changed files, not committed yet.',
    );
    expect(checkRows(e).map((c) => [c.command, c.result, c.tone, c.note])).toEqual([
      ['pnpm test', 'passed', 'good', null],
      ['pnpm typecheck', 'passed', 'good', null],
      ['pnpm lint', 'unknown', 'muted', 'the shell hid its exit code'],
    ]);
    const before = { ...e.checks[0]!, afterLastEdit: false };
    expect(checkRows({ ...e, checks: [before] })[0]!.note).toBe('before the last edit');
    // The page shows the section only for a session that ran a check.
    expect(sessionShows(answerOf(e, here(e)))).toBe(true);
    expect(sessionShows(answerOf({ ...e, checks: [] }, here(e)))).toBe(false);
    expect(sessionShows(answerOf(null, { by: 'record' }))).toBe(false);
    expect(sessionShows(null)).toBe(false);
  });

  it('none, or no evidence at all: one sentence, never an empty box', () => {
    const e = runRecord();
    const none = answerOf({ ...e, checks: [], measure: null }, here(e));
    expect(none.status).toBe('none');
    expect(noEvidenceLine(none, { kept: 0 })).toBe('No evidence: this run kept no change.');
    expect(noEvidenceLine(none, { kept: 1 })).toBe(
      'No evidence: no check passed on the change this run kept.',
    );
    expect(noEvidenceLine(answerOf(null, { by: 'record' }), { kept: 0 })).toBe(
      'No evidence: this run kept no change.',
    );
    // An old run whose changes git no longer has: `evidence/get` fails.
    expect(noEvidenceLine(null, { kept: 1 }, true)).toBe(
      "No evidence: MyPi cannot read this run's changes any more.",
    );
    expect(noEvidenceLine(answerOf(e, here(e)), { kept: 1 })).toBeNull();
  });

  it('where the card stands, from what the server last said', () => {
    const e = runRecord();
    const at = (posted: EvidencePosted | null, choice = choiceOf()) =>
      standing(answerOf(e, here(e), { posted, choice }));
    const sent = { status: 'complete' as const, marked: false, at: 1 };
    const url = 'https://github.com/acme/api/pull/482';
    expect(at(null)).toEqual({ text: 'Not sent to a pull request yet.' });
    expect(at({ ...sent, state: 'waiting', pr: null, url: null })).toEqual({
      text: "Sent. MyPi's server posts it once the branch has a pull request.",
    });
    expect(at({ ...sent, state: 'posted', pr: 482, url })).toEqual({
      text: 'Posted on pull request 482: complete.',
      pr: { label: 'pull request 482', url },
    });
    expect(at({ ...sent, state: 'posted', pr: 482, url, marked: true })).toEqual({
      text: "Marked partial by MyPi's server after a push to pull request 482.",
      pr: { label: 'pull request 482', url },
    });
    // The server's words stay text, whatever they hold.
    const message = 'The App is not installed on <b>acme/api</b>.';
    expect(at({ ...sent, state: 'refused', pr: null, url: null, message })).toEqual({
      text: "MyPi's server did not post it:",
      message,
    });
    // An address that is not a web address is no link.
    expect(at({ ...sent, state: 'posted', pr: 7, url: 'javascript:alert(1)' })!.pr).toEqual({
      label: 'pull request 7',
      url: null,
    });
    const key = 'github.com/acme/api';
    expect(webUrl('https://github.com/acme/api/pull/1', key)).toBe(
      'https://github.com/acme/api/pull/1',
    );
    expect(webUrl('data:text/html,x', key)).toBeNull();
    expect(webUrl('https://x.example/"onmouseover="x', key)).toBeNull();
    // 0.33, the third security review (F7): only this project's pull request is a link.
    expect(webUrl('https://evil.example/acme/api/pull/1', key)).toBeNull();
    expect(webUrl('https://github.com/acme/api/pull/1', null)).toBeNull();
    expect(at({ ...sent, state: 'posted', pr: 7, url: 'https://evil.example/login' })!.pr).toEqual({
      label: 'pull request 7',
      url: null,
    });
    // A project with no server or no remote: posting is not a thing there, so nothing is said.
    expect(at(null, choiceOf({ off: 'no-server', may: 'no', connected: false }))).toBeNull();
    expect(at(null, choiceOf({ off: 'never', may: 'no', choice: 'never' }))).toEqual({
      text: 'Not sent to a pull request yet.',
    });
  });

  it('one button by the answer: Post after "ask", nothing to press after "always", a line after "never"', () => {
    const e = runRecord();
    const by = (choice: EvidenceChoice | undefined) =>
      posting({ evidence: e, ...(choice ? { choice } : {}) });
    expect(by(choiceOf())).toEqual({ kind: 'post' });
    expect(by(choiceOf({ choice: null, open: true }))).toEqual({ kind: 'question' });
    expect(by(choiceOf({ choice: 'always', may: 'yes' }))).toEqual({
      kind: 'line',
      text: 'MyPi posts and updates this card by itself.',
    });
    expect(by(choiceOf({ choice: 'never', may: 'no', off: 'never' }))).toEqual({
      kind: 'line',
      text: 'Posting evidence is off for this project.',
      settings: true,
    });
    expect(by(choiceOf({ may: 'no', off: 'not-offered', offered: false }))).toEqual({
      kind: 'line',
      text: "This project's MyPi server does not post cards.",
    });
    expect(by(choiceOf({ may: 'no', off: 'no-repository' }))).toBeNull();
    // An older computer says nothing of posting.
    expect(by(undefined)).toBeNull();
  });

  it('what became of a card the person posted, in one line', () => {
    const lines = (
      [
        { state: 'posted', status: 'complete', pr: 482, url: 'u', same: false },
        { state: 'posted', status: 'partial', pr: 482, url: 'u', same: true },
        { state: 'waiting', same: false },
        {
          state: 'refused',
          message: 'This repository is not connected to MyPi.',
          retry: false,
          same: false,
        },
        { state: 'held', why: 'question' },
        { state: 'held', why: 'not-valid', message: 'the record is too large.' },
        { state: 'held', why: 'something new' },
      ] satisfies EvidenceSentAnswer[]
    ).map(sentLine);
    expect(lines).toEqual([
      'Posted on pull request 482: complete.',
      'Already posted on pull request 482: partial.',
      "No pull request for this branch yet. MyPi's server posts the card when one opens.",
      'Not posted: This repository is not connected to MyPi.',
      'Nothing was posted: answer whether to post evidence for this project first.',
      'Nothing was posted: the record is too large.',
      'Nothing was posted.',
    ]);
    expect(isSent({ state: 'waiting', same: true })).toBe(true);
    expect(isSent({ batch: 'b1' })).toBe(false);
    expect(isSent(null)).toBe(false);
  });

  it('the card opens as GitHub shows it: without the record, its zero-width spaces kept', () => {
    // A goal that would make a mention, a reference and a link on GitHub.
    const e: EvidenceV1 = { ...runRecord(), goal: 'Ask @ann about #12 at https://acme.example' };
    const card = answerOf(e, here(e)).card!;
    const text = cardMarkdown(card);
    expect(card).toContain('<!-- mypi-evidence-record');
    expect(text).not.toContain('mypi-evidence-record');
    expect(text).toContain('@\u200bann');
    expect(text).toContain('#\u200b12');
    expect(text).toContain('https:\u200b//');
    expect(text.startsWith('<!-- mypi-evidence v1 -->\n### MyPi evidence: complete')).toBe(true);
  });
});

describe("the card's text, as the app's markdown component reads it", () => {
  /** A line's words as shown, with bold as **…**, small as _…_, code as `…`. */
  const shown = (tokens: CardToken[]): string =>
    tokens
      .map((t) =>
        t.as === 'text'
          ? t.text
          : t.as === 'code'
            ? `\`${t.text}\``
            : t.as === 'strong'
              ? `**${shown(t.children)}**`
              : `_${shown(t.children)}_`,
      )
      .join('');
  it('escapes are text, a tag it does not know is text, zero-width spaces stay', () => {
    const goal = 'Ask @ann <img src=x onerror=alert(1)> about #12 at https://acme.example';
    const e: EvidenceV1 = { ...runRecord(), goal };
    const lines = cardMarkdown(answerOf(e, here(e)).card!).split('\n');
    const line = lines.find((l) => l.startsWith('**Goal:**'))!;
    const tokens = cardTokens(line);
    expect(shown(tokens)).toBe(
      '**Goal:** Ask @\u200bann <img src=x onerror=alert(1)> about #\u200b12 at https:\u200b//acme.example. **Check:** `pnpm test`, in seconds, lower is better.',
    );
    // The tag is words in a text piece: only text, code, bold and small pieces exist.
    expect(tokens.find((t) => t.as === 'text' && t.text.includes('<img'))).toBeDefined();
    const kinds = (ts: CardToken[]): string[] =>
      ts.flatMap((t) => [t.as, ...('children' in t ? kinds(t.children) : [])]);
    expect(new Set(lines.flatMap((l) => kinds(cardTokens(l))))).toEqual(
      new Set(['text', 'code', 'strong', 'sub']),
    );
  });
  it('its own tags, code spans of any fence, its folded part and its columns', () => {
    expect(shown(cardTokens('<sub>run `test-speed` · <b>x</b></sub>'))).toBe(
      '_run `test-speed` · **x**_',
    );
    expect(shown(cardTokens('<code>a<b>b</b></code> and <i>c</i>'))).toBe(
      '`a<b>b</b>` and <i>c</i>',
    );
    expect(shown(cardTokens('``a`b`` and `` `x` `` and `open'))).toBe('`a`b` and ``x`` and `open');
    expect(shown(cardTokens('test\\_seconds \\| \\<b\\> \\a'))).toBe('test_seconds | <b> \\a');
    expect(cardDetails('<details open><summary><b>Also tried:</b> 4 changes</summary>')).toEqual({
      open: true,
      summary: '<b>Also tried:</b> 4 changes',
    });
    expect(cardDetails('<details><summary>x</summary>')).toEqual({ open: false, summary: 'x' });
    expect(cardDetails('<details onclick=x><summary>x</summary>')).toBeNull();
    expect(['', ':--', '--:', ':-:', '---'].map(cardAlign)).toEqual([
      undefined,
      'left',
      'right',
      'center',
      undefined,
    ]);
  });
});

describe('remote use: what leaves the computer is decided only at it', () => {
  it('the one question and the setting cannot be answered through the server; the rest can be read', () => {
    const roots = () => ['/work/api'];
    expect(classOf('evidence/choose', { project: 'p', post: 'always' })).toBe('never');
    expect(offeredOps('full')).not.toContain('evidence/choose');
    expect(refusal('evidence/choose', { project: 'p', post: 'always' }, 'full', roots)).toBe(
      'Only the person at this computer can do that.',
    );
    expect(STANDING_POLICIES).toContain('evidencePost');
    expect(refusal('memory/settings', { patch: { evidencePost: 'always' } }, 'full', roots)).toBe(
      'That setting can only be changed at this computer.',
    );
    // Reading them is fine, as Settings and the sections do through the server.
    for (const op of ['evidence/get', 'evidence/choice', 'evidence/choices', 'evidence/pending'])
      expect(offeredOps('view'), op).toContain(op);
    // Posting a card is the person's own act: a browser that may act can, one that may only look not.
    expect(offeredOps('full')).toContain('evidence/post');
    expect(offeredOps('view')).not.toContain('evidence/post');
  });
});
