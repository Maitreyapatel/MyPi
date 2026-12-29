import { GOAL_LIMITS, lapsed, type Goal, type GoalAct } from './goals.js';
import type { BoardView, GoalCard, GoalLine } from './goal-words.js';

/**
 * What Today says of a board (0.36, STEP4): a goal that is offered to you, one that you are to look at, one of yours that
 * is quiet, and one you follow that is done. The server and the background service say it with this function, and with the
 * same ids, so a goal that both list shows once.
 */
export const GOAL_NEEDS = ['offered', 'look', 'quiet', 'done'] as const;
export type GoalNeedWhat = (typeof GOAL_NEEDS)[number];
export interface GoalNeed {
  /** `goal:offered:<goal>`: the id of its item. */
  id: string;
  what: GoalNeedWhat;
  goal: GoalCard;
  title: string;
  detail: string;
  at: number;
  /** What can be done with it from there, asked first. `seen`: they have read that it is done, and follow it no longer. */
  acts: {
    act: GoalAct | 'seen';
    label: string;
    confirm?: string;
    done: string;
    /** For `good`: the newest commit of its pull request, which is what they looked at. */
    saw?: string;
  }[];
}
/** What taking a goal says yes to (STEP4 A3), in one sentence. Nobody's computer says that a person looked. */
export const taking = ({ check }: Pick<Goal, 'check'>): string =>
  check.kind === 'look'
    ? 'It is yours then.'
    : 'Your computer then tells the board when this check passes, on which branch and commit, and nothing else.';

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
/** Its line as a sentence in plain text. A day is left out: Today says when by itself. */
const said = (line: GoalLine) =>
  sentence(
    line.parts
      .flatMap((part) => ('text' in part ? [part.text] : 'code' in part ? [part.code] : []))
      .join(' '),
  );
/**
 * "Not yet" was said, and nothing happened since: there is nothing new to look at. A goal is saved a moment after what was
 * done to it.
 */
const lookedAt = ({ failed, updated }: Goal) => !!failed && updated - failed.at < 1000;

/** The items of one person's board, the newest first. */
export function goalNeeds(
  { cards, me, news }: Pick<BoardView, 'cards' | 'me' | 'news'>,
  now = Date.now(),
): GoalNeed[] {
  const done = new Set(news);
  return cards
    .flatMap((goal): GoalNeed[] => {
      const need = (what: GoalNeedWhat, more: Pick<GoalNeed, 'title' | 'detail' | 'acts'>) => [
        { id: `goal:${what}:${goal.id}`, what, goal, at: goal.updated, ...more },
      ];
      if (goal.aside) return [];
      if (goal.done && done.has(goal.id))
        return need('done', {
          title: `Done: ${goal.text}`,
          detail: 'You wanted to hear when it is done.',
          acts: [{ act: 'seen', label: 'Got it', done: 'Fine.' }],
        });
      if (goal.offered === me && goal.can.includes('take'))
        return need('offered', {
          title: `${goal.ownerName ?? goal.authorName} offers you a goal: ${goal.text}`,
          detail: goal.why ?? 'It is yours once you take it.',
          acts: [
            {
              act: 'take',
              label: 'Take it',
              confirm: `Take it? ${taking(goal)}`,
              done: 'It is yours now.',
            },
            { act: 'refuse', label: 'Not me', confirm: 'Pass on it?', done: 'You passed on it.' },
          ],
        });
      if (lapsed(goal, now)) return [];
      if (goal.owner === me && !goal.done && now - goal.updated >= GOAL_LIMITS.quietMs)
        return need('quiet', {
          title: `Quiet for two weeks: ${goal.text}`,
          detail: `The board says: ${said(goal.line)}`,
          acts: [
            {
              act: 'done',
              label: 'Done',
              confirm:
                goal.column === 'checked'
                  ? 'Say that it is done?'
                  : 'Say that it is done? Its check has not passed.',
              done: 'It is done.',
            },
            {
              act: 'free',
              label: 'Give it back',
              confirm: 'Give it back? Anyone can take it then.',
              done: 'Anyone can take it now.',
            },
            {
              act: 'aside',
              label: 'Set aside',
              confirm: 'Set it aside? It leaves the board, and can come back.',
              done: 'It is set aside.',
            },
          ],
        });
      // One that they wrote and took themselves asks nothing: they say when it is good.
      const looks = goal.check.kind === 'look' && goal.can.includes('good') && goal.owner !== me;
      if (goal.column === 'work' && looks && !lookedAt(goal))
        return need('look', {
          title: `Look at it: ${goal.text}`,
          detail: `${goal.ownerName} works on it. It is done when you say that it looks good.`,
          acts: [
            {
              act: 'good',
              label: 'Looks good',
              confirm: 'Say that it looks good? Its card moves to Checked.',
              done: 'It is checked now.',
              ...(goal.pull?.state === 'open' ? { saw: goal.pull.head } : {}),
            },
            {
              act: 'not-good',
              label: 'Not yet',
              confirm: 'Say that it is not good yet?',
              done: 'It stays at work.',
            },
          ],
        });
      return [];
    })
    .sort((a, b) => b.at - a.at);
}
