// A note you kept from the team, and learning from a session. The model that learns reads your notes, the
// kept ones too, so that it does not learn them twice. What it writes into a note your team has, or into
// a new one, goes to the team. So code looks at the words here: a prompt could not hold this.
import { commandName, getMeta, looksPersonal, type MemoryItem } from '@mypi/shared';
import type { Db } from './db.js';
import { keptOf, type Items, type Kept } from './items.js';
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
/** Of a transcript (`sessionWindow`), only what the person typed: no reply, command, tool or error. */
export const typedBy = (transcript: string) =>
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

/**
 * The kept note that a learned text takes its words from or says again, or null. It takes them when one
 * telling word is in the kept note and nowhere in the session, or two are and only the agent said them: it
 * may have had them from that very note. A new note says it again when most of its words are the kept note's.
 * `before`: the text of the note that is changed, whose words are no news.
 *
 * A note about you is read beside the others too, and no team may have it. Its words are often common ones
 * ("prefers short answers"), so two that nobody said tell, or most of its words when you did not type them.
 */
export const fromKept = (
  text: string,
  kept: readonly MemoryItem[],
  said: { transcript: string; before?: string },
): MemoryItem | null => keptWords(kept, said)(text);
/**
 * The same question for many texts (`fromKept`). `read`: the notes a model is known to have read. One word
 * of another does not tell: the model may have it from anywhere, so it is judged as a note about you is.
 */
export function keptWords(
  kept: readonly MemoryItem[],
  {
    transcript,
    before,
    read,
  }: { transcript: string; before?: string; read?: ReadonlySet<number> | null },
): (text: string) => MemoryItem | null {
  if (!kept.length) return () => null;
  const old = tellingWords(before ?? '');
  const said = [...tellingWords(transcript), ...old];
  const typed = [...tellingWords(typedBy(transcript)), ...old];
  const notes = kept.map((note) => ({
    note,
    theirs: tellingWords(note.text),
    tells: keptOf(note) !== null && (!read || read.has(note.id)),
  }));
  return (text) => {
    const words = tellingWords(text);
    const takes = ({ note, theirs, tells }: (typeof notes)[number]) => {
      const its = words.filter((word) => near(word, theirs));
      const unsaid = its.filter((word) => !same(word, said)).length;
      const untyped = its.filter((word) => !same(word, typed)).length;
      const mostly = its.length > 2 && its.length >= words.length * 0.6;
      if (tells) return unsaid > 0 || untyped > 1 || (before === undefined && mostly);
      const hers = keptOf(note) !== null || note.kind === 'profile' || looksPersonal(note);
      return hers && (unsaid > 1 || (untyped > 1 && mostly));
    };
    return notes.find(takes)?.note ?? null;
  };
}

/**
 * A model writes a note for its person: Ask MyPi, or an agent through its tools (0.34.2). It may have read
 * any note of theirs, so words of one they keep, or of one about them, make the new one kept too. `said`:
 * what the person typed there, as far as it is known. `old`: the note that it corrects.
 */
export function keptWhenWritten(
  db: Db,
  items: Items,
  text: string,
  { said = [], old }: { said?: readonly string[]; old?: MemoryItem } = {},
): Kept {
  const notes = keptIn(items).filter((note) => note.id !== old?.id);
  const transcript = said.map((words) => `user: ${words.replace(/\s+/g, ' ')}`).join('\n');
  if (!fromKept(text, notes, { transcript, ...(old ? { before: old.text } : {}) })) return null;
  return getMeta<string[]>(db, 'team.features')?.includes('me') ? 'me' : 'here';
}
/** What the answer says of such a note. */
export const keptNote = (id: number) =>
  `It has words of a note you keep, so it stays yours. To share it: \`${commandName()} memory share ${id}\`.`;
