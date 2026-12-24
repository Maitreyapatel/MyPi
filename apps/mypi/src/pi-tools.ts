// Pi searches files with fd and ripgrep. When this computer has neither, it gets them from GitHub at its first
// start, and says "Downloading…" and no more. MyPi says what and from where before that (0.35.1).
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** What Pi is about to fetch, in a sentence, or null when it has what it needs or may not. */
export function piToolsNote(agentDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (/^(1|true|yes)$/i.test(env.PI_OFFLINE ?? '')) return null;
  const places = [join(agentDir, 'bin'), ...(env.PATH ?? '').split(delimiter).filter(Boolean)];
  const has = (...names: string[]) =>
    places.some((place) => names.some((name) => existsSync(join(place, name))));
  const missing = [...(has('fd', 'fdfind') ? [] : ['fd']), ...(has('rg') ? [] : ['ripgrep'])];
  return missing.length
    ? `Pi searches files with ${missing.join(' and ')}. It gets ${missing.length === 1 ? 'it' : 'them'} from github.com now, once.`
    : null;
}
