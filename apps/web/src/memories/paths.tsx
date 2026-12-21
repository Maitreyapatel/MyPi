// Where a note applies (0.34, STEP2 R6): "Applies to tests/**" under its text, and the field that
// changes it. What the patterns mean on screen is in where.ts.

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
