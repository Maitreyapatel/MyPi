// What a person typed and has not sent or saved yet (0.35). It stays while this tab is open: also when
// they look at another page, when a call fails, and when the page reads its data again. Closing the
// tab asks first. It is only in this tab's memory: a draft may hold private notes, so no word of one is
// written to the browser's storage, on this computer or in a paired browser.
import { useCallback, useSyncExternalStore } from 'react';

/** `of`: what the text was made from (a draft's time), so a changed text is known from a new one. */
export interface Typed {
  text: string;
  of?: number;
}
const typed = new Map<string, Typed>();
const listeners = new Set<() => void>();
const ask = (event: BeforeUnloadEvent) => event.preventDefault();

export const getTyped = (key: string): Typed | null => typed.get(key) ?? null;
/** Keep a text, or forget it (null): it was sent, saved or dropped. */
export function setTyped(key: string, value: Typed | null) {
  const before = typed.size;
  if (value) typed.set(key, value);
  else typed.delete(key);
  if (!before && typed.size) addEventListener('beforeunload', ask);
  if (before && !typed.size) removeEventListener('beforeunload', ask);
  for (const listener of listeners) listener();
}
/** It was sent: forget it, unless more was typed meanwhile. That is not sent, and stays. */
export function sentTyped(key: string, text: string) {
  if (getTyped(key)?.text === text) setTyped(key, null);
}
/** The text typed under this key, or null when there is none, and how to change it. */
export function useTyped(key: string) {
  const value = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => getTyped(key),
  );
  const set = useCallback((next: Typed | null) => setTyped(key, next), [key]);
  return [value, set] as const;
}
