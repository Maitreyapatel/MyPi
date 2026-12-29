// Sign in once, and everything you work on reaches your other computers (0.20): projects join
// your private workspace on their own, whichever agent works in them; a plain folder asks once
// before it links to one from your other computer; a folder that gets a git remote keeps its notes.
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import {
  consolidateDeterministic,
  getMeta,
  isTemporary,
  mergeProjects,
  setMeta,
  switchedOff,
  today,
  type Memory,
  type ProjectIdentity,
  type Row,
} from '@mypi/memory';
import {
  errorMessage,
  keyKind,
  localProjectId,
  SWITCHED_OFF,
  UserError,
  type TeamProjectInfo,
} from '@mypi/shared';
import { TeamError } from './api.js';
import { meOn } from './me.js';
import type { TeamHost } from './routes.js';
import { isOff, syncsAnyway, takesWord } from './switched-off.js';
import type { TeamSync } from './sync.js';
import { adopt, cantJoin, hasPrivate, type Joinable } from './workspaces.js';

/** A folder here that may be a project from your other computer, waiting for your answer. */
export interface LinkQuestion {
  folder: string;
  project: string;
  name: string;
}
const PENDING = 'cloud.link.pending';
const DECLINED = 'cloud.link.no';
/** The day of the last tidy-up of the notes that sync. */
const TIDIED = 'cloud.tidied';
/** The version whose "what now syncs" notice was shown (once, after the upgrade). */
const TOLD = 'cloud.told';
/** Projects of which somebody has read that they do not sync, since what they were before is off (0.35.8). */
const HELD = 'cloud.held';
export const pendingLinks = (memory: Memory) => getMeta<LinkQuestion[]>(memory.db, PENDING) ?? [];
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const syncAll = (memory: Memory) =>
  (memory.settings() as { cloudSyncAll?: boolean }).cloudSyncAll !== false;

export interface Everywhere {
  join: (project: Joinable) => void;
  /** Answer the question for a folder (or link it by hand to the project named). */
  link: (folder: string, yes: boolean, name?: string) => { name: string; linked: boolean };
  /** Projects with notes that do not sync, and why. */
  cantSync: () => { id: string; name: string; why: string }[];
  /** What the sign-in screen counts. */
  screen: () => SyncScreen;
  /** The one-time notice after the upgrade to 0.20 (null: shown already, or nothing to say). */
  notice: (mark?: boolean) => string | null;
}
export interface SyncScreen {
  server: string | null;
  name: string | null;
  private: boolean;
  me: boolean;
  projects: number;
  notes: number;
  aboutYou: number;
  summaries: number;
  runs: number;
}

