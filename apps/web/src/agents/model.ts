// The words of Agents (0.38, experts in STEP2 of the plans), pure: what an expert rests on, where a note came from, and how
// the page orders and picks experts. The page draws them (Agents.tsx).
import {
  sourceLabel,
  sourceOf as sessionSource,
  type ExpertState,
  type ExpertView,
} from '@mypi/shared';

const DAY = 86_400_000;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export const STATE_WORD: Record<ExpertState, string> = {
  proposed: 'proposed',
  used: 'in use',
  aside: 'set aside',
};

/** What an expert rests on: "7 notes from 3 sessions, over 2 weeks". */
export function restsOn(e: Pick<ExpertView, 'notes' | 'sessions' | 'first' | 'last'>): string {
  const base = `${many(e.notes, 'note')} from ${many(e.sessions, 'session')}`;
  if (e.first === null || e.last === null) return base;
  const days = Math.round((e.last - e.first) / DAY);
  if (days < 1) return `${base}, on one day`;
  if (days < 14) return `${base}, over ${many(days, 'day')}`;
  return `${base}, over ${many(Math.round(days / 7), 'week')}`;
}

/** What the person should know of one, beside what it rests on: how often it came along, and what is new. */
export function sinceWords(e: Pick<ExpertView, 'state' | 'sessionsUsed' | 'fresh'>): string[] {
  return [
    e.state === 'used' &&
      (e.sessionsUsed
        ? `came along in ${many(e.sessionsUsed, 'session')}`
        : 'has not come along yet'),
    e.fresh > 0 && `${many(e.fresh, 'new note')} since you looked`,
  ].filter((w): w is string => !!w);
}

/** Where a note came from, in words: a session of an agent, a run, or the person. */
export function sourceOf(source: string): string {
  if (source.startsWith('session:')) {
    const agent = sessionSource(source);
    return agent ? `a ${sourceLabel(agent)} session` : 'a session';
  }
  if (source.startsWith('research:')) return 'a research run';
  if (source === 'user' || source.startsWith('tool:')) return 'you or an agent, on purpose';
  return 'imported';
}

/** The projects that have experts, by their name, for the choice at the top. */
export function projectsOf(experts: Pick<ExpertView, 'scope' | 'projectName'>[]) {
  const seen = new Map<string, string>();
  for (const e of experts) if (!seen.has(e.scope)) seen.set(e.scope, e.projectName);
  return [...seen]
    .map(([scope, name]) => ({ scope, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The page's three parts, for the project chosen (all when none). */
export function partsOf(experts: ExpertView[], project?: string) {
  const mine = project ? experts.filter((e) => e.scope === project) : experts;
  return {
    proposed: mine.filter((e) => e.state === 'proposed'),
    used: mine.filter((e) => e.state === 'used'),
    aside: mine.filter((e) => e.state === 'aside'),
  };
}

/**
 * Where an expert lives (0.39): one from another of your computers, or one that stays on this computer because it rests on
 * a note kept here. Null for one made here that goes to your other computers.
 */
export function whereWords(e: Pick<ExpertView, 'received' | 'here'>): string | null {
  if (e.received) return 'From another of your computers';
  if (e.here) return 'Only on this computer: it rests on a note you kept here';
  return null;
}

/** What the start of a session in its project gets from one used expert, as the agent reads it. */
export const startLine = (e: Pick<ExpertView, 'slug' | 'name' | 'summary'>) =>
  `@${e.slug} (${e.name}): ${e.summary}`;
