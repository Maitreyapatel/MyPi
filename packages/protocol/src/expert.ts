/**
 * Your experts on all your computers (0.39, STEP2B in the plans, ADR 0016). An expert is one of MyPi's topics of a project with
 * its person's yes. Its record lives in that person's own `me:` project only, never in a team's, and has two parts:
 *
 * - **What its computer wrote** (`writtenAt`): the project, the topic's name, the summary agents read, the notes it rests on.
 *   Only the computer that made it writes this part (T72).
 * - **What its person chose** (`chosenAt`): used, proposed or set aside, a name and `@name` of their own, their own words.
 *   Any of their computers, and the dashboard, may write this part.
 *
 * Of each part the newer one counts, whichever arrives first. A server lists the feature `experts` from the day on which it
 * keeps them; before, a computer sends none (T73, T75).
 */
import { isAgentTime } from './agent.js';

export const EXPERT_RECORD_STATES = ['proposed', 'used', 'aside'] as const;
export type ExpertRecordState = (typeof EXPERT_RECORD_STATES)[number];
/** The fields of the part its computer writes. */
export const EXPERT_WRITTEN = [
  'scope',
  'scopeName',
  'topicName',
  'summary',
  'notes',
  'size',
  'reason',
] as const;
/** The fields of the part its person chooses. */
export const EXPERT_CHOSEN = ['state', 'decided', 'name', 'slug', 'own'] as const;
/** The size an expert's page shows: its notes, the sessions they came from, the first and last, the sessions it came along in. */
export interface ExpertSize {
  notes: number;
  sessions: number;
  first: number | null;
  last: number | null;
  used: number;
}
/** An expert's record as it travels (`TeamRecord.data` of kind `expert`). */
export interface ExpertRecord {
  scope: string;
  scopeName: string | null;
  topicName: string | null;
  summary: string | null;
  /** The uids of the notes it rests on: an agent gets the summary only while it may read each of them. */
  notes: string[];
  size: ExpertSize;
  reason: string | null;
  writtenAt: number;
  state: ExpertRecordState;
  decided: number | null;
  name: string | null;
  slug: string | null;
  own: string | null;
  chosenAt: number;
}
/** An `@name`: letters, digits and marks of any script, and `-`. */
export const isExpertSlug = (v: unknown): boolean =>
  v === null || (typeof v === 'string' && /^[\p{L}\p{N}\p{M}-]{1,60}$/u.test(v));
export const isExpertTime = isAgentTime;
/**
 * Why the fields of a new expert record, or of a change to one, do not go together, or null. A part travels whole: its time
 * and all of its fields.
 */
export function expertShapeProblem(patch: Record<string, unknown>): string | null {
  const written = EXPERT_WRITTEN.some((key) => key in patch);
  const chosen = EXPERT_CHOSEN.some((key) => key in patch);
  if (written !== 'writtenAt' in patch || chosen !== 'chosenAt' in patch)
    return 'An expert record sends each of its parts with its time.';
  if (!written && !chosen) return 'An expert record says something.';
  for (const key of written ? EXPERT_WRITTEN : [])
    if (!(key in patch)) return `An expert record sends "${key}" with its part.`;
  for (const key of chosen ? EXPERT_CHOSEN : [])
    if (!(key in patch)) return `An expert record sends "${key}" with its part.`;
  return null;
}
