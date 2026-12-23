// The records behind the four card mock-ups of STEP1 (vision/team/step1/card-*.md), for the card's
// tests. Made-up people and a made-up repository: Ann, Bob, Chen, Dara, acme/api.
import {
  cardStatus,
  cardSummary,
  renderCard,
  uncoveredFiles,
  type CardNow,
  type CardView,
  type Evidence,
  type EvidenceFile,
  type EvidenceV1,
  type EvidenceV2,
} from '@mypi/protocol';
import type { TeamSync } from '@mypi/team';

export const COMMIT = '9c41e07a5b0d4f3e8a7c6b5d4e3f2a1b0c9d8e7f';
export const LATER = 'a3f8c12d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b';
export const SESSION_COMMIT = 'e17b2aa0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6';
export const BASE = '1f2e3d4c5b6a79880716253443526170a8b9c0d1';
const blob = (n: number) => `${String(n).repeat(40)}`.slice(0, 40).replace(/[^0-9]/g, '0');
export const ID = { setup: blob(1), config: blob(2), other: blob(3), changed: blob(4) };
export const day = (year: number, month: number, date: number) => Date.UTC(year, month - 1, date);

/** Card 1 and 2: a run that made the tests faster, confirmed by 5 pairs, with a second opinion. */
export const runRecord = (): EvidenceV1 => ({
  v: 1,
  source: 'run',
  ref: 'test-speed',
  goal: 'Make the test suite faster.',
  repo: 'github.com/acme/api',
  branch: 'ann/test-speed',
  base: BASE,
  covers: {
    commit: COMMIT,
    files: [
      { path: 'src/test/setup.ts', id: ID.setup },
      { path: 'vitest.config.ts', id: ID.config },
    ],
    total: 2,
  },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: day(2026, 11, 20),
    },
  ],
  measure: {
    metric: 'test_seconds',
    direction: 'minimize',
    baseline: 412,
    best: 338,
    pairs: 5,
    noise: 6,
    verdict: 'confirmed',
    line: 'test_seconds 412 → 338 (better, 18%; 5 paired runs): confirmed.',
  },
  tried: [
    {
      change: 'Run test files in 4 parallel workers',
      expected: 340,
      measured: 338,
      result: 'kept',
    },
    { change: 'Cache the compiled fixtures', expected: 380, measured: 409, result: 'discarded' },
    { change: 'Skip the slow database reset', expected: 300, measured: 296, result: 'rejected' },
    { change: 'Raise the workers to 8', expected: 320, measured: 451, result: 'discarded' },
  ],
  attempts: 4,
  kept: 1,
  opinion: { model: 'codex/default', verdict: 'pass', reasons: [], commit: COMMIT },
  relied: {
    shared: [
      {
        text: 'Tests share one database. Reset it for each file, not each test.',
        author: 'Chen',
        at: day(2026, 11, 3),
      },
      {
        text: 'Compiled fixtures are not safe to cache across branches.',
        author: 'Dara',
        at: day(2026, 10, 21),
      },
    ],
    private: 1,
    shown: 7,
  },
  repeats: [],
  gaps: [
    { kind: 'check-not-run', check: 'lint', command: 'pnpm lint' },
    { kind: 'not-repeated' },
    { kind: 'check-not-run', check: 'coverage', command: 'pnpm coverage' },
  ],
  who: { person: 'Ann', agent: 'claude-code', model: null },
  made: day(2026, 11, 20),
  client: '0.33.0',
});

/**
 * Version 2 (0.34, STEP2 R10): card 1's run with the team rules for its files and who knows the
 * area. Ann did the work, so she is never in "Knows this area"; one rule is her own.
 */
export const rulesRecord = (): EvidenceV2 => ({
  ...runRecord(),
  v: 2,
  rules: [
    {
      n: 1,
      uid: 'n_4f1a9c2e7b3d5a60',
      first: 'Reset the database for each test file.',
      author: 'Chen',
      paths: ['src/test/**'],
      had: true,
    },
    {
      n: 2,
      uid: 'n_0b8e6d4c2a197f35',
      first: 'Name a test after the behaviour it checks.',
      author: 'Dara',
      paths: ['src/test/', '**/*.test.ts'],
      had: false,
    },
    {
      n: 3,
      uid: 'n_93c1e5a7d2b4f608',
      first: 'Keep vitest.config.ts free of paths from one machine.',
      author: 'Ann',
      paths: ['vitest.config.ts'],
      had: true,
    },
  ],
  knows: [
    { name: 'Chen', why: 'wrote 1 rule for src/test/' },
    { name: 'Dara', why: 'wrote 1 rule and shared 1 note about src/test/' },
  ],
});

