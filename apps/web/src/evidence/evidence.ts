// Evidence in the app's pages (0.33, STEP1 E9): what `evidence/get` answers for a run or a session,
// put into the words of the page's Evidence section. Pure, with no host and no store, so the
// tests read each state from an answer. The card itself is the computer's markdown, drawn by the
// app's own markdown component: nothing here makes HTML.
import type { CardNow, CardStatus, CardWhy, EvidenceV1 } from '@mypi/shared';
import { cardText } from '../../../../packages/protocol/src/evidence-card.js';
import { pullLink } from '../../../../packages/protocol/src/evidence.js';

/** The answer to "post evidence on pull requests?" (packages/memory, evidence-choice.ts). */
export type EvidencePost = 'always' | 'ask' | 'never';
/**
 * A project's answer and what it means here (`evidence/choice`; packages/team, evidence.ts).
 * `may`: `yes` sends by itself, `ask` only when the person posts, `no` never.
 */
export interface EvidenceChoice {
  project: string | null;
  name: string | null;
  choice: EvidencePost | null;
  default: EvidencePost;
  /** The one-time question is open: posting is possible and the person never answered. */
  open: boolean;
  connected: boolean;
  offered: boolean;
  may: 'yes' | 'ask' | 'no';
  off: 'never' | 'no-server' | 'no-repository' | 'not-offered' | null;
}
/** What MyPi's server last said of the card (packages/team, evidence-routes.ts). */
export interface EvidencePosted {
  state: 'posted' | 'waiting' | 'refused';
  status: CardStatus | null;
  pr: number | null;
  url: string | null;
  /** The server turned it partial after a push, and no card was sent since. */
  marked: boolean;
  at: number;
  message?: string;
}
/**
 * What `evidence/get` answers, as far as the page reads it (apps/mypi/src/daemon/evidence-route.ts).
 * `posted`, `choice` and `ready` come where the team plugin runs; an older computer leaves them out.
 */
export interface EvidenceAnswer {
  evidence: EvidenceV1 | null;
  status: CardStatus;
  why: CardWhy[];
  /** The card as this computer shows it, with the record kept at its end. */
  card: string | null;
  /** The word, the reasons ("- …") and "Not checked:" with its lines ("- …"). */
  summary: string[];
  branch: string | null;
  /** The files that differ from what the evidence covered. */
  files: string[];
  now?: CardNow;
  posted?: EvidencePosted | null;
  choice?: EvidenceChoice;
  /** A card built for "ask each time" waits for the person's yes. */
  ready?: boolean;
}
/** What `evidence/post` answers (packages/team: `EvidenceSent`, with the project's choice). */
export type EvidenceSentAnswer =
  | { state: 'posted'; status: CardStatus; pr: number; url: string; same: boolean }
  | { state: 'waiting'; same: boolean }
  | { state: 'refused'; message: string; retry: boolean; same: boolean }
  | { state: 'held'; why: string; message?: string };
