import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Paths } from './paths.js';

export interface ContextFile {
  id: string;
  name: string;
  kind: string;
  vault: string;
}
/** The memories in <config>/contexts/*.json, read without the CLI (hooks and the MCP server). */
export function readContexts(paths: Paths): ContextFile[] {
  const dir = join(paths.config, 'contexts');
  const out: ContextFile[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return out;
  }
  for (const name of names)
    try {
      const raw = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>;
      if (typeof raw.id === 'string')
        out.push({
          id: raw.id,
          name: String(raw.name ?? raw.id),
          kind: String(raw.kind ?? ''),
          vault: String(raw.vault_path ?? ''),
        });
    } catch {
      /* skip an unreadable context */
    }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
/** The selected memory: MYPI_CONTEXT (a name or id), else the active one, else the only one. */
export function pickContext(paths: Paths, wanted?: string): ContextFile | null {
  const all = readContexts(paths);
  if (wanted) return all.find((c) => c.name === wanted || c.id === wanted) ?? null;
  let active = '';
  try {
    active = readFileSync(join(paths.config, 'contexts', 'active'), 'utf8').trim();
  } catch {
    /* none selected */
  }
  return all.find((c) => c.id === active) ?? (all.length === 1 ? all[0]! : null);
}
