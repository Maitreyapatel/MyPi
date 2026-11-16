import { useSyncExternalStore } from 'react';
import { api } from '../api.js';

type Action = { label: string; run: () => void };
let current: { text: string; action?: Action } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const subscribers = new Set<() => void>();
const show = (next: typeof current) => {
  current = next;
  for (const fn of subscribers) fn();
};
/** Say what happened, with one optional action (Undo, Open…). */
export function toast(text: string, action?: Action) {
  show(action ? { text, action } : { text });
  clearTimeout(timer);
  timer = setTimeout(() => show(null), action ? 9000 : 4000);
}
/** A change that can be taken back: the toast offers Undo for its journal batch. */
export function undoable(text: string, batch?: string) {
  const undo = () =>
    api<{ changes: number }>('memory/undo', { batch }).then(
      (r) => toast(`Undid ${r.changes} change${r.changes === 1 ? '' : 's'}.`),
      (e: Error) => toast(e.message),
    );
  toast(text, batch ? { label: 'Undo', run: () => void undo() } : undefined);
}
export function ToastHost() {
  const t = useSyncExternalStore(
    (fn) => (subscribers.add(fn), () => void subscribers.delete(fn)),
    () => current,
  );
  if (!t) return null;
  return (
    <div className="toast" role="status">
      {t.text}
      {t.action && (
        <button
          className="small"
          onClick={() => {
            t.action!.run();
            show(null);
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  );
}
