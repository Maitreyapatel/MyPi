// Where a note applies, as the app reads and names it (0.34, STEP2 R1 and R6). No JSX: the
// tests read it as it is.
import type { MemoryItem } from '@mypi/shared';

/** A convention in a team project or a handbook is a "team rule"; the type keeps its name. */
export function noteLabel(item: Pick<MemoryItem, 'type' | 'project'>, inTeam: boolean): string {
  const team = inTeam || !!item.project?.startsWith('handbook:');
  return item.type === 'convention' && team ? 'team rule' : item.type;
}
/** The patterns someone typed, with commas or new lines between them. */
export const parsePaths = (text: string) =>
  text
    .split(/[,\n]/)
    .map((pattern) => pattern.trim())
    .filter(Boolean);
/** A note's patterns as one line to edit. */
export const pathsText = (paths?: readonly string[] | null) => (paths ?? []).join(', ');
/** Whether the typed patterns differ from the note's. */
export const pathsChanged = (paths: readonly string[] | null | undefined, typed: string) =>
  pathsText(parsePaths(typed)) !== pathsText(paths);
/** Whether a note offers a field for where it applies: a project's convention, or one with paths. */
export const takesPaths = (item: MemoryItem) =>
  item.kind === 'project' && (item.type === 'convention' || !!item.paths?.length);
