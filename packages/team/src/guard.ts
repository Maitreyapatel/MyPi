import { findSecret, forTeam, type MemoryItem, type ShareState } from '@mypi/shared';

export interface Decision {
  share: ShareState;
  /** It looks personal: keep it to your own computers instead (0.20). */
  keep?: boolean;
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
 * Whether a project note may go to where its project syncs, checked every time before it is sent.
 * `personal`: your private workspace, which only you see; everything goes but notes with secrets
 * and notes kept to this computer. `team`: notes kept private, notes with secrets and, the first
 * time, notes that look personal stay with you (`memory share N` overrides it). Notes about you
 * never go to a project (they travel in your own `me:` project, see me.ts).
 */
export function shareCheck(
  item: MemoryItem,
  target: 'team' | 'personal' | boolean | null,
  names: string[] = [],
): Decision {
  const where = target === true ? 'team' : target === false ? null : target;
  if (item.kind !== 'project' || !where) return { share: 'local' };
  if (item.author) return { share: 'shared' };
  if (where === 'personal') {
    if (item.share === 'private' && item.privateTo !== 'me')
      return { share: 'private', why: 'kept on this computer' };
  } else if (item.share === 'private' || item.privateTo === 'me')
    return {
      share: 'private',
      why: item.privateTo === 'me' ? 'kept to your computers' : 'kept on this computer',
    };
  const secret = findSecret(item.text);
  if (secret) return { share: 'blocked', why: `contains ${secret}` };
  if (
    where === 'team' &&
    (item.share === 'local' || item.share === 'pending') &&
    looksPersonal(item, names)
  )
    return { share: 'private', why: 'looks personal', keep: true };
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
