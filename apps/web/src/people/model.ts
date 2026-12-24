// People, threads and Your MyPi (0.35, STEP3 A8) as data: what the pages say, and when. Pure, with types
// only from @mypi/shared, so MyPi Cloud's own pages of people and threads can say the same.
import type {
  AgentUse,
  DraftSource,
  MyPiOpens,
  ThreadDraft,
  ThreadLine,
  ThreadPerson,
  ThreadSource,
} from '@mypi/shared';
import { waitsForComputer, type Word } from '../../../../packages/shared/src/words.js';

/** The sizes of the protocol, which a test holds equal: a message, the page about you, a note. */
export const LIMIT = { message: 4000, page: 4000, note: 600 } as const;
/** "Everyone in this project", as a rule names them. */
export const EVERYONE = 'people';

/** "Ben's", and "your" for you. */
export const whose = (name: string) => `${name}'s`;
/** The first letter of a name, for the mark beside their words. */
export const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?';
/** A day as people read one: "12 Nov 2026" or "Nov 12, 2026", by where they are. */
export const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

type Takes = Pick<ThreadPerson, 'on' | 'answers' | 'work'>;
/** What someone's MyPi does in a team, under their name. */
export function takesWords({ on, answers, work }: Takes, you = false): string {
  if (!on) return you ? 'Off: teammates cannot ask it yet' : 'Not answering yet';
  const mypi = you ? 'It' : 'Their MyPi';
  if (answers) return `${mypi} answers${work ? ' and takes on work' : ''}`;
  if (work) return `${mypi} passes questions on, and takes on work`;
  return `${mypi} passes questions on`;
}

/** What a MyPi may do in a team, as its three ticks name it. */
export const TAKES: readonly (readonly ['answers' | 'code' | 'work', string])[] = [
  ['answers', 'Answer questions'],
  ['code', 'Look in my code'],
  ['work', 'Take on work'],
];

/** Where a thread is, in a word or two, with its colour. */
export function threadWord(t: ThreadLine, now = Date.now()): Word {
  if (t.notSent) return { label: 'not sent', tone: 'bad' };
  if (t.needsYou) return { label: 'needs you', tone: 'warn' };
  if (t.sending) return { label: 'on its way', tone: 'muted' };
  switch (t.state) {
    case 'waiting':
      if (!t.mine) return { label: 'your MyPi is on it', tone: 'muted' };
      return waitsForComputer({ ...t, name: t.with.name }, now)
        ? { label: 'waiting', tone: 'warn' }
        : { label: 'asking', tone: 'muted' };
    case 'passed':
      return { label: 'passed on', tone: 'muted' };
    case 'answered':
      return { label: t.unread ? 'new answer' : 'answered', tone: 'good' };
    case 'working':
      return { label: 'working', tone: 'warn' };
    case 'checked':
      return { label: 'checked', tone: 'good' };
    case 'proposed':
      return { label: 'pull request', tone: 'good' };
    case 'declined':
      return { label: 'not now', tone: 'muted' };
    case 'failed':
      return { label: 'did not pass', tone: 'bad' };
    default:
      return { label: t.state, tone: 'muted' };
  }
}
/** Who began a thread and what it is: "You asked Ben", "Ann asks you for work". */
export function threadHead({
  mine,
  kind,
  with: { name },
}: Pick<ThreadLine, 'mine' | 'kind' | 'with'>) {
  if (kind === 'work') return mine ? `You asked ${name} for work` : `${name} asks you for work`;
  return mine ? `You asked ${whose(name)} MyPi` : `${name} asked your MyPi`;
}

/** Runs of lines in a text as it is now that were copied from a file, of 3 lines or more. */
export function stillCopied(
  text: string,
  copied: ThreadDraft['copied'],
): { path: string; lines: number }[] {
  // As they were found: blank lines and lines of one character do not count, and spaces as one.
  const telling = (source: string) =>
    source
      .split('\n')
      .map((line, at) => ({ at, line: line.replace(/\s+/g, ' ').trim() }))
      .filter(({ line }) => line.length > 1);
  const mine = telling(text);
  return copied.flatMap(({ path, text: was }) => {
    const theirs = telling(was);
    let run = 0;
    let lines = 0;
    for (let i = 0; i < mine.length; i++)
      for (let j = 0; j < theirs.length; j++) {
        let n = 0;
        while (mine[i + n] && mine[i + n]?.line === theirs[j + n]?.line) n++;
        if (n <= run) continue;
        run = n;
        lines = mine[i + n - 1]!.at - mine[i]!.at + 1;
      }
    return run >= 3 ? [{ path, lines }] : [];
  });
}
/**
 * What the teammate will read under your answer as it is in the box: the shared notes it comes from,
 * and of the files that were read, those your words name.
 */
