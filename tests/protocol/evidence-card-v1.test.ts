// The card of a version 1 record, whole, as MyPi 0.33 rendered it (0.34, STEP2 R10). Version 2
// adds two parts after "Not checked"; a version 1 record's card stays the same to the character.
// The file below was written by 0.33's `renderCard`. Made-up people: Ann, Bob, Chen, Dara.
import { describe, expect, it } from 'vitest';
import { renderCard, type CardNow, type EvidenceV1 } from '@mypi/protocol';
import {
  codeHere,
  COMMIT,
  ID,
  LATER,
  runRecord,
  sessionFiles,
  sessionRecord,
  SESSION_COMMIT,
  view,
} from '../helpers/evidence-cards.js';

const plainer = (): EvidenceV1 => ({
  ...runRecord(),
  relied: { shared: [], private: 0, shown: 0 },
  gaps: runRecord().gaps.slice(0, 2),
});
const sessionNow: CardNow = { by: 'computer', head: SESSION_COMMIT, files: sessionFiles, total: 4 };
const changedNow: CardNow = {
  by: 'computer',
  head: LATER,
  files: [
    { path: 'src/test/setup.ts', id: ID.other },
    { path: 'vitest.config.ts', id: ID.changed },
  ],
  total: 2,
};

/** Each card by a name: records and views that between them reach every part of a card. */
const cards = (): [string, string][] => [
  [
    'run, server, pr 482',
    renderCard(runRecord(), view({ by: 'server', head: COMMIT, after: 0 }, { pr: 482 })),
  ],
  [
    'run, server, pr 482, count',
    renderCard(
      runRecord(),
      view({ by: 'server', head: COMMIT, after: 0 }, { pr: 482, notes: 'count' }),
    ),
  ],
  ['run, computer, files changed', renderCard(plainer(), view(changedNow))],
  [
    'run, server, 2 commits after',
    renderCard(plainer(), view({ by: 'server', head: LATER, after: 2 })),
  ],
  ['run, record alone', renderCard(runRecord(), view({ by: 'record' }))],
  [
    'session, computer, title',
    renderCard(
      sessionRecord(),
      view(sessionNow, { title: 'Fix the time zone bug in invoice due dates' }),
    ),
  ],
  [
    'session, computer, count',
    renderCard(sessionRecord(), view(codeHere(sessionRecord()), { notes: 'count' })),
  ],
  [
    'session, server, uncommitted',
    renderCard(
      { ...sessionRecord(), covers: { ...sessionRecord().covers, commit: null } },
      view({ by: 'server', head: LATER, after: 1 }),
    ),
  ],
];

describe('the card of a version 1 record', () => {
  it('is the same, whole, as MyPi 0.33 rendered it', async () => {
    const text = cards()
      .map(([name, card]) => `===== ${name} =====\n${card}`)
      .join('\n');
    await expect(text).toMatchFileSnapshot('../fixtures/evidence/cards-v1.txt');
  });
});
