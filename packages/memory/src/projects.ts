import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import {
  getMeta,
  localProjectId,
  pairKey,
  projectLabels,
  projectRank,
  setMeta,
  sha256,
  transaction,
  UserError,
  type ProjectRow,
} from '@mypi/shared';
import { newBatch, type Db, type Row } from './db.js';

export interface ProjectIdentity {
  id: string;
  name: string;
  root: string | null;
  remote: string | null;
}
const gitEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_CONFIG_NOSYSTEM: '1',
};
function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
  } catch {
    return null;
  }
}
/** `git@host:a/b.git`, `https://user:x@host/a/b` and `ssh://git@host/a/b` all map to `host/a/b`. */
export function normalizeRemote(url: string): string {
  let value = url
    .trim()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(value);
  if (scp && !/^[a-z]+:\/\//i.test(value)) value = `${scp[1]}/${scp[2]}`;
  else value = value.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
  return value.toLowerCase();
}
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};
/** Stable project identity: git remote, else the repo's common git dir, else the directory. */
export function projectIdentity(cwd: string): ProjectIdentity {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top) {
    // Relative to cwd on older git; absolute from linked worktrees.
    const commonRaw = git(cwd, ['rev-parse', '--git-common-dir']);
    const common = commonRaw ? resolve(cwd, commonRaw) : null;
    const remote = git(cwd, ['config', '--get', 'remote.origin.url']);
    const mainRoot = common && basename(common) === '.git' ? resolve(common, '..') : top;
    if (remote) {
      const normalized = normalizeRemote(remote);
      return {
        id: localProjectId(normalized),
        name: basename(normalized),
        root: real(mainRoot),
        remote: normalized,
      };
    }
    const gitDir = real(resolve(cwd, common ?? `${top}/.git`));
    return {
      id: `gitdir:${sha256(gitDir).slice(0, 16)}`,
      name: basename(real(mainRoot)),
      root: real(mainRoot),
      remote: null,
    };
  }
  const dir = real(cwd);
  return {
    id: `path:${sha256(dir).slice(0, 16)}`,
    name: basename(dir) || dir,
    root: dir,
    remote: null,
  };
}
const cache = new Map<string, { at: number; value: ProjectIdentity }>();
export function cachedProjectIdentity(cwd: string): ProjectIdentity {
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = projectIdentity(cwd);
  cache.set(cwd, { at: Date.now(), value });
  return value;
}
const MOVES = [
  ['items', 'project'],
  ['episodes', 'project'],
  ['sessions', 'project'],
  ['tasks', 'project'],
  ['topics', 'scope'],
] as const;
const SEPARATE = 'projects-separate';
/** Follow merges: an old project id leads to the project its notes moved into. */
export function resolveProject(db: Db, id: string): string {
  let current = id;
  for (let hop = 0; hop < 5; hop++) {
    const row = db.prepare('SELECT merged_into FROM projects WHERE id = ?').get(current) as
      | Row
      | undefined;
    if (!row?.merged_into) break;
    current = String(row.merged_into);
  }
  return current;
}
const isTeam = (db: Db, id: string) =>
  !!db.prepare('SELECT 1 FROM team_projects WHERE project = ?').get(id);
export const separatedPairs = (db: Db) => new Set(getMeta<string[]>(db, SEPARATE) ?? []);
export function keepSeparate(db: Db, a: string, b: string) {
  setMeta(db, SEPARATE, [...separatedPairs(db).add(pairKey(a, b))]);
}
/**
 * Insert or refresh the project row and return the id notes should use. One folder, one project:
 * when a folder gets a more specific identity (git init, a remote), its older project merges in.
 */
export function upsertProject(db: Db, identity: ProjectIdentity, now = Date.now()): string {
  const known = db.prepare('SELECT 1 FROM projects WHERE id = ?').get(identity.id);
  db.prepare(
    `INSERT INTO projects(id, name, root, remote, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, root = coalesce(excluded.root, root)`,
  ).run(identity.id, identity.name, identity.root, identity.remote, now, now);
  if (!known && identity.root) {
    const separate = separatedPairs(db);
    const older = db
      .prepare('SELECT id FROM projects WHERE root = ? AND id != ? AND merged_into IS NULL')
      .all(identity.root, identity.id) as Row[];
    for (const id of older.map((r) => String(r.id)))
      if (
        projectRank(id) < projectRank(identity.id) &&
        !separate.has(pairKey(id, identity.id)) &&
        !isTeam(db, id)
      )
        mergeProjects(db, id, identity.id, 'same folder');
  }
  return resolveProject(db, identity.id);
}
const logChange = (db: Db, batch: string, op: string, before: object, cause: string) =>
  db
    .prepare(
      'INSERT INTO journal(batch, at, op, item, before, after, cause) VALUES (?, ?, ?, 0, ?, NULL, ?)',
    )
    .run(batch, Date.now(), op, JSON.stringify(before), cause);
const live = (db: Db, id: string) => {
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ? AND merged_into IS NULL').get(id))
    throw new UserError(`No project ${id}.`, undefined, 'NOT_FOUND');
};
/**
 * Move everything of one project into another; journaled, so `undo` splits them again. A team project
 * can take in a personal one (its notes stay unshared until `mypi team share`), never the other way.
 */
