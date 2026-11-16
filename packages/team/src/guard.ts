import { findSecret, forTeam, type MemoryItem, type ShareState } from '@mypi/shared';

export interface Decision {
  share: ShareState;
  /** Why a note stays here, in a few words. */
  why?: string;
  /** The text as teammates see it (home folders become ~). */
  text?: string;
}
/** Preferences, first-person notes and notes about "the user" are usually about the person. */
const FIRST_PERSON = /\b(I|I'm|I've|I'd)\b/;
const ABOUT_YOU = /\b(me|my|mine|the user|user (prefers|likes|wants|has|had)|user['’]s)\b/i;
export const looksPersonal = (item: Pick<MemoryItem, 'type' | 'text'>, names: string[] = []) =>
  item.type === 'preference' ||
  FIRST_PERSON.test(item.text) ||
  ABOUT_YOU.test(item.text) ||
  names.some((name) => name.length > 2 && new RegExp(`\\b${name}\\b`, 'i').test(item.text));
/**
 * Whether a note may go to the team, checked every time before it is sent. Notes about you, notes
 * you keep private and notes with secrets never go. The "looks personal" check decides only the
 * first time; `memory share N` overrides it.
 */
export function shareCheck(item: MemoryItem, inTeam: boolean, names: string[] = []): Decision {
  if (item.kind !== 'project' || !inTeam) return { share: 'local' };
  if (item.author) return { share: 'shared' };
  if (item.share === 'private') return { share: 'private', why: 'kept private' };
  const secret = findSecret(item.text);
  if (secret) return { share: 'blocked', why: `contains ${secret}` };
  if ((item.share === 'local' || item.share === 'pending') && looksPersonal(item, names))
    return { share: 'private', why: 'looks personal' };
  return { share: 'shared', text: forTeam(item.text) };
}
/** Where a note came from, as teammates see it (research and web notes wait for an OK). */
export const sourceKind = (source: string) =>
  source.startsWith('research')
    ? 'research'
    : /^(web|ask)/.test(source)
      ? 'web'
      : source.startsWith('import')
        ? 'import'
        : /^(user|tool|owner|manual)/.test(source)
          ? 'manual'
          : 'session';