/** Card 4: a plain Codex session whose tests and type check passed after its last edit. */
export const sessionFiles: EvidenceFile[] = [
  { path: 'src/billing/due.ts', id: ID.setup },
  { path: 'src/billing/zone.ts', id: ID.config },
  { path: 'src/invoices/view.ts', id: ID.other },
  { path: 'src/time.ts', id: ID.changed },
];
export const sessionRecord = (): EvidenceV1 => ({
  v: 1,
  source: 'session',
  ref: 'codex:019a7c2e',
  goal: null,
  repo: 'github.com/acme/api',
  branch: 'bob/due-dates',
  base: BASE,
  covers: { commit: SESSION_COMMIT, files: sessionFiles, total: 4 },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: day(2026, 11, 21),
    },
    {
      command: 'pnpm typecheck',
      kind: 'types',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: day(2026, 11, 21),
    },
    {
      command: 'pnpm lint',
      kind: 'lint',
      result: 'unknown',
      why: 'hidden',
      afterLastEdit: true,
      at: day(2026, 11, 21),
    },
  ],
  measure: null,
  tried: [],
  attempts: 0,
  kept: 0,
  opinion: null,
  relied: {
    shared: [
      {
        text: 'Due dates are stored in UTC and shown in the customer’s time zone.',
        author: 'Chen',
        at: day(2026, 9, 12),
      },
    ],
    private: 0,
    shown: 3,
  },
  repeats: [],
  gaps: [
    { kind: 'result-hidden', command: 'pnpm lint' },
    { kind: 'no-opinion' },
    { kind: 'not-repeated' },
    { kind: 'no-test-change' },
  ],
  who: { person: 'Bob', agent: 'codex', model: null },
  made: day(2026, 11, 21),
  client: '0.33.0',
});

/**
 * A team gets the notes that this evidence names, by one of its members: a record quotes no other note
 * (0.34.2).
 */
export async function notesOf(evidence: Evidence, member: TeamSync, project: string) {
  const notes = [
    ...evidence.relied.shared.map((note, i) => ({ uid: `n_relied${i}`, text: note.text })),
    ...(evidence.v === 2 ? evidence.rules.map(({ uid, first }) => ({ uid, text: first })) : []),
  ];
  for (const { uid, text } of notes)
    await member.send({
      kind: 'note',
      uid,
      project,
      patch: { text, type: 'convention', status: 'active', source: 'manual' },
    });
}
export const view = (now: CardView['now'], more: Partial<CardView> = {}): CardView => ({
  now,
  title: null,
  pr: null,
  notes: 'lines',
  ...more,
});
/** The code here as the record covers it, or with its first file changed after the check. */
export const codeHere = (e: Evidence, changed = false): CardNow => ({
  by: 'computer',
  head: changed ? LATER : e.covers.commit,
  files: e.covers.files.map((f, i) => (changed && i === 0 ? { ...f, id: ID.changed } : f)),
  total: e.covers.total,
});
/**
 * What `evidence/get` answers for a record judged on `now`, as the background service builds it,
 * before the team plugin adds where the card stands (`posted`, `choice`, `ready`).
 */
export function evidenceAnswer(e: Evidence | null, now: CardNow) {
  const shown = view(now);
  const verdict = e ? cardStatus(e, now) : { status: 'none' as const, why: ['no-check' as const] };
  return {
    evidence: e,
    status: verdict.status,
    why: verdict.why,
    card: e ? renderCard(e, shown) : null,
    summary: e ? cardSummary(e, shown) : ['MyPi has no evidence of the work on this branch yet.'],
    source: e?.source ?? null,
    ref: e?.ref ?? null,
    branch: e?.branch ?? null,
    files: e ? uncoveredFiles(e, now) : [],
    now,
  };
}