export function mergeProjects(
  db: Db,
  from: string,
  into: string,
  cause: string,
  batch = newBatch('merge'),
) {
  return transaction(db, () => {
    if (from === into) throw new UserError('Pick two different projects.');
    const labels = projectLabelMap(db);
    live(db, from);
    live(db, into);
    if (isTeam(db, from))
      throw new UserError(
        `${labels.get(from)} syncs with a server, so it can't be merged away.`,
        `Merge the other project into it instead, or move single notes.`,
      );
    const notes = (
      db
        .prepare(
          "SELECT count(*) AS n FROM items WHERE project = ? AND status IN ('active','pinned')",
        )
        .get(from) as Row
    ).n;
    const moved: Record<string, unknown[]> = {};
    for (const [table, column] of MOVES) {
      moved[table] = (
        db.prepare(`SELECT id FROM ${table} WHERE ${column} = ?`).all(from) as Row[]
      ).map((r) => r.id);
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(into, from);
    }
    db.prepare('UPDATE curation SET curated_at = NULL, full_at = NULL WHERE scope = ?').run(into);
    db.prepare('UPDATE projects SET merged_into = ? WHERE id = ?').run(into, from);
    db.prepare(
      'UPDATE projects SET last_seen = max(last_seen, (SELECT last_seen FROM projects WHERE id = ?)) WHERE id = ?',
    ).run(from, into);
    const n = Number(notes);
    const count = `${n} ${n === 1 ? 'note' : 'notes'}`;
    const [a, b] = [from, into].map(
      (id) =>
        db
          .prepare('SELECT root, coalesce(label, name) AS name FROM projects WHERE id = ?')
          .get(id) as Row,
    );
    const before = projectRank(from) === 1 ? 'git init' : 'the remote was added';
    const text =
      a!.root && a!.root === b!.root
        ? `${String(b!.name)}: merged its project from before ${before} (${count}).`
        : `Merged ${labels.get(from)} into ${labels.get(into)} (${count}).`;
    logChange(db, batch, 'merge', { text, from, into, moved }, cause);
    return { batch, text, moved: n };
  });
}
/** A display name chosen by the owner (null: back to the folder name). */
export function renameProject(
  db: Db,
  scope: string,
  name: string | null,
  cause = 'user',
  batch = newBatch('rename'),
) {
  return transaction(db, () => {
    live(db, scope);
    const old = projectLabelMap(db).get(scope);
    const before = db.prepare('SELECT label FROM projects WHERE id = ?').get(scope) as Row;
    const label = name?.replace(/\s+/g, ' ').trim().slice(0, 60) || null;
    db.prepare('UPDATE projects SET label = ? WHERE id = ?').run(label, scope);
    const text = label ? `Renamed ${old} to ${label}.` : `${old} uses its folder name again.`;
    logChange(db, batch, 'rename', { text, scope, label: before.label ?? null }, cause);
    return { batch, text };
  });
}
/** Undo a merge (and keep the pair apart from then on) or a rename. */
export function undoProjectChange(db: Db, op: string, before: Record<string, unknown>) {
  if (op === 'rename')
    return void db
      .prepare('UPDATE projects SET label = ? WHERE id = ?')
      .run((before.label as string | null) ?? null, String(before.scope));
  const { from, into, moved } = before as {
    from: string;
    into: string;
    moved: Record<string, unknown[]>;
  };
  // Notes shared with a team since the merge stay where the team can see them.
  for (const [table, column] of MOVES)
    db.prepare(
      `UPDATE ${table} SET ${column} = ? WHERE ${column} = ? AND id IN (SELECT value FROM json_each(?))${table === 'items' ? " AND share NOT IN ('shared','pending')" : ''}`,
    ).run(from, into, JSON.stringify(moved[table] ?? []));
  db.prepare('UPDATE projects SET merged_into = NULL WHERE id = ?').run(from);
  db.prepare('UPDATE curation SET curated_at = NULL, full_at = NULL WHERE scope IN (?, ?)').run(
    from,
    into,
  );
  keepSeparate(db, from, into);
}
/** The one route for project changes: merge, rename, or keep two apart. */
export function changeProject(
  db: Db,
  body: Record<string, unknown>,
): { batch?: string; text: string } {
  const arg = (key: string) =>
    typeof body[key] === 'string' ? (body[key] as string).slice(0, 200) : '';
  if (body.action === 'merge') return mergeProjects(db, arg('from'), arg('into'), 'user');
  if (body.action === 'rename') return renameProject(db, arg('scope'), arg('name') || null);
  if (body.action === 'separate') {
    keepSeparate(db, arg('from'), arg('into'));
    return { text: 'Kept apart.' };
  }
  throw new UserError('Say merge, rename or separate.', undefined, 'BAD_REQUEST');
}
export const toProjectRow = (r: Row): ProjectRow => ({
  id: String(r.id),
  name: String(r.name),
  root: (r.root as string | null) ?? null,
  remote: (r.remote as string | null) ?? null,
  label: (r.label as string | null) ?? null,
});
/** Display names for every project that has not been merged away. */
export function projectLabelMap(db: Db): Map<string, string> {
  const rows = db
    .prepare('SELECT id, name, root, remote, label FROM projects WHERE merged_into IS NULL')
    .all() as Row[];
  return projectLabels(rows.map(toProjectRow), homedir());
}
export function projectName(db: Db, id: string | null): string | null {
  return id ? (projectLabelMap(db).get(resolveProject(db, id)) ?? null) : null;
}
/** Notes show their project's display name. */
export function labelItems<T extends { project: string | null; projectName?: string | null }>(
  db: Db,
  items: T[],
): T[] {
  if (!items.some((i) => i.project)) return items;
  const labels = projectLabelMap(db);
  for (const item of items) {
    const label = item.project && labels.get(item.project);
    if (label) item.projectName = label;
  }
  return items;
}
