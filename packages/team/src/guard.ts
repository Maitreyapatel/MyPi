import type { Db, Row } from '@mypi/memory';
import {
  findSecret,
  forTeam,
  looksPersonal as personal,
  type MemoryItem,
  type ShareState,
} from '@mypi/shared';

export interface Decision {
  share: ShareState;
  /** It looks personal: keep it to your own computers instead (0.20). */
  keep?: boolean;
  /** Why a note stays here, in a few words. */
  why?: string;
  /** The text as teammates see it (home folders become ~). */
  text?: string;
}
/** The same check as the server's (it lives in the protocol): a note that reads as about you. */
export const looksPersonal = (item: Pick<MemoryItem, 'type' | 'text'>, names: string[] = []) =>
  personal(item, names);
/**
 * Whether a project note may go to where its project syncs, checked every time before it is sent.
 * `personal`: your private workspace, which only you see; everything goes but notes with secrets
 * and notes kept to this computer. `team`: notes kept private, notes with secrets and, the first
 * time, notes that look personal stay with you, and those of a run that read all your notes
 * (`memory share N` overrides it). Notes about you never go to a project (they travel in your own
 * `me:` project, see me.ts).
 */
export function shareCheck(
  item: MemoryItem,
  target: 'team' | 'personal' | boolean | null,
  names: string[] = [],
  /** It was learned by a run that read all your notes (`fromFullRun`, 0.35), so it may repeat one. */
  readAll = false,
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
  if (where === 'team' && (item.share === 'local' || item.share === 'pending')) {
    if (looksPersonal(item, names)) return { share: 'private', why: 'looks personal', keep: true };
    if (readAll) return { share: 'private', why: 'its run read all your notes', keep: true };
  }
  return { share: 'shared', text: forTeam(item.text) };
}
/**
 * Whether a run read more than the team of `workspace` has (0.35): a private one, or one that began in
 * your private workspace or in a project that did not sync. Null: it is not on this computer any more.
 */
export function readMore(db: Db, run: string, workspace: string | null): boolean | null {
  const row = db.prepare('SELECT private, reads FROM tasks WHERE id = ?').get(run) as
    | Row
    | undefined;
  return row ? !!row.private || row.reads !== `team:${workspace ?? ''}` : null;
}
/** Whether such a run learned this note, or one of which nothing is known. */
export const fromFullRun = (db: Db, item: MemoryItem, workspace: string | null): boolean =>
  !item.author &&
  item.source.startsWith('research') &&
  readMore(db, item.source.slice('research:'.length), workspace) !== false;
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
