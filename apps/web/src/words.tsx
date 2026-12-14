// The words for a run's state and an attempt's result (packages/shared/src/words.ts), for the
// page. By relative path: the page takes only types from @mypi/shared, and MyPi Cloud compiles a
// copy of this folder with that one file beside it.
import type { Word } from '../../../packages/shared/src/words.js';

export * from '../../../packages/shared/src/words.js';
/**
 * One of the words as a badge in its tone, filled when it needs you. A run that stopped or failed
 * says why when pointed at.
 */
export function WordBadge({ word }: { word: Word & { reason?: string | null } }) {
  return (
    <span
      className={`badge ${word.tone}${word.label === 'needs you' ? ' needs' : ''}`}
      title={word.reason ?? undefined}
    >
      {word.label}
    </span>
  );
}
