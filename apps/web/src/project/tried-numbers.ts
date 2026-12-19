// An attempt's numbers in What was tried (0.30), as people read them (0.32). Pure, so the line can
// be tested, and MyPi Cloud compiles it with the rest of the page. The words by relative path.
import { triedComparedWith, type TriedRow } from '@mypi/shared';
import { readableNumbers } from '../../../../packages/shared/src/words.js';

/**
 * What an attempt expected and measured, against the version it was built on (as its result word
 * is), or the run's baseline when the record has no gain: "score: expected 1.1971, measured 1.1966,
 * against 1.1968". The three read side by side, so none reads as a different one.
 */
export function triedNumbers(row: TriedRow): string {
  const compared = triedComparedWith(row);
  // Worked out from the gain, it can be off in its last bits: "1.1967999999999999" is 1.1968.
  const against = compared === null ? null : Number(compared.toPrecision(12));
  const fromGain = row.gain !== null && row.measured !== null && row.direction !== null;
  const [expected, measured, base] = readableNumbers([row.expected, row.measured, against]);
  const parts = [
    ...(expected !== null ? [`expected ${expected}`] : []),
    measured !== null ? `measured ${measured}` : 'not measured',
    ...(base !== null ? [`${fromGain ? 'against' : 'baseline'} ${base}`] : []),
  ];
  return `${row.metric ? `${row.metric}: ` : ''}${parts.join(', ')}`;
}
