// Where a note applies (0.34, STEP2 R6): "Applies to tests/**" under its text, and the field that
// changes it. And what a convention is called on screen: in a team, a "team rule" (R1).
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

/** "Applies to `tests/**`, `src/db/*.ts`" under a note; nothing for a note that applies everywhere. */
export function AppliesTo({ paths }: { paths?: readonly string[] | null | undefined }) {
  if (!paths?.length) return null;
  return (
    <p className="note-paths">
      Applies to{' '}
      {paths.map((pattern, i) => (
        <span key={pattern}>
          {i > 0 && ', '}
          <code>{pattern}</code>
        </span>
      ))}
    </p>
  );
}
/** The field for where a note applies. Empty means everywhere. */
export function PathsField({
  value,
  onChange,
  label = 'Applies to',
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  return (
    <label className="paths-field">
      <span>{label}</span>
      <input
        value={value}
        maxLength={1800}
        spellCheck={false}
        autoCapitalize="off"
        onChange={(e) => onChange(e.target.value)}
        placeholder="Everywhere, or tests/**, src/db/*.ts"
      />
    </label>
  );
}