/** Hook joining, linking and key changes into the memory and the sync loop. */
export function everywhere(
  host: TeamHost,
  sync: TeamSync,
  backfill: (project?: string) => Promise<number>,
): Everywhere {
  const { memory } = host;
  const db = memory.db;
  const adopting = new Set<string>();
  const row = (id: string) =>
    db
      .prepare(
        'SELECT id, name, root, remote, key FROM projects WHERE id = ? AND merged_into IS NULL',
      )
      .get(id) as Row | undefined;
  const asJoinable = (r: Row): Joinable => ({
    id: String(r.id),
    name: String(r.name),
    root: (r.root as string | null) ?? null,
    remote: (r.remote as string | null) ?? null,
    key: (r.key as string | null) ?? null,
  });

  /** A plain folder with the name of a folder from your other computer: ask before linking. */
  const ask = (identity: Joinable): boolean => {
    if (!identity.id.startsWith('path:') || !identity.root || !sync.features.has('keys'))
      return false;
    const pending = pendingLinks(memory);
    if (pending.some((q) => q.folder === identity.root)) return true;
    const declined = getMeta<string[]>(db, DECLINED) ?? [];
    const candidates = db
      .prepare(
        `SELECT p.id, p.name FROM projects p JOIN team_projects t ON t.project = p.id
         WHERE t.personal = 1 AND p.root IS NULL AND p.id LIKE 'folder:%' AND p.merged_into IS NULL
           AND lower(p.name) = lower(?)`,
      )
      .all(basename(identity.root)) as Row[];
    const match = candidates.find((c) => !declined.includes(`${identity.root}|${String(c.id)}`));
    if (!match) return false;
    const question = { folder: identity.root, project: String(match.id), name: String(match.name) };
    setMeta(db, PENDING, [...pending, question]);
    host.emit('notify', {
      message: `Is ${identity.root} the same as ${question.name} from your other computer? In that folder: mypi cloud link (yes) or mypi cloud link --not.`,
    });
    host.emit('team.changed', {});
    return true;
  };

  /**
   * It is switched off, and somebody works in it on this computer for the first time since: a clone, or a folder that is
   * another project by now (`isOff`). Its person hears once why it does not sync.
   */
  const hold = (project: Joinable) => {
    const held = getMeta<string[]>(db, HELD) ?? [];
    if (held.includes(project.id) || switchedOff(db).includes(project.id)) return;
    setMeta(db, HELD, [...held, project.id].slice(-500));
    host.emit('notify', {
      message: `${project.name} does not sync: you switched it off. To sync it, run mypi cloud on in its folder.`,
    });
    host.emit('team.changed', {});
    void takesWord(sync, project).catch((error: unknown) =>
      host.log(`cloud: the server hears later that ${project.name} is off: ${errorMessage(error)}`),
    );
  };
  const join = (project: Joinable) => {
    if (sync.state !== 'ok' || !syncAll(memory) || sync.teamOf(project.id)) return;
    if (adopting.has(project.id)) return;
    if (isOff(sync, project, true)) return hold(project);
    if (ask(project) || cantJoin(sync, project)) return;
    adopting.add(project.id);
    void adopt(sync, project)
      .then(async (info: TeamProjectInfo) => {
        host.emit('notify', {
          message: info.personal
            ? `${info.name} now syncs to your private workspace on ${sync.link?.team ?? 'the server'}. To stop: mypi cloud off`
            : `${info.name} is a project of your team. It gets the notes you write there from now on. Share earlier ones with mypi team share.`,
        });
        host.emit('team.changed', {});
        await backfill(localProjectId(info.remote)).catch(() => 0);
      })
      .catch((error: unknown) => {
        host.log(`cloud: could not add ${project.name}: ${errorMessage(error)}`);
        // Switched off on another computer a moment ago: the next look at the server says so.
        if (error instanceof TeamError && error.code === SWITCHED_OFF)
          void sync.sync().catch(() => {});
      })
      .finally(() => adopting.delete(project.id));
  };

  memory.onWork = (identity: ProjectIdentity) => join(identity as Joinable);
  // Signing in (or upgrading to 0.20 while signed in): every project with notes joins once, so
  // nothing waits for someone to work there again. After that, projects join as you work.
  sync.onSynced = () => {
    void backfill().catch(() => 0);
    if (getMeta<boolean>(db, 'cloud.joinedAll') || !sync.features.has('keys')) return;
    if (!hasPrivate(sync) || !syncAll(memory)) return;
    setMeta(db, 'cloud.joinedAll', true);
    for (const r of withNotes()) join(asJoinable(r));
  };
  sync.onUnjoined = (id: string) => {
    const found = row(id);
    if (found) join(asJoinable(found));
  };
  // The first sync may have finished before this was set up.
  void sync.ready.then(() => {
    sync.joinAgain();
    sync.onSynced?.();
  });
  memory.syncs = () => !sync.signInKnown || sync.state !== 'off';
  // The daily tidy-up of the notes that sync, after the one of the others (and today's copy): this computer
  // has just heard of what your other ones did.
  const tidy = () => {
    if (getMeta(db, 'daily') !== today() || getMeta(db, TIDIED) === today()) return;
    setMeta(db, TIDIED, today());
    const { items, vectors, embedder } = memory;
    const now = Date.now();
    const { merged } = consolidateDeterministic(db, items, vectors, embedder?.key, now, 'synced');
    if (merged) host.log(`daily: merged ${merged} that sync`);
  };
  // Not worth a sync that fails: what goes wrong is only logged.
  sync.synced.push(() => new Promise((done) => done(tidy())));
  // A folder whose project syncs privately got a git remote: its key on the server changes first.
  const rekeying = new Set<string>();
  const rekey = (project: string, name: string, key: string | null) => {
    const team = sync.teamOf(project);
    if (!team?.personal || !sync.api || !sync.features.has('keys')) return;
    if (!key || keyKind(key) !== 'address' || team.remote === key) return;
    if (rekeying.has(project)) return;
    rekeying.add(project);
    void sync.api
      .post<TeamProjectInfo>(`projects/${String(team.id)}/key`, { key })
      .then(async (info) => {
        await sync.join(info);
        host.emit('team.changed', {});
      })
      .catch((error: unknown) =>
        host.log(`cloud: ${name} keeps its earlier key: ${errorMessage(error)}`),
      )
      .finally(() => rekeying.delete(project));
  };
  memory.onIdentityChange = (from: string, identity: ProjectIdentity) => {
    // A folder that is off became a repository that syncs. Its notes are at home there, and what is of the time when it
    // was off stays on this computer.
    const into = sync.teamOf(identity.id);
    if (switchedOff(db).includes(from) && into) {
      syncsAnyway(sync, identity.id, { name: identity.name, personal: into.personal }, from);
      mergeProjects(db, from, identity.id, 'same folder');
      return;
    }
    rekey(from, identity.name, identity.key ?? null);
  };
  // It came back under the name that another computer of yours knows. This one knows a better one.
  sync.onRenamed = (project: string) => {
    const found = row(project);
    if (found) rekey(project, String(found.name), (found.key as string | null) ?? null);
  };

  const link = (folder: string, yes: boolean, name?: string) => {
    const root = real(folder);
    const pending = pendingLinks(memory);
    let question = pending.find((q) => q.folder === root);
    if (!question && name) {
      const found = db
        .prepare(
          `SELECT p.id, p.name FROM projects p JOIN team_projects t ON t.project = p.id
           WHERE lower(p.name) = lower(?) AND p.merged_into IS NULL AND (p.id LIKE 'folder:%' OR p.id LIKE 'root:%')`,
        )
        .get(name) as Row | undefined;
      if (found) question = { folder: root, project: String(found.id), name: String(found.name) };
    }
    if (!question)
      throw new UserError(
        name
          ? `No project named ${name} syncs from your other computers.`
          : 'Nothing to link here.',
        'See what syncs with `mypi cloud`.',
      );
    setMeta(
      db,
      PENDING,
      pending.filter((q) => q.folder !== root),
    );
    if (!yes) {
      setMeta(db, DECLINED, [
        ...(getMeta<string[]>(db, DECLINED) ?? []),
        `${root}|${question.project}`,
      ]);
      host.emit('team.changed', {});
      return { name: question.name, linked: false };
    }
    db.prepare('UPDATE projects SET root = ? WHERE id = ?').run(root, question.project);
    const here = db
      .prepare(
        "SELECT id FROM projects WHERE root = ? AND id LIKE 'path:%' AND merged_into IS NULL",
      )
      .get(root) as Row | undefined;
    if (here) mergeProjects(db, String(here.id), question.project, 'linked to your other computer');
    host.emit('memory.changed', { op: 'link' });
    host.emit('team.changed', {});
    return { name: question.name, linked: true };
  };

  const withNotes = () =>
    db
      .prepare(
        `SELECT p.id, p.name, p.root, p.remote, p.key FROM projects p WHERE p.merged_into IS NULL
           AND p.id NOT LIKE 'handbook:%'
           AND EXISTS (SELECT 1 FROM items i WHERE i.project = p.id AND i.kind = 'project'
             AND i.status IN ('active','pinned'))`,
      )
      .all() as Row[];
  const cantSync = () => {
    const links = new Set(pendingLinks(memory).map((q) => q.folder));
    return withNotes()
      .filter((r) => !sync.teamOf(String(r.id)))
      .map((r) => {
        const p = asJoinable(r);
        const why = links.has(p.root ?? '')
          ? 'waiting for your answer (mypi cloud link)'
          : (cantJoin(sync, p) ?? 'joins the next time you work there');
        return { id: p.id, name: p.name, why };
      })
      .filter((p) => p.why !== 'a temporary folder');
  };
  const count = (sql: string) => Number((db.prepare(sql).get() as Row).n);
  const screen = (): SyncScreen => {
    const projects = withNotes().filter(
      (r) => sync.teamOf(String(r.id)) || !cantJoin(sync, asJoinable(r)),
    );
    const ids = JSON.stringify(projects.map((r) => String(r.id)));
    return {
      server: sync.link?.server ?? null,
      name: sync.link?.team ?? null,
      private: hasPrivate(sync),
      me: meOn(sync) || (sync.features.has('me') && hasPrivate(sync)),
      projects: projects.length,
      notes: Number(
        (
          db
            .prepare(
              `SELECT count(*) AS n FROM items WHERE kind = 'project' AND status IN ('active','pinned')
               AND project IN (SELECT value FROM json_each(?))`,
            )
            .get(ids) as Row
        ).n,
      ),
      aboutYou: count(
        "SELECT count(*) AS n FROM items WHERE kind = 'profile' AND status IN ('active','pinned')",
      ),
      summaries: count('SELECT count(*) AS n FROM episodes'),
      runs: count("SELECT count(*) AS n FROM tasks WHERE state IN ('done','stopped','failed')"),
    };
  };
  const notice = (mark = true) => {
    if (sync.state !== 'ok' || !hasPrivate(sync) || !sync.features.has('me')) return null;
    if (getMeta<string>(db, TOLD)) return null;
    if (mark) setMeta(db, TOLD, '0.20');
    return `MyPi now syncs every project with notes, your notes about you and your session summaries to your private workspace on ${sync.link?.team ?? 'the server'}. Only you see them there. To choose: mypi cloud`;
  };
  // One desktop alert says what now syncs (once; the terminal, Pi and the dashboard say it too).
  const alert = setInterval(() => {
    const text = notice(false);
    if (!text || getMeta<boolean>(db, 'cloud.told.alert')) return;
    setMeta(db, 'cloud.told.alert', true);
    host.emit('notify', { message: text });
  }, 30_000);
  alert.unref?.();
  // Folders from before 0.20 get the identities that match on your other computers, once.
  setTimeout(() => {
    try {
      const changed = memory.reidentify();
      if (changed) host.log(`cloud: ${changed} folders got identities that match across computers`);
    } catch (error) {
      host.log(`cloud: could not check folders: ${errorMessage(error)}`);
    }
  }, 1000).unref?.();
  return { join, link, cantSync, screen, notice };
}
/** Temporary folders never sync: re-exported for the status lines. */
export { isTemporary };
