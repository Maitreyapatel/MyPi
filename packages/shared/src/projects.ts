import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { sep } from 'node:path';
import type { ProjectSuggestion } from './types.js';

/** What labels and suggestions need to know about a project (server side only). */
export interface ProjectRow {
  id: string;
  name: string;
  root: string | null;
  remote: string | null;
  label?: string | null;
  notes?: number;
  lastSeen?: number;
  missing?: boolean;
  /** A team project is never merged away. */
  team?: boolean;
  /** Syncs with a server (a team's project or your private workspace): it keeps its id. */
  synced?: boolean;
}
/**
 * How specific a project's identity is, so a folder's older project merges into its newer one:
 * git remote > first commit > git folder > home or a synced folder > plain folder > imported.
 */
export const projectRank = (id: string) =>
  id.startsWith('git:')
    ? 5
    : id.startsWith('root:')
      ? 4
      : id.startsWith('gitdir:')
        ? 3
        : id.startsWith('home:') || id.startsWith('folder:')
          ? 2
          : id.startsWith('path:')
            ? 1
            : 0;
export const pairKey = (a: string, b: string) => [a, b].sort().join('|');
const parts = (row: ProjectRow) => (row.root ?? '').split(sep).filter(Boolean);
/** A rename, "Home folder", "From an earlier version", or the folder or repository name. */
export function baseLabel(row: ProjectRow, home: string): string {
  if (row.label) return row.label;
  if (row.id.startsWith('legacy:')) return 'From an earlier version';
  if (row.root && home && row.root === home) return 'Home folder';
  return row.name;
}
/** Names shared by several projects (ignoring case) get the first folder name that tells them apart. */
export function projectLabels(rows: ProjectRow[], home: string): Map<string, string> {
  const labels = new Map(rows.map((row) => [row.id, baseLabel(row, home)]));
  const groups = new Map<string, ProjectRow[]>();
  for (const row of rows) {
    const key = labels.get(row.id)!.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((row, index) => {
      const mine = parts(row);
      const others = group.filter((r) => r !== row).map(parts);
      const differs = mine.find((part, i) => others.every((o) => o[i] !== part));
      const owner = row.remote?.split('/').at(-2);
      const ownerDiffers =
        owner && group.every((r) => r === row || !r.remote?.includes(`/${owner}/`));
      labels.set(
        row.id,
        `${labels.get(row.id)} · ${differs ?? (ownerDiffers ? owner : `copy ${index + 1}`)}`,
      );
    });
  }
  return labels;
}
const keepScore = (row: ProjectRow) => [
  row.team ? 1 : 0,
  row.synced ? 1 : 0,
  row.missing ? 0 : 1,
  projectRank(row.id),
  row.notes ?? 0,
  row.lastSeen ?? 0,
];
const better = (a: ProjectRow, b: ProjectRow) => {
  const [x, y] = [keepScore(a), keepScore(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i < 0 || x[i]! >= y[i]! ? a : b;
};
/** Pairs that look like one project: the same folder, a copy on another disk, or the same name. */
export function projectSuggestions(
  rows: ProjectRow[],
  separated: Set<string>,
  home: string,
): ProjectSuggestion[] {
  const tail = (row: ProjectRow) => parts(row).slice(-3).join('/');
  const out: ProjectSuggestion[] = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      const [a, b] = [rows[i]!, rows[j]!];
      if (a.id.startsWith('legacy:') || b.id.startsWith('legacy:')) continue;
      if (separated.has(pairKey(a.id, b.id)) || (a.team && b.team)) continue;
      const sameRoot = !!a.root && a.root === b.root;
      const copy = !sameRoot && parts(a).length > 2 && tail(a) === tail(b);
      const sameName = baseLabel(a, home).toLowerCase() === baseLabel(b, home).toLowerCase();
      if (!sameRoot && !copy && !sameName) continue;
      const into = better(a, b);
      const from = into === a ? b : a;
      out.push({
        from: from.id,
        into: into.id,
        why: sameRoot ? 'Same folder.' : copy ? 'Same folder on another disk.' : 'Same name.',
        // Merging away a project that syncs would leave the server's copy behind.
        ...(from.synced
          ? { blocked: 'Both sync with your server, so they can’t be merged here yet.' }
          : {}),
      });
    }
  return out;
}
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
/** A project in a temporary folder is hidden, unless the memory itself lives there (tests, demos). */
export function isTemporary(root: string | null, vault: string): boolean {
  // On macOS /tmp and /var/tmp are links into /private, so their real paths count too.
  const temps = [...new Set([tmpdir(), '/tmp', '/var/tmp'].flatMap((path) => [path, real(path)]))];
  const under = (path: string) => temps.some((t) => path === t || path.startsWith(t + sep));
  return !!root && under(root) && !under(vault) && !under(real(vault));
}