/** The answers for Settings (`evidence/choices`). */
export interface EvidenceChoices {
  default: EvidencePost;
  projects: EvidenceChoice[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A summary line's own words, without the "- " that lists it. */
const item = (line: string) => line.replace(/^- /, '');

/**
 * The card's reasons and "Not checked", from the summary the computer wrote (`cardSummary`): the
 * same words as the card, most important reason first.
 */
export function summaryParts(summary: readonly string[]): {
  reasons: string[];
  notChecked: string[];
} {
  const at = summary.indexOf('Not checked:');
  const head = at < 0 ? summary : summary.slice(0, at);
  return {
    reasons: head.filter((line) => line.startsWith('- ')).map(item),
    notChecked:
      at < 0
        ? []
        : summary
            .slice(at + 1)
            .filter((l) => l.startsWith('- '))
            .map(item),
  };
}
/** The one sentence on why the card is not complete: its first reason. Null when complete. */
export function whyLine(answer: Pick<EvidenceAnswer, 'status' | 'summary'>): string | null {
  if (answer.status === 'complete') return null;
  return summaryParts(answer.summary).reasons[0] ?? null;
}
/** Which code the checks saw: "Covers commit `9c41e07`, 2 changed files." (markdown, one line). */
export function coversLine(e: EvidenceV1): string | null {
  const { commit, total } = e.covers;
  const files = total > 0 ? plural(total, 'changed file') : '';
  if (commit) return `Covers commit \`${commit.slice(0, 7)}\`${files ? `, ${files}` : ''}.`;
  return files ? `Covers ${files}, not committed yet.` : null;
}
/** One check and its result, as the section lists it. */
export interface CheckRow {
  command: string;
  result: 'passed' | 'failed' | 'unknown';
  tone: 'good' | 'bad' | 'muted';
  /** Why the result is unknown, or that the check ran before the last edit. */
  note: string | null;
}
const UNKNOWN: Record<string, string> = {
  hidden: 'the shell hid its exit code',
  refused: 'it was refused',
  'no-result': 'no result came',
};
export function checkRows(e: EvidenceV1): CheckRow[] {
  return e.checks.map((c) => ({
    command: c.command,
    result: c.result,
    tone: c.result === 'passed' ? 'good' : c.result === 'failed' ? 'bad' : 'muted',
    note:
      c.result === 'unknown'
        ? (UNKNOWN[c.why ?? ''] ?? null)
        : c.afterLastEdit
          ? null
          : 'before the last edit',
  }));
}
/**
 * A server's address as a link only when it is a pull request of this project (`pullLink`, 0.33):
 * anything else stays text.
 */
export const webUrl = (
  url: string | null | undefined,
  key: string | null | undefined,
): string | null => pullLink(url, key);
/**
 * Where the card stands, from what the server last said: words, and a pull request to link to.
 * The server's message is text, never markup. Null where nothing is posted from here at all.
 */
export interface Standing {
  text: string;
  /** The pull request, to link from "pull request 482" in `text`. */
  pr?: { label: string; url: string | null };
  /** The server's own words, shown as they are. */
  message?: string;
}
export function standing(
  answer: Pick<EvidenceAnswer, 'posted' | 'choice' | 'evidence'>,
): Standing | null {
  const { posted, choice } = answer;
  if (!posted) {
    // A project that syncs to no server, or has no pull requests: posting is not a thing here.
    if (!answer.evidence || !choice || (choice.off && choice.off !== 'never')) return null;
    return { text: 'Not sent to a pull request yet.' };
  }
  const key = answer.evidence?.repo ?? null;
  const pr = posted.pr
    ? { label: `pull request ${posted.pr}`, url: webUrl(posted.url, key) }
    : null;
  if (posted.state === 'waiting')
    return { text: "Sent. MyPi's server posts it once the branch has a pull request." };
  if (posted.state === 'refused')
    return {
      text: "MyPi's server did not post it:",
      message: posted.message || 'it gave no reason.',
    };
  if (!pr) return { text: 'Posted on a pull request.' };
  if (posted.marked)
    return { text: `Marked partial by MyPi's server after a push to ${pr.label}.`, pr };
  return { text: `Posted on ${pr.label}${posted.status ? `: ${posted.status}` : ''}.`, pr };
}
/**
 * What the section offers, by the project's answer (C6): the question while it is open, Post
 * after "ask each time", a line after "always" or "never". Null when posting is not a thing here.
 */
export type Posting =
  | { kind: 'question' }
  | { kind: 'post' }
  | { kind: 'line'; text: string; settings?: boolean };
export function posting(answer: Pick<EvidenceAnswer, 'choice' | 'evidence'>): Posting | null {
  const choice = answer.choice;
  if (!choice || !answer.evidence) return null;
  if (choice.open) return { kind: 'question' };
  if (choice.may === 'ask') return { kind: 'post' };
  if (choice.may === 'yes')
    return { kind: 'line', text: 'MyPi posts and updates this card by itself.' };
  if (choice.off === 'never')
    return { kind: 'line', text: 'Posting evidence is off for this project.', settings: true };
  if (choice.off === 'not-offered')
    return { kind: 'line', text: "This project's MyPi server does not post cards." };
  return null;
}
/** What became of a card the person posted, in one line (as `mypi evidence` says it). */
export function sentLine(sent: EvidenceSentAnswer): string {
  switch (sent.state) {
    case 'posted':
      return `${sent.same ? 'Already posted' : 'Posted'} on pull request ${sent.pr}: ${sent.status}.`;
    case 'waiting':
      return "No pull request for this branch yet. MyPi's server posts the card when one opens.";
    case 'refused':
      return `Not posted: ${sent.message || "MyPi's server gave no reason."}`;
    case 'held':
      return HELD[sent.why] ?? (sent.message ? `Nothing was posted: ${sent.message}` : HELD_ELSE);
  }
}
const HELD_ELSE = 'Nothing was posted.';
const HELD: Record<string, string> = {
  question: 'Nothing was posted: answer whether to post evidence for this project first.',
  'no-code': "MyPi could not compare the card with this branch's code, so nothing was posted.",
  never: 'Posting evidence is off for this project, so nothing was posted.',
  'not-offered': "This project's MyPi server does not post cards.",
  'no-server': 'This project does not sync to a MyPi server, so nothing was posted.',
  'no-repository': 'This folder has no git remote, so it has no pull requests.',
  nothing: 'There is no evidence of this work to post.',
};
/** Whether an answer is what `evidence/post` gives back. */
export const isSent = (value: unknown): value is EvidenceSentAnswer =>
  !!value &&
  typeof value === 'object' &&
  ['posted', 'waiting', 'refused', 'held'].includes(String((value as { state?: unknown }).state));
/** The card's text as GitHub shows it: the markdown without the record kept at its end. */
export const cardMarkdown = (card: string) => cardText(card);
/**
 * Whether a session's page shows the section: it ran a check. A session that ran none has nothing
 * to say, so the page says nothing.
 */
export const sessionShows = (answer: EvidenceAnswer | null) =>
  !!answer?.evidence && answer.evidence.checks.length > 0;
/**
 * A run with no evidence says so in one sentence: MyPi could not build it (`failed`: an old run
 * whose commits are gone), the run kept no change, or no check passed on what it kept.
 */
export function noEvidenceLine(
  answer: EvidenceAnswer | null,
  run: { kept: number },
  failed = false,
): string | null {
  if (failed) return "No evidence: MyPi cannot read this run's changes any more.";
  if (answer?.evidence && answer.status !== 'none') return null;
  return run.kept > 0
    ? 'No evidence: no check passed on the change this run kept.'
    : 'No evidence: this run kept no change.';
}
