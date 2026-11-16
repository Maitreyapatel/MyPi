import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandName } from '@mypi/shared';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};
export const VERSION = manifest.version;
const self = fileURLToPath(import.meta.url);
/** Newest source mtime when running from TypeScript, so dev daemons restart after edits. */
function sourceStamp(): number {
  const root = join(self, '..', '..', '..', '..');
  let newest = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.md'))
        newest = Math.max(newest, statSync(path).mtimeMs);
    }
  };
  for (const dir of [
    'apps/mypi/src',
    'packages/shared/src',
    'packages/memory/src',
    'packages/research/src',
    'packages/extension/src',
    'packages/assistant/src',
    'packages/team/src',
    'packages/mcp/src',
    'packages/protocol/src',
  ])
    try {
      walk(join(root, dir));
    } catch {
      /* package not present */
    }
  return newest;
}
/** Changes whenever the code changes, so a stale daemon can be replaced. */
export const BUILD = `${VERSION}+${Math.round(self.endsWith('.ts') ? sourceStamp() : statSync(self).mtimeMs).toString(36)}`;
export const COMMAND = commandName();
