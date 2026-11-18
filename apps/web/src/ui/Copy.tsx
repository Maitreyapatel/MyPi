import { useEffect, useRef, useState } from 'react';

/** Put text on the clipboard; false when the browser does not allow it here. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
/** A Copy button that says "Copied" for a moment (or selects `fallback` to copy by hand). */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [said, setSaid] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="small copy-btn"
      aria-label={`${label}: ${text}`}
      onClick={() =>
        void copyText(text).then((ok) => {
          setSaid(ok ? 'Copied' : 'Select it and copy');
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setSaid(''), 1600);
        })
      }
    >
      {said || label}
    </button>
  );
}
/** One command to copy as it is, with where to run it. */
export function CopyLine({ command, where }: { command: string; where?: string | undefined }) {
  return (
    <div className="copy-line">
      <code>{command}</code>
      <CopyButton text={command} />
      {where && <span className="small muted">{where}</span>}
    </div>
  );
}
