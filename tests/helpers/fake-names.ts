// What a name may hold on the stand-in server, as the real one judges it (0.35, MyPi-cloud, names.ts): the
// names people read in a thread, of a person, a team and a project.
import { hasHidden, serverText } from '@mypi/protocol';

/** Whether text is whole: no half of a character in it. */
export const isWhole = (text: string) => !/\p{Surrogate}/u.test(text);
const isPlain = (name: string) => !hasHidden(name) && isWhole(name);
const cut = (name: string, most: number) =>
  name
    .trim()
    .slice(0, most)
    .replace(/\p{Surrogate}$/u, '')
    .trimEnd();
/** "Your MyPi" and "Ben's MyPi" are how a MyPi is named beside what it says. */
const isAMyPis = (name: string) =>
  /^your mypi$|\p{Letter}['\u2018\u2019\u02bc`\u00b4]s mypi$/iu.test(
    name.normalize('NFKC').replace(/\s+/g, ' ').trim(),
  );
/** Why a person cannot be called this, or null. */
export function personProblem(name: string): string | null {
  if (!name.trim() || name.trim().length > 60) return 'Give your name (up to 60 characters).';
  if (!isPlain(name.trim())) return 'Your name holds a character people cannot see. Type it again.';
  return isAMyPis(name) ? 'That is how a MyPi is named. Give your own name.' : null;
}
/** Why a team cannot be called this, or null. */
export function teamProblem(name: string): string | null {
  const clean = cut(name, 60);
  if (clean.length < 2) return 'Give the team a name (2 to 60 characters).';
  return isPlain(clean)
    ? null
    : 'The team’s name holds a character people cannot see. Type it again.';
}
/** A project is named after a folder, and nobody is there to type it again: what is hidden goes. */
export const projectName = (name: string) => {
  const short = cut(name, 80);
  return isPlain(short) ? short : serverText(short.replace(/\p{Surrogate}/gu, ''));
};
