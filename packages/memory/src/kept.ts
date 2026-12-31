// A note you kept from the team, and learning from a session. The model that learns reads your notes, the
// kept ones too, so that it does not learn them twice. What it writes into a note your team has, or into
// a new one, goes to the team. So code looks at the words here: a prompt could not hold this.
import {
  commandName,
  getMeta,
  isRunSession,
  looksPersonal,
  RUN_SESSION_PREFIX,
  type MemoryItem,
} from '@mypi/shared';
import type { Db, Row } from './db.js';
import { keptOf, toItem, type Items, type Kept } from './items.js';
import { projectsOf } from './topic-read.js';
import { handbookFor } from './search.js';
import { tellingWords } from './terms.js';

/**
 * Your notes whose words are not for a team: those you keep in these projects (every project without a
 * list), those about you, and those that look personal, which no team was given by an act of yours.
 */
export const keptIn = (items: Items, projects?: readonly (string | null | undefined)[]) =>
  items.list({ limit: 100_000 }).filter((item) => {
    if (item.author) return false;
    if (item.kind === 'profile') return true;
    if (projects && !projects.includes(item.project)) return false;
    return keptOf(item) !== null || personalStill(items, item);
  });
/**
 * It looks personal, and its person has not shared it: a team's first look keeps it (`TeamSync.mayGo`).
 * One that a team has was shared, though this computer may not know by which act.
 */
export const personalStill = (items: Items, item: MemoryItem) =>
  looksPersonal(item) && items.said(item.id)?.how !== 'open' && !items.withTeam(item);
