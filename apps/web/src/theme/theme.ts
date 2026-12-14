// The theme of this browser: follow the system (auto), or the light or dark one the person chose.
// The choice is kept in localStorage['mypi.theme'], per browser. /assets/theme.v1.js reads it
// before the first paint; this module changes it, keeps other tabs in step, and keeps the
// browser's own bars (theme-color) the colour of the page.
export type Theme = 'auto' | 'light' | 'dark';

const KEY = 'mypi.theme';
const listeners = new Set<() => void>();
let current: Theme | undefined;
let watching = false;

function stored(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto';
  }
}
/** Put a theme on the page, and tell whoever shows the choice. */
function apply(theme: Theme) {
  current = theme;
  const root = document.documentElement;
  if (theme === 'auto') delete root.dataset.theme;
  else root.dataset.theme = theme;
  // index.html has one theme-color per system scheme. A chosen theme takes both: the colour the
  // page has now. Auto gives each its own back.
  const page = theme === 'auto' ? '' : getComputedStyle(document.body).backgroundColor;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.dataset.auto ??= meta.content;
    meta.content = page || meta.dataset.auto;
  }
  for (const listener of listeners) listener();
}
/** What this browser shows: `auto` until the person chooses. */
export function getTheme(): Theme {
  return (current ??= stored());
}
/** Choose a theme for this browser. `auto` forgets the choice and follows the system again. */
export function setTheme(theme: Theme) {
  try {
    if (theme === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // No storage in this browser: the choice holds until the page closes.
  }
  apply(theme);
}
/** Start once per page: line the page up with the stored choice, and follow other tabs. */
export function watchTheme() {
  if (watching) return;
  watching = true;
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) apply(stored());
  });
  apply(stored());
}
/** Call `listener` after every change, made here or in another tab. Returns how to stop. */
export function onTheme(listener: () => void) {
  watchTheme();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
