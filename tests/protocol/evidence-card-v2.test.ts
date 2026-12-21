// The card of a version 2 record (0.34, STEP2 R10): two parts after "Not checked", the team rules
// for these files and who knows the area. A card anyone can read gives the rules as a count, and
// keeps neither list. Made-up people and a made-up repository: Ann, Chen, Dara, acme/api.
import { describe, expect, it } from 'vitest';
import {
  CARD_LIMIT,
  CARD_MARKER,
  evidenceProblem,
  fitEvidence,
  readCard,
  renderCard,
  type CardNow,
  type EvidenceV2,
} from '@mypi/protocol';
import { COMMIT, rulesRecord, runRecord, view } from '../helpers/evidence-cards.js';

const KEPT = '\n<!-- mypi-evidence-record\n';
const visible = (card: string) => card.slice(0, card.lastIndexOf(KEPT) + 1);
const server: CardNow = { by: 'server', head: COMMIT, after: 0 };
const record = (change: (e: EvidenceV2) => void = () => {}): EvidenceV2 => {
  const e = rulesRecord();
  change(e);
  return e;
};
/** The card from "Not checked" on. */
const tail = (card: string) => visible(card).slice(visible(card).indexOf('**Not checked**'));

describe('the card of a version 2 record', () => {
  it('names each rule by its number, its author and whether the agent had it, then who knows the area', () => {
    const card = renderCard(record(), view(server, { pr: 482 }));
    expect(tail(card)).toBe(`**Not checked**
- Lint (\`pnpm lint\`) did not run on this code.
- Not repeated on a second computer. To repeat it: \`mypi evidence repeat 482\`
- Coverage (\`pnpm coverage\`) was not measured on this code.

**Team rules for these files**
1. Reset the database for each test file (Chen) — the agent had it.
2. Name a test after the behaviour it checks (Dara) — the agent did not have it.
3. Keep vitest.config.ts free of paths from one machine (Ann) — the agent had it.

**Knows this area:** Chen (wrote 1 rule for src/test/) and Dara (wrote 1 rule and shared 1 note about src/test/).

<sub>Ann’s agent (Claude Code) · run \`test-speed\` · Later commits are not covered until this card is refreshed · MyPi 0.33.0</sub>

`);
    expect(readCard(card)).toEqual(record());
  });

  it('changes nothing else: the parts before are those of the same record as version 1', () => {
    const one = renderCard(runRecord(), view(server, { pr: 482 }));
    const two = renderCard(record(), view(server, { pr: 482 }));
    const before = (card: string) => card.slice(0, card.indexOf('\n**Not checked**'));
    expect(before(two)).toBe(before(one));
    // Empty lists show nothing: only the record kept at the end differs.
    const empty = renderCard({ ...record(), rules: [], knows: [] }, view(server, { pr: 482 }));
    expect(visible(empty)).toBe(visible(one));
  });

  it('one teammate, a rule with no known author, and a rule whose text would start a list', () => {
    const e = record((x) => {
      x.rules = [
        { ...x.rules[0]!, first: '- Ask @ann before #12 changes.', author: null },
        { ...x.rules[1]!, first: '1. Run the migrations first!' },
      ];
      x.knows = [x.knows[0]!];
    });
    const card = visible(renderCard(e, view(server)));
    expect(card).toContain(
      '1. \\- Ask @\u200bann before \\#\u200b12 changes — the agent had it.\n' +
        '2. 1\\. Run the migrations first! (Dara) — the agent did not have it.',
    );
    expect(card).toContain('**Knows this area:** Chen (wrote 1 rule for src/test/).');
  });

  it('with count: one line with how many rules, no names, and nothing of the lists kept', () => {
    const card = renderCard(record(), view(server, { pr: 482, notes: 'count' }));
    expect(tail(card)).toContain('\n\n3 team rules apply to these files.\n\n<sub>');
    for (const word of ['Chen', 'Dara', 'Reset the database', 'Knows this area', 'agent had'])
      expect(visible(card), word).not.toContain(word);
    const kept = readCard(card) as EvidenceV2;
    expect(kept.v).toBe(2);
    expect(kept.rules).toEqual([]);
    expect(kept.knows).toEqual([]);
    expect(evidenceProblem(kept)).toBeNull();
    // Not a name, a rule's words or a uid anywhere in the card, the kept record included.
    for (const text of ['Chen', 'Dara', 'Reset the database', ...record().rules.map((r) => r.uid)])
      expect(card, text).not.toContain(text);
    const one = renderCard(
      record((x) => (x.rules = [x.rules[0]!])),
      view(server, { notes: 'count' }),
    );
    expect(visible(one)).toContain('\n\n1 team rule applies to these files.\n\n');
  });

  it('keeps every new sentence to 25 words', () => {
    for (const notes of ['lines', 'count'] as const) {
      const card = visible(renderCard(record(), view(server, { notes })));
      const part = card.slice(card.indexOf('\n**Not checked**'), card.indexOf('<sub>'));
      for (const sentence of part
        .replace(/[*#\\]/g, ' ')
        .split('\n')
        .flatMap((line) => line.split(/(?<=[.!?:])\s+/))
        .map((s) => s.trim())
        .filter(Boolean))
        expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(25);
    }
  });

  it('a card of the largest record stays under the limit, and its kept record is one', () => {
    const e = fitEvidence(
      record((x) => {
        x.covers.files = Array.from({ length: 200 }, (_, i) => ({
          path: `src/${'f'.repeat(280)}${i}.ts`,
          id: COMMIT,
        }));
        x.covers.total = 200;
        x.rules = [1, 2, 3, 4, 5].map((n) => ({
          ...x.rules[0]!,
          n,
          uid: `n_${String(n).repeat(16)}`,
          first: `${'Reset the database '.repeat(10)}${n}`.slice(0, 200),
          paths: Array.from({ length: 8 }, (_, i) => `${'d'.repeat(190)}${n}${i}/`),
        }));
        x.knows = ['Chen', 'Dara'].map((name) => ({
          name,
          why: `wrote 5 rules for ${'d'.repeat(170)}/`,
        }));
      }),
    );
    expect(evidenceProblem(e)).toBeNull();
    for (const notes of ['lines', 'count'] as const) {
      const card = renderCard(e, view(server, { notes }));
      expect(card.length).toBeLessThan(CARD_LIMIT);
      const kept = readCard(card);
      expect(kept, notes).not.toBeNull();
      expect(evidenceProblem(kept)).toBeNull();
    }
  });

  it('the marker stays version 1’s: a server finds its comment as before', () => {
    expect(renderCard(record(), view(server)).startsWith(`${CARD_MARKER}\n`)).toBe(true);
  });
});
