import { useSyncExternalStore } from 'react';
import { getTheme, onTheme, setTheme, type Theme } from '../theme/theme.js';

const CHOICES: { id: Theme; label: string; help: string }[] = [
  { id: 'auto', label: 'Auto', help: 'Light or dark, as your system is set.' },
  { id: 'light', label: 'Light', help: 'Always light in this browser.' },
  { id: 'dark', label: 'Dark', help: 'Always dark in this browser.' },
];
/** Auto, Light or Dark for this browser. Needs only the theme's stylesheets. */
export function ThemeChoice() {
  const theme = useSyncExternalStore(onTheme, getTheme);
  return (
    <div className="segmented" role="radiogroup" aria-label="Theme">
      {CHOICES.map((choice) => (
        <button
          key={choice.id}
          role="radio"
          aria-checked={theme === choice.id}
          title={choice.help}
          onClick={() => setTheme(choice.id)}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}
