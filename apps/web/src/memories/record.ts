// A note's track record (0.30), as the note row shows it. Pure, so MyPi Cloud's copy of the page
// shows the same words. A service older than 0.30 sends no `cited` or `applied`: those parts are
// left out, as any part that is zero.
import { ruleUseLine, type MemoryItem } from '@mypi/shared';
import { ago } from '../util.js';

type Usage = Pick<MemoryItem, 'injected' | 'cited' | 'applied' | 'helpful' | 'votes' | 'lastUsed'>;

/**
 * How often people said the note helped: your own "Useful" marks or the team's net votes, whichever
 * is more. On a team's note one "Useful" is both, so it counts once.
 */
export const confirmed = (item: Usage) => Math.max(item.helpful, item.votes ?? 0);

/**
 * "Recalled 12× · cited 3 · acted on 1 · confirmed 2 · last used 3d ago", with only the parts that
 * are there. Null for a note nobody recalled, used or confirmed.
 */
export function noteRecord(item: Usage): string | null {
  const yes = confirmed(item);
  const parts = [
    item.injected > 0 ? `recalled ${item.injected}×` : '',
    item.cited ? `cited ${item.cited}` : '',
    item.applied ? `acted on ${item.applied}` : '',
    yes > 0 ? `confirmed ${yes}` : '',
    item.lastUsed ? `last used ${ago(item.lastUsed)}` : '',
  ].filter(Boolean);
  // No-break spaces in each part and before each dot: a line wraps only after a dot.
  const line = parts.map((part) => part.replaceAll(' ', '\u00a0')).join('\u00a0· ');
  return line ? line.charAt(0).toUpperCase() + line.slice(1) : null;
}

/**
 * A team rule's three numbers (0.34, STEP2 R9): "Reached 14 · Cited 3 · Said again 1" from the
 * team's sums, or "Reached 2 · Cited 1 on this computer". Null for any other note, and for a rule
 * nothing has counted yet. Nothing about people.
 */
export const ruleUseText = (item: Pick<MemoryItem, 'use'>) => ruleUseLine(item.use);
