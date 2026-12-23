// The exact words a model gets about a teammate's question (0.35, STEP3 A2, A4). These functions are
// pure: the whole request is made of their input and one fixed instruction (`prompts/`). What an
// answer that goes by itself may hold was decided before, by `answerSources` in @mypi/team.
import { agentLine, cleanLines, forTeam, promptFile, truncate, type Episode } from '@mypi/shared';

/** The messages of the thread, before the question, that a model gets again. */
export const EARLIER_MESSAGES = 6;
/** Who wrote an earlier message: who asks, whose MyPi this is, or that MyPi. */
export interface EarlierMessage {
  from: 'asker' | 'person' | 'mypi';
  text: string;
}
/** One note or summary, as words. Whether it is private is not said, so it cannot be repeated. */
export interface RequestNote {
  text: string;
  /** The team's project it is in, by name; null for any other. */
  project: string | null;
  at: number;
}
export interface AskedQuestion {
  /** The name of the person whose MyPi this is. */
  person: string;
  /** The name of the teammate who asks. */
  asker: string;
  question: string;
  /** The project the thread is about, by its name in the team; null when it names none. */
  project: string | null;
  /** Every earlier message of this thread, oldest first. The last 6 are used. */
  earlier: readonly EarlierMessage[];
  /** The person's page, or null. */
  page: string | null;
}
export interface ModelRequest {
  system: string;
  user: string;
}

/** The words of a session summary: what it was for, what happened, what was decided and what is open. */
export const summaryWords = (e: Episode): string =>
  truncate(
    agentLine(
      forTeam(
        [
          e.goal && `Goal: ${e.goal}`,
          e.summary,
          e.decisions.length && `Decided: ${e.decisions.join('; ')}`,
          e.openThreads.length && `Open: ${e.openThreads.join('; ')}`,
          e.nextStep && `Next: ${e.nextStep}`,
        ]
          .filter(Boolean)
          .join(' | '),
      ),
    ),
    1500,
  );
/**
 * A value as JSON, so no text in it can end its place and pose as something else. `@`, `$` and `<`
 * are written as escapes. Claude Code adds the file behind an `@/path` to the message, and Codex the
 * skill behind a `$name`, whoever wrote them. In JSON those characters stand only inside strings.
 */
export const asData = (value: unknown): string =>
  JSON.stringify(value, null, 1).replace(
    /[@$<]/g,
    (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const day = (at: number) =>
  Number.isFinite(at) && at > 0 && at < 8.64e15 ? new Date(at).toISOString().slice(0, 10) : null;
const asked = (input: AskedQuestion) => ({
  person: agentLine(input.person),
  asker: agentLine(input.asker),
  question: cleanLines(input.question),
  ...(input.project ? { project: agentLine(input.project) } : {}),
  earlier: input.earlier
    .slice(-EARLIER_MESSAGES)
    .map(({ from, text }) => ({ from, text: cleanLines(text) })),
});

/** Notes and summaries as numbered sources: 1, 2, 3…, in the order given. */
const numbered = (notes: readonly RequestNote[]) =>
  notes.map(({ text, project, at }, i) => {
    const learned = day(at);
    return {
      n: i + 1,
      ...(project ? { project: agentLine(project) } : {}),
      ...(learned ? { learned } : {}),
      text: agentLine(text),
    };
  });

/**
 * The whole request for an answer that goes by itself. The notes are the sources 1, 2, 3…, in the
 * order given, and the page is the one after them.
 */
export function answerRequest(
  input: AskedQuestion & { notes: readonly RequestNote[] },
): ModelRequest {
  const notes = numbered(input.notes);
  const page = input.page
    ? [{ n: notes.length + 1, page: true, text: cleanLines(input.page) }]
    : [];
  return {
    system: promptFile(import.meta.url, 'answer'),
    user: asData({ ...asked(input), sources: [...notes, ...page] }),
  };
}
/** The request that starts a draft for the person: its notes come later, through a tool. */
export function draftRequest(input: AskedQuestion): ModelRequest {
  return {
    system: promptFile(import.meta.url, 'answer-draft'),
    user: asData({
      ...asked(input),
      ...(input.page ? { page: cleanLines(input.page) } : {}),
    }),
  };
}
/** What the plan of a request is made for: the project it is in, and where its own test would stand. */
export interface PlanPlace {
  /** The project's name. */
  project: string;
  /** Its own test command, when MyPi knows it. */
  tests: string | null;
  /** The folder of the request's own test, from the top of the project. */
  folder: string;
}
/**
 * The request that starts a plan for the person (STEP3 A9). The page about them is not in it: what is
 * theirs alone must not get into a goal or a check, which end in a commit and a report.
 */
export function planRequest(input: Omit<AskedQuestion, 'page'>, place: PlanPlace): ModelRequest {
  const { person, asker, question, earlier } = asked({ ...input, page: null });
  return {
    system: promptFile(import.meta.url, 'work-plan'),
    user: asData({
      person,
      asker,
      request: question,
      earlier,
      project: agentLine(place.project),
      ...(place.tests ? { tests: agentLine(place.tests) } : {}),
      folder: place.folder,
    }),
  };
}
/**
 * The whole request for a second look at an answer that went by itself (STEP3 A3b), for its person only:
 * the question, that answer, and the notes the answer could not have. The page is not in it.
 */
export function lookRequest(
  input: AskedQuestion & { answer: string; notes: readonly RequestNote[] },
): ModelRequest {
  return {
    system: promptFile(import.meta.url, 'second-look'),
    user: asData({
      ...asked(input),
      answer: cleanLines(input.answer),
      notes: numbered(input.notes),
    }),
  };
}
