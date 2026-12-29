import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, resolve, sep } from 'node:path';
import {
  getMeta,
  keyKind,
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
  /** The git remote (normalized), or null. */
  remote: string | null;
  /**
   * How the project is known on a server, the same on every computer: the remote, the first
   * commit (`gitroot:`), `home:`, or for a plain folder null until it first syncs (`folder:`).
   */
  key?: string | null;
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
/**
 * The repository's remote: `origin`, or the only one, as `normalizeRemote` writes it. A remote
 * on this disk (a path or file://) says nothing on another computer, so it counts as none.
 * Exported (0.33): evidence names the repository of a change by this same key.
 */
export function remoteOf(cwd: string): string | null {
  let url = git(cwd, ['config', '--get', 'remote.origin.url']);
  if (!url) {
    const names = (git(cwd, ['remote']) ?? '').split('\n').filter(Boolean);
    if (names.length === 1) url = git(cwd, ['config', '--get', `remote.${names[0]}.url`]);
  }
  if (!url || /^(file:|\/|\.|~|[a-z]:\\)/i.test(url.trim())) return null;
  const normalized = normalizeRemote(url);
  return keyKind(normalized) === 'address' ? normalized : null;
}
/** First commits never change, so each repository that has one is asked once per process. */
const roots = new Map<string, string>();
/**
 * The first commit on the main line of history, the same in every full clone. A shallow clone
 * cuts history off at a different place, so it has none; neither has a repository with no commits.
 */
function firstCommit(cwd: string, common: string): string | null {
  const known = roots.get(common);
  if (known) return known;
  let sha: string | null = null;
  if (git(cwd, ['rev-parse', '--is-shallow-repository']) !== 'true') {
    const lines = (git(cwd, ['rev-list', '--first-parent', '--max-parents=0', 'HEAD']) ?? '')
      .split('\n')
      .filter((line) => /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(line));
    sha = lines.at(-1) ?? null;
  }
  // A repository without commits has one soon: it is asked again.
  if (sha) roots.set(common, sha);
  return sha;
}
/** How the repository of a folder is known while it has no remote: by its first commit. Null outside git. */
export function firstKey(cwd: string): string | null {
  const common = git(cwd, ['rev-parse', '--git-common-dir']);
  const first = common && firstCommit(cwd, real(resolve(cwd, common)));
  return first ? `gitroot:${first}` : null;
}
/**
 * Temporary folders without a git remote are scratch work, never worth syncing on their own
 * (`MYPI_SYNC_TEMP=1` lets tests and trials sync them).
 */
export function isTemporary(path: string | null): boolean {
  if (!path || process.env.MYPI_SYNC_TEMP === '1') return false;
  const temp = [real(tmpdir()), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
  return temp.some((t) => path === t || path.startsWith(`${t}/`));
}
/**
 * Stable project identity: the git remote, else the first commit, else the repo's common git dir;
 * outside git, the home folder, else the directory.
 */
export function projectIdentity(cwd: string): ProjectIdentity {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top) {
    // Relative to cwd on older git; absolute from linked worktrees.
    const commonRaw = git(cwd, ['rev-parse', '--git-common-dir']);
    const common = commonRaw ? resolve(cwd, commonRaw) : null;
    const remote = remoteOf(cwd);
    const mainRoot = common && basename(common) === '.git' ? resolve(common, '..') : top;
    if (remote)
      return {
        id: localProjectId(remote),
        name: basename(remote),
        root: real(mainRoot),
        remote,
        key: remote,
      };
    const gitDir = real(resolve(cwd, common ?? `${top}/.git`));
    const first = firstCommit(cwd, gitDir);
    if (first) {
      const key = `gitroot:${first}`;
      return {
        id: localProjectId(key),
        name: basename(real(mainRoot)),
        root: real(mainRoot),
        remote: null,
        key,
      };
    }
    return {
      id: `gitdir:${sha256(gitDir).slice(0, 16)}`,
      name: basename(real(mainRoot)),
      root: real(mainRoot),
      remote: null,
      key: null,
    };
  }
  const dir = real(cwd);
  if (dir === real(homedir()))
    return { id: 'home:', name: basename(dir) || dir, root: dir, remote: null, key: 'home:' };
  return {
    id: `path:${sha256(dir).slice(0, 16)}`,
    name: basename(dir) || dir,
    root: dir,
    remote: null,
    key: null,
  };
}
const cache = new Map<string, { at: number; value: ProjectIdentity }>();
/** Look at every folder afresh (tests; a folder's remote changed). */
export function forgetIdentities() {
  cache.clear();
  roots.clear();
  tops.clear();
}
export function cachedProjectIdentity(cwd: string): ProjectIdentity {
  const hit = cache.get(cwd);
  // A plain folder may become a repository any moment, so it is looked at more often.
  if (hit && Date.now() - hit.at < (hit.value.key ? 60_000 : 5_000)) return hit.value;
  const value = projectIdentity(cwd);
  cache.set(cwd, { at: Date.now(), value });
  return value;
}
const tops = new Map<string, { at: number; value: string | null }>();
/**
 * The top folder of the git work tree a folder is in (a linked worktree's own, not the main one),
 * or null outside git. Asked again after a minute, like a folder's identity.
 */
export function cachedRepoTop(cwd: string): string | null {
  const hit = tops.get(cwd);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  const value = top ? real(top) : null;
  tops.set(cwd, { at: Date.now(), value });
  if (tops.size > 200) tops.delete(tops.keys().next().value!);
  return value;
}
/** A path with its links resolved, as far up as it exists (a file about to be made does not). */
function realAbove(path: string): string {
  let rest = '';
  let here = path;
  while (!existsSync(here)) {
    const up = resolve(here, '..');
    if (up === here) return path;
    rest = rest ? `${basename(here)}${sep}${rest}` : basename(here);
    here = up;
  }
  const found = real(here);
  return rest ? `${found}${sep}${rest}` : found;
}
/**
 * Where a file is inside its repository (0.34): `tests/db.test.ts` for a path given as the agent
 * wrote it (absolute, or relative to the folder the agent works in). Null when the file is not
 * inside the work tree that folder belongs to, or is its top folder itself.
 */
export function pathInRepo(cwd: string, path: string, top = cachedRepoTop(cwd)): string | null {
  if (!top) return null;
  const absolute = resolve(cwd, path);
  for (const candidate of [absolute, realAbove(absolute)])
    if (candidate.startsWith(`${top}${sep}`))
      return candidate
        .slice(top.length + 1)
        .split(sep)
        .filter((part) => part && part !== '.')
        .join('/');
  return null;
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
/**
 * Merges that a person asked for on this computer alone. All others follow a folder that got another identity, or a merge
 * on the server, which all of their computers follow.
 */
const BY_HAND = ['user', 'assistant'];
/** The projects here that their person merged into another one (0.35.8), by the id that each had. */
export const mergedByHand = (db: Db): ReadonlySet<string> =>
  new Set(
    (
      db
        .prepare(
          `SELECT json_extract(before, '$.from') AS id FROM journal
           WHERE op = 'merge' AND undone = 0 AND cause IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(BY_HAND)) as Row[]
    ).map((row) => String(row.id)),
  );
/**
 * The project that this one is by now, under another name: a folder that became a repository, one that got its address.
 * Not one that its person merged into another: for a server, and for their other computers, those are two still.
 */
export function sameProject(db: Db, id: string): string {
  let current = id;
  let byHand: ReadonlySet<string> | undefined;
  for (let hop = 0; hop < 5; hop++) {
    const row = db.prepare('SELECT merged_into FROM projects WHERE id = ?').get(current) as
      | Row
      | undefined;
    if (!row?.merged_into) break;
    byHand ??= mergedByHand(db);
    if (byHand.has(current)) break;
    current = String(row.merged_into);
  }
  return current;
}
const isTeam = (db: Db, id: string) =>
  !!db.prepare('SELECT 1 FROM team_projects WHERE project = ?').get(id);
const TEAM_SINCE = 'team.since';
/** A moment: when it was, and the last entry that the journal had. What came first is for the journal to say. */
export interface Since {
  at: number;
  entry: number;
  /** Which team it was: the server, your account there and the workspace (`teamName`). */
  team: string;
}
export const rightNow = (db: Db, team: string): Since => ({
  at: Date.now(),
  entry: Number((db.prepare('SELECT max(id) AS id FROM journal').get() as Row).id ?? 0),
  team,
});
/**
 * A team as this computer knows it, by the server that it asked last: what you said about one team is no word for another,
 * nor for one of the same name on another server, or of your other account.
 */
export const teamName = (db: Db, workspace: unknown): string =>
  [getMeta<string>(db, 'team.featuresOf'), getMeta<string>(db, 'team.me'), workspace]
    .map((part) => String(part ?? ''))
    .join(' ');
/** Since when this computer knows that a team has a project, by its id here (0.35.7). */
export const teamSince = (db: Db, project: string): Since | null =>
  getMeta<Record<string, Since>>(db, TEAM_SINCE)?.[project] ?? null;
export function setTeamSince(db: Db, project: string, since: Since | null) {
  const { [project]: _, ...rest } = getMeta<Record<string, Since>>(db, TEAM_SINCE) ?? {};
  setMeta(db, TEAM_SINCE, since === null ? rest : { ...rest, [project]: since });
}
/** What a person said on this computer of a project: `mypi cloud off`, or `on` again (0.35.8). */
export interface CloudWord {
  /** The project, by its id here as it was said. */
  id: string;
  off: boolean;
  /** When, by this computer's clock. 0: nobody knows, since MyPi before 0.35.8 did not write it down. */
  at: number;
  /** The account it was said for. Null: nobody had ever signed in here. */
  by: string | null;
  /** The key of its first commit, as git said it then: another clone of it is held back by that (0.35.8). */
  first?: string;
  /** Its id on the server, where it synced here until then. */
  project?: string;
  /** The server has it. */
  told?: boolean;
  /** When, by the server's clock, once it has the word or brought it: this computer's own may be set right later. */
  there?: number;
  /**
   * Nobody said it: the project syncs under its own name, though what it was before is off. It holds against words about
   * that, up to this moment. It is no word of its person: the server never hears it, and any word of theirs counts more.
   */
  only?: boolean;
  /** A team or another computer brought the project since: what was here by then stays on this computer. Once. */
  stayed?: boolean;
}
const WORDS = 'cloud.words';
/** Those that are off, by their id: all that MyPi before 0.35.8 writes, and reads after a step back. */
const OFF = 'cloud.off';
const newest = (words: readonly CloudWord[]) => {
  const last = new Map<string, CloudWord>();
  for (const word of words) {
    const had = last.get(word.id);
    if (!had || word.at > had.at || (word.at === had.at && word.off)) last.set(word.id, word);
  }
  return [...last.values()];
};
const offIn = (words: readonly CloudWord[]) =>
  newest(words)
    .filter((word) => word.off)
    .map((word) => word.id);
const store = (db: Db, words: readonly CloudWord[]) => {
  setMeta(db, WORDS, words);
  setMeta(db, OFF, offIn(words));
};
export function cloudWords(db: Db): CloudWord[] {
  const words = getMeta<CloudWord[]>(db, WORDS);
  const off = getMeta<string[]>(db, OFF) ?? [];
  const by = getMeta<string>(db, 'team.me') ?? null;
  // The first time: older than any word that has a time.
  if (!words) return off.map((id) => ({ id, off: true, at: 0, by }));
  const known = new Set(offIn(words));
  // An older MyPi ran here in between, and somebody switched a project with it. That is the last word.
  const changed = [
    ...off.filter((id) => !known.has(id)).map((id) => ({ id, off: true })),
    ...[...known].filter((id) => !off.includes(id)).map((id) => ({ id, off: false })),
  ].map((word) => ({ ...word, at: Date.now(), by }));
  if (changed.length) store(db, [...words, ...changed]);
  return changed.length ? [...words, ...changed] : words;
}
/** The last word of this account about a project takes the place of the one before. */
export function sayWord(db: Db, word: CloudWord) {
  store(db, [...cloudWords(db).filter((one) => one.id !== word.id || one.by !== word.by), word]);
}
/** The server has heard these words of an account, and says when that was, by its clock. */
export function wordsTold(
  db: Db,
  ids: readonly string[],
  by: string,
  there: (word: CloudWord) => number,
) {
  store(
    db,
    cloudWords(db).map((word) =>
      word.by === by && ids.includes(word.id) ? { ...word, told: true, there: there(word) } : word,
    ),
  );
}
/** Somebody signs in on a computer where nobody ever had: what was said there before is theirs. */
export function wordsOf(db: Db, by: string) {
  const words = cloudWords(db);
  if (!words.some((word) => word.by === null)) return;
  const own = new Set(words.filter((word) => word.by === by).map((word) => word.id));
  store(
    db,
    words
      .filter((word) => word.by !== null || !own.has(word.id))
      .map((word) => ({ ...word, by: word.by ?? by })),
  );
}
/** The projects that were switched off on this computer, by whichever account, by their id here. */
export const switchedOff = (db: Db) => offIn(cloudWords(db));
export const separatedPairs = (db: Db) => new Set(getMeta<string[]>(db, SEPARATE) ?? []);
export function keepSeparate(db: Db, a: string, b: string) {
  setMeta(db, SEPARATE, [...separatedPairs(db).add(pairKey(a, b))]);
}
/** A synced project that already stands for this folder: a linked folder, or a team's project. */
function linkedTo(db: Db, identity: ProjectIdentity): string | null {
  if (!identity.root) return null;
  const rows = db
    .prepare(
      `SELECT p.id, t.personal FROM projects p JOIN team_projects t ON t.project = p.id
       WHERE p.root = ? AND p.id != ? AND p.merged_into IS NULL`,
    )
    .all(identity.root, identity.id) as Row[];
  for (const row of rows) {
    const id = String(row.id);
    // A plain folder you linked to a synced one; a team's project keeps its folder even when the
    // folder later gets a git remote (the team shares one project).
    if (identity.id.startsWith('path:') && id.startsWith('folder:')) return id;
    if (!row.personal && projectRank(id) < projectRank(identity.id)) return id;
  }
  // A linked folder that no longer syncs still keeps its notes together.
  if (identity.id.startsWith('path:')) {
    const folder = db
      .prepare(
        "SELECT id FROM projects WHERE root = ? AND id LIKE 'folder:%' AND merged_into IS NULL",
      )
      .get(identity.root) as Row | undefined;
    if (folder) return String(folder.id);
  }
  return null;
}
/**
 * Insert or refresh the project row and return the id notes should use. One folder, one project:
 * when a folder gets a more specific identity (git init, a remote), its older project merges in.
 * A project that syncs to your private workspace is handed to `synced` instead (its key on the
 * server changes first, then it merges). So is one that is switched off, when the new one syncs.
 */
export function upsertProject(
  db: Db,
  identity: ProjectIdentity,
  now = Date.now(),
  synced?: (from: string, identity: ProjectIdentity) => void,
): string {
  const linked = linkedTo(db, identity);
  if (linked) {
    db.prepare('UPDATE projects SET last_seen = ? WHERE id = ?').run(now, linked);
    return resolveProject(db, linked);
  }
  const fresh = !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(identity.id);
  db.prepare(
    `INSERT INTO projects(id, name, root, remote, key, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, root = coalesce(excluded.root, root),
       key = coalesce(excluded.key, key)`,
  ).run(identity.id, identity.name, identity.root, identity.remote, identity.key ?? null, now, now);
  // Every time, not only when the project is new: a second copy of a repository (the same remote,
  // or since 0.20 the same first commit) brings its own older project along too.
  if (identity.root) {
    const separate = separatedPairs(db);
    const older = db
      .prepare('SELECT id FROM projects WHERE root = ? AND id != ? AND merged_into IS NULL')
      .all(identity.root, identity.id) as Row[];
    for (const id of older.map((r) => String(r.id)))
      if (projectRank(id) < projectRank(identity.id) && !separate.has(pairKey(id, identity.id))) {
        const stays = isTeam(db, identity.id) && switchedOff(db).includes(id);
        if (!isTeam(db, id) && !stays) mergeProjects(db, id, identity.id, 'same folder');
        else synced?.(id, identity);
      }
  }
  // A folder known by its path that moved (a disk mounted elsewhere, a renamed parent folder):
  // its earlier project comes along (0.24), so its notes are recalled in the new place.
  if (fresh && identity.root && /^(path|gitdir):/.test(identity.id)) {
    const from = movedFrom(db, identity);
    if (from) {
      // A project that syncs, or knows the folder better, keeps its id and gets the new folder.
      if (isTeam(db, from) || projectRank(from) > projectRank(identity.id)) {
        db.prepare('UPDATE projects SET root = ?, last_seen = ? WHERE id = ?').run(
          identity.root,
          now,
          from,
        );
        mergeProjects(db, identity.id, from, 'folder moved');
      } else mergeProjects(db, from, identity.id, 'folder moved');
    }
  }
  const project = resolveProject(db, identity.id);
  if (project !== identity.id && identity.root) movedBack(db, project, identity.root);
  return project;
}
const tail = (root: string) => root.split(sep).filter(Boolean).slice(-3);
/** A folder that moved away and back: its project still names the place in between, which is gone. */
function movedBack(db: Db, project: string, root: string) {
  const row = db.prepare('SELECT root FROM projects WHERE id = ?').get(project) as Row | undefined;
  const between = row?.root ? String(row.root) : root;
  if (between === root || tail(between).join('/') !== tail(root).join('/') || existsSync(between))
    return;
  db.prepare('UPDATE projects SET root = ? WHERE id = ?').run(root, project);
}
/** The one project whose folder is gone and had this folder's name and two parent folder names. */
function movedFrom(db: Db, identity: ProjectIdentity): string | null {
  const want = tail(identity.root!);
  if (want.length < 3) return null;
  const separate = separatedPairs(db);
  const rows = db
    .prepare(
      'SELECT id, root FROM projects WHERE root IS NOT NULL AND merged_into IS NULL AND id != ?',
    )
    .all(identity.id) as Row[];
  const matches = rows.filter((row) => {
    const root = String(row.root);
    return (
      root !== identity.root &&
      tail(root).join('/') === want.join('/') &&
      !separate.has(pairKey(String(row.id), identity.id)) &&
      !existsSync(root)
    );
  });
  return matches.length === 1 ? String(matches[0]!.id) : null;
}
/**
 * Give every known folder its identity again (0.20: first commits, home), so projects get the
 * ids that match on your other computers without anyone opening each folder. Gone folders and
 * temporary ones are left alone.
 */
export function reidentify(
  db: Db,
  identify: (cwd: string) => ProjectIdentity = projectIdentity,
  synced?: (from: string, identity: ProjectIdentity) => void,
) {
  const rows = db
    .prepare(
      "SELECT DISTINCT root FROM projects WHERE root IS NOT NULL AND merged_into IS NULL AND (id LIKE 'gitdir:%' OR id LIKE 'path:%')",
    )
    .all() as Row[];
  let changed = 0;
  for (const row of rows) {
    const root = String(row.root);
    if (isTemporary(root)) continue;
    try {
      if (!realpathSync(root)) continue;
    } catch {
      continue;
    }
    const identity = identify(root);
    if (identity.root !== root) continue;
    const before = resolveProject(
      db,
      String(
        (
          db
            .prepare('SELECT id FROM projects WHERE root = ? AND merged_into IS NULL')
            .get(root) as Row
        ).id,
      ),
    );
    if (upsertProject(db, identity, Date.now(), synced) !== before) changed++;
  }
  return changed;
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
    const before = projectRank(from) <= 2 ? 'git init' : 'the remote was added';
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