/** Your notes in a team's project that the team does not have, and that are not on their way there (0.35.7). */
export function waitingIn(items: Items, project: string | null | undefined): MemoryItem[] {
  const team = items.db.prepare('SELECT 1 FROM team_projects WHERE project = ? AND personal = 0');
  if (!project || !team.get(project)) return [];
  return items
    .list({ project, kind: 'project', limit: 100_000 })
    .filter((n) => !n.author && (n.share === 'local' || n.share === 'blocked'));
}
/** Of a transcript (`sessionWindow`), only what the person typed: no reply, command, tool or error. */
const typedBy = (transcript: string) =>
  transcript
    .split(/\n(?=user: |assistant: |\$ |\(| {2}error: )/)
    .filter((turn) => turn.startsWith('user: '))
    .map((turn) => turn.slice(6))
    .join('\n');
/** The same word in another form, taken widely: "renamed" is in "Renaming the field". */
const near = (word: string, words: readonly string[]) => {
  // Four letters at least: "stay" is not "state".
  const stem = word.slice(0, Math.max(4, word.length - 2));
  return words.some((other) => other.startsWith(stem));
};
/** The same word, taken narrowly: "order" is "orders", and "state" is not "status". */
const same = (word: string, words: readonly string[]) =>
  words.some(
    (other) =>
      other === word ||
      (Math.min(word.length, other.length) > 3 &&
        Math.abs(word.length - other.length) < 4 &&
        (other.startsWith(word) || word.startsWith(other))),
  );

/** Asked for few of the notes, and then for many texts. */
const once = (ask: () => boolean) => {
  let answer: boolean | undefined;
  return () => (answer ??= ask());
};

/** What is known of the writer of a text, and of the notes it may have words of. */
export interface Judged {
  /** The session: what the person typed, and what was said beside that. */
  transcript: string;
  /** Words that are no news where the text goes: what the open notes there say. Nobody typed them. */
  known?: string;
  /** The text of the note that is changed: its words are no news. */
  before?: string;
  /**
   * The notes an agent was given; null: nobody knows, so any. Left out for a model that MyPi asks: it had all
   * of `kept` before it.
   */
  read?: ReadonlySet<number> | null;
  /** MyPi keeps this note by itself (`Items.keptByItself`): one word of it does not tell. */
  byItself?: (id: number) => boolean;
}
/**
 * The kept note that a learned text takes its words from or says again, or null. It takes them when one
 * telling word is in the kept note and nowhere in the session, or two are and only the agent said them: it
 * may have had them from that very note. A new note says it again when most of its words are the kept note's.
 *
 * A note about you is read beside the others too, and no team may have it. Its words are often common ones
 * ("prefers short answers"), so two that nobody said tell, or most of its words when you did not type them.
 */
export const fromKept = (
  text: string,
  kept: readonly MemoryItem[],
  judged: Judged,
): MemoryItem | null => keptWords(kept, judged)(text);
/**
 * The same question for many texts (`fromKept`). An agent that writes in a project has most of its words from
 * there: "deploy" in a note about you says nothing. So by one word tells only a note that you keep and that it
 * was given (`read`), or may have been. By two tell the other ones you keep (it may have heard of them
 * elsewhere: in a summary, or in the shell), and those about you that it was given. The rest tell when the text
 * says them again. One that MyPi keeps by itself is judged as a note about you is.
 */
export function keptWords(
  kept: readonly MemoryItem[],
  { transcript, known = '', before, read, byItself }: Judged,
): (text: string) => MemoryItem | null {
  if (!kept.length) return () => null;
  const old = tellingWords(before ?? '');
  const said = [...new Set([...tellingWords(`${transcript}\n${known}`), ...old])];
  const typed = [...tellingWords(typedBy(transcript)), ...old];
  const notes = kept.map((note) => ({
    note,
    theirs: tellingWords(note.text),
    given: read === undefined || !!read?.has(note.id),
    /** You keep it, by a word of yours. */
    yours: once(() => keptOf(note) !== null && !byItself?.(note.id)),
  }));
  return (text) => {
    const words = tellingWords(text);
    const takes = ({ note, theirs, given, yours }: (typeof notes)[number]) => {
      const its = words.filter((word) => near(word, theirs));
      if (!its.length) return false;
      const unsaid = its.filter((word) => !same(word, said)).length;
      const untyped = its.filter((word) => !same(word, typed)).length;
      const mostly = its.length > 2 && its.length >= words.length * 0.6;
      if ((untyped > 1 && mostly) || (given && unsaid > 1)) return true;
      // Three words of a note that it was given are no chance, though the open notes have each of them.
      if (untyped > 2 && read?.has(note.id)) return true;
      if (unsaid > 1 && yours()) return true;
      const one = unsaid > 0 || untyped > 1 || (before === undefined && mostly);
      return one && (given || !read) && yours();
    };
    return notes.find(takes)?.note ?? null;
  };
}

/**
 * Whether a learned text took words from one of these notes (0.35.7): two of its telling words are in the note, and nobody
 * said them in the session, nor does the note that is changed or an open one (`known`). The model that learns was given
 * them all. For notes that wait for their person: what an agent said of the same thing is ordinary work.
 */
export function tookWords(
  text: string,
  notes: readonly MemoryItem[],
  { transcript, known = '', before = '' }: Judged,
): boolean {
  if (!notes.length) return false;
  const said = [...new Set(tellingWords(`${transcript}\n${known}\n${before}`))];
  const words = tellingWords(text).filter((word) => !same(word, said));
  return (
    words.length > 1 &&
    notes.some((note) => {
      const theirs = tellingWords(note.text);
      return words.filter((word) => near(word, theirs)).length > 1;
    })
  );
}

/**
 * Whether a text says one of these notes again (0.35.6): most of its telling words are there, and one of them
 * is in none of the `open` texts.
 */
export function saysAgain(
  text: string,
  notes: readonly MemoryItem[],
  open: readonly string[],
): boolean {
  const words = new Set(tellingWords(text));
  const known = new Set(tellingWords(open.join('\n')));
  return notes.some((note) => {
    const its = tellingWords(note.text);
    const said = its.filter((word) => words.has(word));
    return said.length * 2 > its.length && said.some((word) => !known.has(word));
  });
}

/** The notes MyPi gave the agent of this session, by its log, with the notes of their lines. Null: no log. */
export function readIn(items: Items, session: string): ReadonlySet<number> | null {
  const rows = items.db.prepare('SELECT refs FROM recalls WHERE session = ?').all(session);
  if (!rows.length) return null;
  const refs = rows.flatMap((row) => JSON.parse(String((row as Row).refs)) as string[]);
  const ids = refs.filter((ref) => ref.startsWith('m:')).map((ref) => Number(ref.slice(2)));
  return new Set([...new Set(ids)].flatMap((id) => [id, ...items.line(id)]));
}
const onlyTeam = (db: Db, session: string) =>
  isRunSession(session) &&
  !!db
    .prepare("SELECT 1 FROM tasks WHERE id = ? AND private = 0 AND reads LIKE 'team:%'")
    .get(session.slice(RUN_SESSION_PREFIX.length));
/** Who wrote a note for its person, as far as it is known. */
export interface Writer {
  /** What the person typed there. */
  said?: readonly string[];
  /** The agent's session: the log says which notes it was given. */
  session?: string | undefined;
  /** The project the note is for: what its team has, everybody there may say. */
  project?: string | null;
  /** The note that it corrects. */
  old?: MemoryItem;
}
/**
 * A model writes a note for its person: Ask MyPi, or an agent through its tools (0.34.2). Words of a note
 * they keep, or most of one about them, make the new one kept too.
 */
export function keptWhenWritten(
  db: Db,
  items: Items,
  text: string,
  { said = [], session, project = null, old }: Writer = {},
): Kept {
  // A run that is given only what its team has (0.35) can repeat no other note.
  if (session && onlyTeam(db, session)) return null;
  const notes = keptIn(items).filter((note) => note.id !== old?.id);
  if (!notes.length) return null;
  // Nor is what waits for its person: no team has read it.
  const mine = new Set([...notes, ...waitingIn(items, project)].map((note) => note.id));
  const places = [project, handbookFor(db, project)];
  const open = items
    .list({ limit: 100_000 })
    .filter((note) => places.includes(note.project) && !mine.has(note.id));
  const transcript = said.map((words) => `user: ${words.replace(/\s+/g, ' ')}`).join('\n');
  const taken = fromKept(text, notes, {
    transcript,
    known: project ? open.map((note) => note.text).join(' ') : '',
    read: session ? readIn(items, session) : null,
    byItself: (id) => items.keptByItself(id),
    ...(old ? { before: old.text } : {}),
  });
  if (!taken) return null;
  // With no server yet it is for the person's computers: it goes there once they sign in.
  return getMeta<string[]>(db, 'team.features')?.includes('me') === false ? 'here' : 'me';
}
/** What the answer says of a note that a team does not get yet (0.35.7). */
export const waitsNote = () =>
  `Your team does not have it yet: it waits for you to share it. \`${commandName()} team share\` shows what waits, and asks.`;
/** What the answer says of such a note. */
export const keptNote = (id: number) =>
  `It has words of a note that is only yours, so it stays yours. To share it: \`${commandName()} memory share ${id}\`.`;

/**
 * Whether a name has words of a note kept on this computer, in its project (0.34.2): a model made the name from a topic's
 * notes. Since 0.39 every note kept here in the project counts, not only those in the topic now: the name may be older than
 * a move out of the topic. Then it stays here too. A note held back for a secret counts as one kept here.
 */
export function namedFromKept(
  db: Db,
  scope: string,
  topic: number,
  name: string,
  /** What one look already read, for the next name it asks about (`keptMemo`). */
  memo: KeptMemo = keptMemo(),
): boolean {
  let here = memo.here.get(scope);
  if (!here) {
    const projects = JSON.stringify([...projectsOf(db, scope)]);
    here = (
      db
        .prepare(
          `SELECT * FROM items WHERE author IS NULL AND share IN ('private', 'blocked') AND project IN (SELECT value FROM json_each(?))`,
        )
        .all(projects) as Row[]
    )
      .map(toItem)
      .filter((note) => keptOf(note) === 'here' || note.share === 'blocked');
    memo.here.set(scope, here);
  }
  if (!here.length) return false;
  let transcript = memo.transcript.get(topic);
  if (transcript === undefined) {
    const others = (
      db.prepare('SELECT * FROM items WHERE topic = ? AND author IS NULL').all(topic) as Row[]
    )
      .map(toItem)
      .filter((note) => keptOf(note) !== 'here' && note.share !== 'blocked')
      .map((note) => note.text);
    transcript = `user: ${others.join(' ').replace(/\s+/g, ' ')}`;
    memo.transcript.set(topic, transcript);
  }
  return fromKept(name, here, { transcript }) !== null;
}
/** The notes kept here of each project, and the other notes' words of each topic, as one look read them. */
export interface KeptMemo {
  here: Map<string, MemoryItem[]>;
  transcript: Map<number, string>;
}
export const keptMemo = (): KeptMemo => ({ here: new Map(), transcript: new Map() });
