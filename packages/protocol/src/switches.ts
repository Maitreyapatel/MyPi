import { sha256Hex } from './digest.js';
import { LIMITS } from './records.js';

/**
 * `mypi cloud off`, for all of a person's computers (0.35.8, feature `switches`). A server holds the last word about
 * each project that its person switched off, or on again. It knows the project by a fingerprint alone: what they did
 * not want there need not leave its address there.
 *
 * While a project is off, nobody makes it in their private workspace, an older MyPi neither, and their own project
 * (`me:`) takes no note and no summary of it. A team's project has nothing to do with it.
 */
export interface SwitchWord {
  /** The project, by `projectMark`. */
  mark: string;
  off: boolean;
  /** When it was said, by the server's clock. The newest word about a project counts, and at one moment "off". */
  at: number;
}
export interface Switches {
  words: SwitchWord[];
  /** The server's clock as it answered: a computer's own may be wrong. */
  now: number;
  /** As in `GET /v1/pull`: another one means that the server's data came back from a copy. */
  epoch?: string;
}
/** What a computer says with `POST /v1/switches`. */
export interface Said {
  mark: string;
  off: boolean;
  /** How long ago, in ms. Null: nobody knows, and any other word is newer (what MyPi before 0.35.8 wrote down). */
  ago: number | null;
  /**
   * With "off": it was said of the project under another name, and holds for this one. Then nobody makes the project,
   * but one that is there stays: its person never switched that off.
   */
  hold?: boolean;
  /** With "off": its id in the private workspace. Its key may be another by now than the one that this computer knows. */
  project?: string;
}
export interface SwitchesBody {
  /** None, where only records are named: a plain folder that never synced has no key. */
  words: Said[];
  /** With "off": what stands of them in `me:`, by the ids of the records, also where it names no project. */
  records?: string[];
  /**
   * Up to where this computer has read each project that goes by this, and `me:`: the `cursors` of `GET /v1/pull`, by the
   * project's id. Where something is newer, or it does not name the project, nothing is done (`NOT_READ`).
   */
  seen?: Record<string, number>;
}
export interface SwitchesAnswer {
  switches: Switches;
  /** Projects of the private workspace that went with it, by their id. */
  deleted: string[];
}
/** Why a server refuses (`code`): its person switched this project off. */
export const SWITCHED_OFF = 'switched-off';
/** And: it would delete what the computer that asks has not read. It may be nowhere else. */
export const NOT_READ = 'not-read';
/** The time of a word that nobody knows the time of: before every other. */
export const LONG_AGO = 1;
const MARK = /^[0-9a-f]{64}$/;
/**
 * The fingerprint of a person's project: of their account's id, and the project's key (`keyKind`). Two people have
 * two for the same repository. A git address counts without its port, as where a server looks for a project.
 */
export const projectMark = (user: string, key: string) =>
  sha256Hex(
    `${user}\n${key
      .trim()
      .toLowerCase()
      .replace(/^([^/:]+):\d+(?=\/)/, '$1')}`,
  );
/** Which of two words about one project counts. The first of two that say the same at one moment. */
export const newerWord = <T extends Pick<SwitchWord, 'off' | 'at'>>(
  a: T | null,
  b: T | null,
): T | null => (!a || !b ? (a ?? b) : b.at > a.at || (b.at === a.at && b.off && !a.off) ? b : a);

const isIds = (ids: unknown, most: number) =>
  ids === undefined ||
  (Array.isArray(ids) &&
    ids.length <= most &&
    ids.every((id) => typeof id === 'string' && !!id && id.length <= 200));
/** Why a server cannot take these words, or null. */
export function switchesProblem(body: Record<string, unknown>): string | null {
  const { words, records, seen } = body;
  const some = Array.isArray(records) && records.length > 0;
  if (!Array.isArray(words) || (!words.length && !some)) return 'Name at least one project.';
  if (words.length > LIMITS.switchesPerCall)
    return `Send at most ${LIMITS.switchesPerCall} projects at once.`;
  for (const word of words as unknown[]) {
    const { mark, off, ago, hold, project } = (word ?? {}) as Partial<Record<keyof Said, unknown>>;
    if (typeof mark !== 'string' || !MARK.test(mark))
      return 'That is not the fingerprint of a project.';
    if (typeof off !== 'boolean') return 'Say whether the project is off.';
    if (ago !== null && !(typeof ago === 'number' && Number.isFinite(ago) && ago >= 0))
      return 'Say how long ago that was.';
    if (hold !== undefined && typeof hold !== 'boolean')
      return 'That is not a word about a project.';
    if (!isIds(project === undefined ? project : [project], 1)) return 'That is not a project.';
  }
  if (!isIds(records, LIMITS.switchedRecords)) return 'Send fewer records at once.';
  const read =
    seen === undefined ? [] : seen && typeof seen === 'object' ? Object.values(seen) : [NaN];
  return read.length <= LIMITS.switches && read.every((n) => typeof n === 'number' && n >= 0)
    ? null
    : 'Say up to where you have read each project.';
}