export const namedUnder = (
  draft: Pick<ThreadDraft, 'names' | 'files'>,
  text: string,
): ThreadSource[] => [
  ...draft.names.filter((s) => s.kind !== 'file'),
  ...draft.files
    .filter((path) => text.includes(path))
    .map((path) => ({ kind: 'file' as const, path })),
];
/** What a draft used: what it comes from first, then what was only read. */
export const byUse = (used: DraftSource[]) => ({
  from: used.filter((s) => s.cited),
  read: used.filter((s) => !s.cited),
});

/** A long answer's beginning, whole sentences where they fit, to start a note from. */
export function noteFrom(text: string, max: number = LIMIT.note): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const sentence = Math.max(...['. ', '! ', '? '].map((end) => cut.lastIndexOf(end)));
  if (sentence > max / 3) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut).trimEnd();
}
/**
 * The question that an answer is to, or nothing: their last words, but not a later "I mean the large ones.", which
 * is none by itself. A request for work asks nothing.
 */
export function askedIn(page: {
  kind: string;
  messages: { mine: boolean; text: string }[];
}): string {
  if (page.kind !== 'ask') return '';
  const theirs = page.messages.filter((m) => !m.mine).map((m) => m.text.trim());
  const last = theirs.at(-1) ?? '';
  if (/\?$/.test(last)) return last;
  return theirs.length === 1 ? last.replace(/[.!…]?$/, '?') : '';
}
/**
 * What is kept of an answer, to start a note from (0.35.1): with its question, since "On Tuesdays." alone says
 * nothing to whoever finds it. The person sees it before it is kept, and may change it. A long question is left
 * out, and so is one that would make the note too long.
 */
export function keptText(question: string, answer: string, max: number = LIMIT.note): string {
  const line = (text: string) => text.replace(/\s+/g, ' ').trim();
  const asked = line(question);
  const said = line(answer);
  if (!said) return '';
  const both = `${asked} ${said}`.trim();
  return asked.length <= 200 && both.length <= max ? both : noteFrom(said, max);
}
/** "1,204 of 4,000 characters", or by how much a text is too long. */
export function lengthWords(length: number, max: number): string {
  const n = (value: number) => value.toLocaleString('en-US');
  return length > max
    ? `${n(length - max)} character${length - max === 1 ? '' : 's'} too many`
    : `${n(length)} of ${n(max)} characters`;
}

/** Who gets an answer from a project, as it is chosen, and what each choice means. */
export const USES: readonly { use: AgentUse; label: string; means: string }[] = [
  {
    use: 'people',
    label: 'Its people',
    means:
      "Its people get answers from notes you shared. Anyone else's question comes to you with a draft.",
  },
  {
    use: 'team',
    label: 'Anyone in the team',
    means: 'The whole team gets answers from notes you shared.',
  },
  { use: 'ask', label: 'Ask me first', means: 'Every question comes to you with a draft.' },
  { use: 'never', label: 'Never', means: 'Nothing of it is used, not even in a draft for you.' },
];
export const useOf = (use: AgentUse) => USES.find((u) => u.use === use) ?? USES[3]!;
/** The choices a project has. No team has one of your private workspace, so none can get answers. */
export const usesFor = (own: boolean) =>
  own ? USES.filter((u) => u.use === 'ask' || u.use === 'never') : USES;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What a "who gets more" rule opens, counted: "12 private notes, 4 session summaries". */
export function opensWords({ notes, summaries, about }: MyPiOpens): string {
  const parts = [
    notes.length && plural(notes.length, 'private note'),
    summaries.length && plural(summaries.length, 'session summary', 'session summaries'),
    about.length && `${plural(about.length, 'note')} about you`,
  ].filter((part): part is string => !!part);
  return parts.length < 2
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}
/** What a rule gives, in a few words. */
export const allowWords = (rule: { notes: boolean; about: boolean }) =>
  [rule.notes && 'your private notes and session summaries', rule.about && 'notes about you']
    .filter(Boolean)
    .join(', and ');
