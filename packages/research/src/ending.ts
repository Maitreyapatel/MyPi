// A run's ending when no attempt got as far as a measurement (0.32). Stored states stay raw (the
// stop reason still says "no improvement in 6 experiments"): these are only the words people read,
// in the headline, the report and `mypi try`.
import type { ExperimentView } from '@mypi/shared';
import { providerMessage } from './agent.js';
import { counted, type TaskRecord } from './store.js';

/**
 * Why nothing was measured, when no attempt that ended got that far: the error most of them ended
 * with, short. Null when one was measured, when none has ended, and for an investigation.
 */
export function unmeasured(
  task: Pick<TaskRecord, 'kind'>,
  history: ExperimentView[],
): string | null {
  if (task.kind === 'explore') return null;
  const ended = history.filter(counted);
  if (!ended.length || ended.some((e) => e.metric !== null)) return null;
  const seen = new Map<string, number>();
  for (const e of ended) {
    const why = providerMessage(e.note ?? e.status, 120).replace(/[.\s]+$/, '');
    seen.set(why, (seen.get(why) ?? 0) + 1);
  }
  return [...seen].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}
/** "No attempt got as far as a measurement: agent ran out of time." */
export const nothingMeasured = (why: string) =>
  `No attempt got as far as a measurement: ${why}${/[.!?…]$/.test(why) ? '' : '.'}`;
/** Why the run ended, in words: a plateau of attempts that measured nothing says so. */
export function endReason(reason: string, why: string | null): string {
  const plateau = /^no improvement in (\d+) experiments$/.exec(reason);
  return why && plateau ? `${plateau[1]} attempts in a row ended before a measurement` : reason;
}
