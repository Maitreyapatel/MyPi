import { randomBytes } from 'node:crypto';
import {
  keptOf,
  mergeProjects,
  newBatch,
  transaction,
  type Kept,
  type Memory,
  type OpenState,
  type RemoteNote,
  type Row,
} from '@mypi/memory';
import {
  CLOCK_AHEAD,
  compareVersions,
  type InfoResponse,
  errorMessage,
  forTeam,
  getMeta,
  isAhead,
  keyKind,
  localProjectId,
  serverText,
  setMeta,
  unkeptUid,
  type ItemType,
  type MemoryItem,
  type MeResponse,
  type PushOp,
  type PushResult,
  type TeamProjectInfo,
  type TeamRecord,
  type TeamWorkspace,
  UserError,
} from '@mypi/shared';
import { passesByItself, TeamApi, TeamError } from './api.js';
import { loadToken, readLink, type TeamLink } from './credentials.js';
import { applyRecord, noteIn, takeChange, type Known } from './apply.js';
import { sweep } from './workspaces.js';
import { forgetTopics, sendTopics, topicsFor } from './topics.js';
import { forgetUse, shareUse, useFor } from './note-use.js';
import { liveChannel } from './live.js';
import { applyAgent, buildAgentOp, clockOf, keepTeams, noteRefused, sweepAgent } from './agent.js';
import type { Threads } from './threads.js';
import {
  deletedSince,
  fromFullRun,
  looksPersonal,
  runWords,
  saysKept,
  shareCheck,
  sourceKind,
  suggestionWords,
  typedWords,
  UNREAD,
  voteWords,
  type Passed,
} from './guard.js';

/**
 * Notes of yours that went (0.34.2), in case a record of one comes again: from a project you were not in,
 * or from a server that was restored.
 */
const FORGOTTEN = 'team.forgotten';
/** You forgot it on this computer, while it was `kept` or `open`; or you did on another one (`heard`). */
type Forgotten = 'kept' | 'open' | 'heard';
/** Notes you kept here again, which no record says (0.34.2). */
const UNTOLD = 'team.untold';
/** Notes of yours that went, and the ones that had replaced them: by their ids, without any words. */
const WENT = 'team.went';
/** Records of your notes in a project they are not in any more, to take away there (0.34.2). */
const STRAYS = 'team.strays';
interface Stray {
  uid: string;
  team: string;
  /** Its person keeps it, also when it is not on this computer any more. */
  kept?: boolean;
}
/** Suggestions this computer already left on teammates' notes (0.24), so none repeats. */
const SUGGESTED = 'team.suggested';
import {
  applyMe,
  inMe,
  ME_UNSENT,
  meData,
  meOn,
  meRow,
  meUid,
  projectFor,
  queueMe,
  queueSummaries,
  sameIn,
  summaryPushed,
  sweepMe,
} from './me.js';

export interface SyncOptions {
  memory: Memory;
  /** Context state folder (team.json) and config folder (tokens). */
  state: string;
  config: string;
  /** Minutes a new note waits before it is shared. */
  publishMinutes: () => number;
  /** How long the live channel may stay silent before it counts as stuck (default one minute). */
  quietMs?: number;
  log: (line: string) => void;
  emit: (event: string, data: unknown) => void;
}
export type SyncState = 'off' | 'ok' | 'offline' | 'signed-out' | 'update-required' | 'error';
/** What a person sees when the server turns this MyPi away as too old (HTTP 426). */
export const UPDATE_REQUIRED_TEXT = 'This server needs a newer MyPi: run `mypi upgrade`.';
const opId = () => randomBytes(12).toString('base64url');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Other words that a record of a note has beside its own: two computers changed it at once. */
const wordsBeside = (data: Record<string, unknown>) => {
  const beside = (data.conflict ?? null) as { field?: string; value?: unknown } | null;
  return beside?.field === 'text' ? beside : null;
};
/** A note that teammates may still hold, and that a restored server does not know: no word of it. */
const TAKEN_BACK = {
  text: 'Its author took this note back.',
  type: 'fact',
  status: 'retired',
  source: 'manual',
};
/**
 * What a new note of yours carries. Its `paths` (0.34) go too, but only to a server that offers
 * `note-paths`, and only when it has some.
 */
const NOTE_FIELDS = ['text', 'type', 'status', 'supersededBy', 'source', 'learned'];
/** The most one push sends, in bytes of JSON: servers read at most 1 MiB a call. */
const PUSH_BYTES = 900_000;

/** Keeps a memory's team projects in step with the team server. */
export class TeamSync {
  link: TeamLink | null = null;
  api: TeamApi | null = null;
  state: SyncState = 'off';
  error: string | null = null;
  private timer: NodeJS.Timeout | undefined;
  private abort: AbortController | null = null;
  private lastPull = 0;
  /** When a sync was last tried while the server wanted a newer MyPi (then: once an hour). */
  private turnedAway = 0;
  private pulling: Promise<void> | null = null;
  private pushing: Promise<void> | null = null;
  /** Your workspaces on the server: a private one (servers that have them) and your teams. */
  workspaces: TeamWorkspace[] = [];
  /** What the server offers (InfoResponse.features): `keys`, `me`, `handbook` from 0.20. */
  features = new Set<string>();
  private infoRead = false;
  /** Set by cloud.ts: a note was added in a project that does not sync yet. */
  onUnjoined: ((project: string) => void) | undefined;
  /** Set by cloud.ts: a sync went through (refresh, pull and push). */
  onSynced: (() => void) | undefined;
  /** Set by evidence.ts: the server says a card of this person changed (0.33, live `evidence`). */
  onEvidence: ((data: Record<string, unknown>) => void) | undefined;
  /** Threads with teammates (0.35), once the background service has set them up. */
  threads: Threads | undefined;
  /** Set by threads.ts: a thread with a teammate changed (0.35, live `thread`). */
  onThread: ((data: Record<string, unknown>) => void) | undefined;
  /** Run after each sync that went through, before it ends. One that fails is logged. */
  readonly synced: (() => Promise<void>)[] = [];
  /** Run after each pull that brought records. */
  readonly pulled: (() => void)[] = [];
  /**
   * Notes teammates took back, in the records being applied: their words go from the journal too.
   * @internal
   */
  readonly takenBack = new Set<number>();
  /** Teams whose handbook the server was asked for and answered about (once per start). */
  private handbooks = new Set<string>();
  /** The first sync after start (start itself never waits for the network). */
  ready: Promise<void> = Promise.resolve();
  /** When anything last came through the live channel, also a ping (0: it is not open). */
  heardAt = 0;
  /** Whether the server can tell this computer something at once. */
  get isLive() {
    return !!this.api && Date.now() - this.heardAt < (this.options.quietMs ?? 60_000) + 5000;
  }
  /** Run after the live channel comes back (the server may have restarted and lost what it held). */
  readonly reconnected: (() => void)[] = [];
  constructor(readonly options: SyncOptions) {}
  /** @internal */
  get db() {
    return this.options.memory.db;
  }
  /** @internal */
  get items() {
    return this.options.memory.items;
  }
  get me() {
    return this.link?.user.id ?? '';
  }
  /** Your own names: notes that mention them are about you. */
  names() {
    return (this.link?.user.name ?? '').split(/\s+/).filter((w) => /^[\p{L}'-]+$/u.test(w));
  }

  /** Looks for a token that could not be read at start (a keyring still locked at boot). */
  private lookAgain: ReturnType<typeof setTimeout> | undefined;
  private lookTries = 0;
  /**
   * Whether who is signed in was read (0.35.1). The service answers its first calls a moment before that, and more
   * while somebody signs in or out: then it does not know, which is not the same as nobody.
   */
  signInKnown = false;
  private hasRead = () => {};
  private read: Promise<void> = new Promise((resolve) => (this.hasRead = resolve));
  /** Wait for that. Not for long: a service that takes over from an older one starts when that one is gone. */
  async signInRead(ms = 15_000) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
    await Promise.race([this.read, enough]);
    clearTimeout(timer);
  }
  async start() {
    try {
      await this.begin();
    } finally {
      this.signInKnown = true;
      this.hasRead();
    }
  }
  private async begin() {
    this.link = await readLink(this.options.state);
    const token = this.link && (await loadToken(this.options.config, this.link.server));
    if (!this.link) return void (this.state = 'off');
    if (!token) {
      this.state = 'signed-out';
      // Every minute for ten minutes, then less often, up to once an hour.
      const wait = Math.min(
        3_600_000,
        this.lookTries < 10 ? 60_000 : 600_000 * 2 ** (this.lookTries - 10),
      );
      this.lookTries++;
      this.lookAgain = setTimeout(() => void this.reload(), wait);
      this.lookAgain.unref?.();
      return;
    }
    this.lookTries = 0;
    this.api = new TeamApi(this.link.server, token);
    // What this server could do the last time, until the first sync has asked it again (0.35.1).
    if (getMeta<string>(this.db, 'team.featuresOf') === this.link.server)
      this.features = new Set(getMeta<string[]>(this.db, 'team.features') ?? []);
    topicsFor(this, this.link.server, token);
    useFor(this, this.link.server, token);
    this.items.onChange = (before, after, by) => this.changed(before, after, by === 'sync');
    this.items.onSuggest = (item, patch) => this.suggest(item, patch);
    this.abort = new AbortController();
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref?.();
    this.ready = this.sync().catch(() => {});
    void liveChannel(this, this.abort.signal);
  }
  /** Read what the server offers again on the next sync (it may have been upgraded). */
  forgetInfo() {
    this.infoRead = false;
  }
  stop() {
    this.infoRead = false;
    this.handbooks.clear();
    clearTimeout(this.lookAgain);
    clearInterval(this.timer);
    this.abort?.abort();
    this.items.onChange = undefined;
    this.items.onSuggest = undefined;
    this.api = null;
    this.state = 'off';
  }
  async reload() {
    this.signInKnown = false;
    this.read = new Promise((resolve) => (this.hasRead = resolve));
    this.stop();
    await this.start();
  }
  /** The client releases the server knows of (servers from 0.16 on), read once a day. */
  release: NonNullable<InfoResponse['client']> | null = null;
  private releaseAt = 0;
  /** Ask the server which MyPi is newest. Quietly does nothing when it cannot answer. */
  async checkRelease() {
    if (!this.api || !this.link || Date.now() - this.releaseAt < 86_400_000) return;
    this.releaseAt = Date.now();
    const info = await this.api.get<InfoResponse>('info').catch(() => null);
    this.release = info?.client ?? null;
    setMeta(this.db, `team.client:${this.link.server}`, this.release);
  }
  /** Whether a newer MyPi than this one is out, by the server's list (null: no news). */
  newerRelease(): { latest: string; minimum: string; behind: boolean; download: string } | null {
    const mine = /^mypi\/(\d+\.\d+\.\d+)/.exec(TeamApi.client)?.[1];
    const release =
      this.release ??
      (this.link
        ? (getMeta<InfoResponse['client']>(this.db, `team.client:${this.link.server}`) ?? null)
        : null);
    if (!mine || !release || compareVersions(release.latest, mine) <= 0) return null;
    return {
      latest: release.latest,
      minimum: release.minimum,
      behind: compareVersions(mine, release.minimum) < 0,
      download: release.download,
    };
  }
  /** Refresh projects, pull, push. */
  async sync() {
    if (!this.api)
      throw new UserError(
        this.state === 'signed-out'
          ? 'You are signed out of the team.'
          : 'This computer is not signed in.',
        'Run `mypi login`.',
      );
    void this.checkRelease();
    await this.guard(async () => {
      await this.refresh();
      await this.pull();
      // Notes that came into a project of your private workspace after it joined (a folder you
      // linked, a second copy of a repository): they go now. A team's project only takes notes
      // from before you joined through `mypi team share`.
      for (const p of this.allProjects())
        if (p.personal && !/^(me|handbook):/.test(p.remote)) sweep(this, p.id);
      sweepMe(this);
      sweepAgent(this);
      this.sweepPaths();
      this.sweepBeside();
      queueSummaries(this);
      // One that runs already has nothing of what was queued since it began.
      if (this.pushing) await this.pushing;
      await this.push({ pulled: true });
      // This computer's topics for the notes the server now has (never fails the sync).
      await sendTopics(this);
      // How often team rules reached and helped agents, and the team's sums (0.34): at most once
      // an hour, and never fails the sync either.
      await shareUse(this).catch((error: unknown) =>
        this.options.log(`team: team rules' counts: ${errorMessage(error)}`),
      );
    });
    this.onSynced?.();
    for (const after of this.synced)
      await after().catch((error: unknown) =>
        this.options.log(`team: after the sync: ${errorMessage(error)}`),
      );
  }
  /** Projects with any notes still waiting to go out (keeps the background service running). */
  pending() {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n, MIN(due) AS due FROM team_outbox')
      .get() as Row;
    return { count: Number(row.n), next: row.due == null ? null : Number(row.due) };
  }
  status() {
    return {
      state: this.state,
      error: this.error,
      server: this.link?.server ?? null,
      team: this.link?.team ?? null,
      user: this.link?.user ?? null,
      projects: this.projects(),
      workspaces: this.workspaces,
      pending: this.pending(),
      newer: this.newerRelease(),
    };
  }
  /** The numbers of your notes that you once kept, and that a team has now (`Items.onceKept`). */
  onceKept(): number[] {
    return this.items
      .onceKept()
      .filter((item) => this.standing(item))
      .map((item) => item.id);
  }
  /** Your projects on the server: repositories and folders (not your `me:` project or handbooks). */
  projects() {
    return this.allProjects().filter((p) => !/^(me|handbook):/.test(p.remote));
  }
  /** The team handbooks you can read. */
  handbookProjects() {
    return this.allProjects().filter((p) => p.remote.startsWith('handbook:'));
  }
  /** Every project this computer syncs, your `me:` project and handbooks included. */
  allProjects() {
    return (this.db.prepare('SELECT * FROM team_projects ORDER BY name').all() as Row[]).map(
      (r) => ({
        id: String(r.id),
        project: String(r.project),
        name: String(r.name),
        remote: String(r.remote),
        role: String(r.role),
        joined: Number(r.joined),
        personal: !!r.personal,
        workspace: r.workspace == null ? null : String(r.workspace),
      }),
    );
  }
  teamOf(project: string | null) {
    return project
      ? ((this.db.prepare('SELECT * FROM team_projects WHERE project = ?').get(project) as
          | Row
          | undefined) ?? null)
      : null;
  }
  private async guard(work: () => Promise<void>) {
    const { api } = this;
    try {
      await work();
      if (this.api !== api) return;
      this.state = 'ok';
      this.error = null;
    } catch (error) {
      // Somebody signed out, or in anew, while it ran: that says nothing of how it is now (0.35.1).
      if (this.api !== api) throw new UserError('You signed in or out while this ran. Try again.');
      if (error instanceof TeamError && error.status === 401) this.state = 'signed-out';
      else if (error instanceof TeamError && error.status === 0) this.state = 'offline';
      else if (error instanceof TeamError && error.status === 426) {
        // Nothing is lost: the outbox keeps every change until this MyPi is upgraded.
        this.state = 'update-required';
        this.turnedAway = Date.now();
        this.error = UPDATE_REQUIRED_TEXT;
        throw error;
      } else this.state = 'error';
      this.error = errorMessage(error);
      throw error;
    }
  }
  private async tick() {
    if (!this.api) return;
    // Turned away as too old: ask again once an hour (an upgrade restarts this anyway).
    if (this.state === 'update-required' && Date.now() - this.turnedAway < 3_600_000) return;
    const { count, next } = this.pending();
    if (count && next !== null && next <= Date.now())
      await this.push().catch((error: unknown) =>
        this.options.log(`team: push failed: ${errorMessage(error)}`),
      );
    const since = Date.now() - this.lastPull;
    // Below 0 the clock was set back: what waited for that, or was timed by the old one, goes now.
    if (since > 300_000 || since < 0) await this.sync().catch(() => {});
  }
  pullSoon() {
    return this.guard(() => this.pull()).catch(() => {});
  }
  /** When this computer last finished pulling from the server (0: not yet). */
  get lastSynced() {
    return this.lastPull;
  }

  /** Your projects from the server; projects you left or were removed from are cleaned up. */
  async refresh() {
    if (!this.infoRead) {
      const info = await this.api!.get<InfoResponse>('info').catch(() => null);
      this.features = new Set(info?.features ?? []);
      this.infoRead = !!info;
      // What the server can do, for pages that offer it (0.25: merging projects that sync).
      setMeta(this.db, 'team.features', [...this.features]);
      setMeta(this.db, 'team.featuresOf', this.link?.server ?? null);
    }
    // A server that merges projects (0.25) also lists merged ones, so this computer follows.
    const mePath = this.features.has('merge') ? 'me?merged=1' : 'me';
    let me = await this.api!.get<MeResponse>(mePath);
    // Each team's handbook, made on the server the first time someone asks (0.20).
    if (this.features.has('handbook')) {
      const have = new Set(me.projects.map((p) => p?.remote));
      const missing = (me.teams ?? []).filter(
        (t) => !t.personal && !have.has(`handbook:${t.id}`) && !this.handbooks.has(t.id),
      );
      const api = this.api!;
      for (const team of missing) {
        // A no is an answer too. Without one the next sync asks again, also when this one was stopped
        // on its way: a sign-in starts the sync anew.
        const answered = await api.post(`teams/${team.id}/handbook`, {}).then(
          () => true,
          (error: unknown) => error instanceof TeamError && !passesByItself(error.status),
        );
        if (answered && this.api === api) this.handbooks.add(team.id);
      }
      if (missing.length) me = await this.api!.get<MeResponse>(mePath);
    }
    this.workspaces = me.teams ?? [];
    keepTeams(this);
    // Who you are on the server, for recall to find hand-offs to you (0.26).
    if (getMeta<string>(this.db, 'team.me') !== me.user.id) setMeta(this.db, 'team.me', me.user.id);
    this.upsertUsers({ [me.user.id]: me.user.name });
    const listed = me.projects.filter((p): p is TeamProjectInfo => !!p);
    const merged = listed.filter((p) => p.mergedInto);
    const all = listed.filter((p) => !p.mergedInto);
    // A repository syncs to one place, and a team wins over your private workspace.
    const chosen = new Map<string, TeamProjectInfo>();
    for (const p of all) {
      const other = chosen.get(p.remote);
      if (!other || (other.personal && !p.personal)) chosen.set(p.remote, p);
    }
    const projects = [...chosen.values()];
    for (const extra of all.filter((p) => chosen.get(p.remote) !== p && p.personal)) {
      // Your notes from the private copy stay on your computers (kept from the team) before it goes.
      if (this.features.has('me')) this.keepAll(localProjectId(extra.remote));
      await this.api!.request('DELETE', `projects/${extra.id}`).catch(() => {});
    }
    transaction(this.db, () => {
      // Merged on another computer (0.25): not removed here, but followed below.
      const keep = new Set([...projects, ...merged].map((p) => p.id));
      for (const p of this.allProjects()) if (!keep.has(p.id)) this.removeProject(p.id);
      this.addProjects(projects, merged, projects);
    });
    Object.assign(me, { projects });
    // Teammates' names, also for those who have not shared anything yet (projects of one skip this).
    for (const p of projects.filter((p) => p.members > 1 && keyKind(p.remote) !== 'handbook')) {
      const info = await this.api!.get<{ members: { id: string; name: string }[] }>(
        `projects/${p.id}`,
      );
      this.upsertUsers(Object.fromEntries(info.members.map((m) => [m.id, m.name])));
    }
  }
  /**
   * Those that were merged on the server (0.25) are followed first, never added back: a new project may
   * have the repository of one that went into another.
   */
  private addProjects(
    projects: TeamProjectInfo[],
    merged: TeamProjectInfo[],
    listed: { id: string; remote: string }[],
  ) {
    for (const p of merged) {
      const into = projects.find((one) => one.id === p.mergedInto);
      if (into) this.addProject(into);
      this.followMerge(p, listed);
    }
    for (const p of projects) this.addProject(p);
  }
  /** False: this repository has another project here, which `refresh` has to look at first. */
  addProject(p: TeamProjectInfo): boolean {
    const before = this.db
      .prepare('SELECT project, personal FROM team_projects WHERE id = ?')
      .get(p.id) as Row | undefined;
    const project = localProjectId(p.remote);
    // Another project of the server has this repository here. `refresh` says which one it is: a team's
    // before your private one, and none that is gone.
    const other = this.db
      .prepare('SELECT id FROM team_projects WHERE project = ? AND id != ?')
      .get(project, p.id) as Row | undefined;
    if (other) return false;
    // Projects this computer has not seen get a row (no folder yet), so notes have a home here.
    if (keyKind(p.remote) !== 'me') projectFor(this, p.remote, p.name);
    this.db
      .prepare(
        `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = excluded.role,
           personal = excluded.personal, workspace = excluded.workspace, remote = excluded.remote,
           project = excluded.project`,
      )
      .run(p.id, project, p.name, p.remote, p.role, Date.now(), p.personal ? 1 : 0, p.team ?? null);
    if (before?.personal && !p.personal) this.unread(p.id);
    // Its key changed on another computer (a remote was added): its notes follow it here.
    const old = before ? String(before.project) : null;
    if (old && old !== project && old !== 'me:') {
      const root = this.db.prepare('SELECT root FROM projects WHERE id = ?').get(old) as
        | Row
        | undefined;
      if (root?.root)
        this.db
          .prepare('UPDATE projects SET root = coalesce(root, ?) WHERE id = ?')
          .run(String(root.root), project);
      try {
        mergeProjects(this.db, old, project, 'key changed on another computer');
      } catch (error) {
        this.options.log(`team: could not move ${old} to ${project}: ${errorMessage(error)}`);
      }
    }
    return true;
  }
  /** A team has it now, and nothing was pulled since (guard.ts). */
  private unread(team: string) {
    setMeta(this.db, UNREAD, [...new Set([...(getMeta<string[]>(this.db, UNREAD) ?? []), team])]);
  }
  /** A project that the server just made, or let you in. */
  async join(p: TeamProjectInfo) {
    if (!this.addProject(p)) await this.refresh();
  }
  /**
   * A project merged into another on the server (0.25): the sync state moves to the project it
   * went into, then this computer's copies merge the same way (notes, sessions, runs, topics).
   */
  followMerge(from: TeamProjectInfo, listed: { id: string; remote: string }[]) {
    const known = this.db.prepare('SELECT project, personal FROM team_projects WHERE id = ?');
    const row = known.get(from.id) as Row | undefined;
    const target = listed.find((p) => p.id === from.mergedInto);
    if (!row) return;
    // The project it went into is gone too (deleted, or you left it): as if removed.
    if (!target) return this.removeProject(from.id);
    const into = known.get(target.id) as Row | undefined;
    if (row.personal && !into?.personal) this.unread(target.id);
    const local = String(row.project);
    const there = into ? String(into.project) : localProjectId(target.remote);
    for (const table of ['team_records', 'team_outbox'])
      this.db.prepare(`UPDATE ${table} SET team = ? WHERE team = ?`).run(target.id, from.id);
    this.db
      .prepare('UPDATE OR IGNORE team_topics SET team = ? WHERE team = ?')
      .run(target.id, from.id);
    this.db.prepare('DELETE FROM team_topics WHERE team = ?').run(from.id);
    this.db.prepare('DELETE FROM team_projects WHERE id = ?').run(from.id);
    if (local !== there)
      try {
        mergeProjects(this.db, local, there, 'merged on the server');
      } catch (error) {
        this.options.log(`team: could not merge ${local} into ${there}: ${errorMessage(error)}`);
      }
    this.options.emit('memory.changed', { op: 'team' });
  }
  /** After leaving or removal: teammates' notes go, your own stay here as personal notes. */
  /** @internal */
  removeProject(team: string) {
    const row = this.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(team) as
      | Row
      | undefined;
    if (!row) return;
    forgetTopics(this, team);
    const batch = newBatch('team-leave');
    const theirs = this.db
      .prepare('SELECT id, uid FROM items WHERE project = ? AND author IS NOT NULL')
      .all(String(row.project)) as Row[];
    for (const r of theirs) this.items.applyRemote(String(r.uid), null, batch);
    this.items.forgetWords(theirs.map((r) => Number(r.id)));
    // Notes you keep stay kept; the rest are local again.
    for (const note of this.openNotes(String(row.project))) this.items.mark(note, 'local');
    for (const table of ['team_records', 'team_outbox'])
      this.db.prepare(`DELETE FROM ${table} WHERE team = ?`).run(team);
    this.db.prepare('DELETE FROM team_projects WHERE id = ?').run(team);
    this.options.emit('memory.changed', { op: 'team' });
  }
  /** A record of this note has to go from this project; the note is in another one. @internal */
  stray(uid: string, team: string, kept = false) {
    const all = getMeta<Stray[]>(this.db, STRAYS) ?? [];
    if (all.some((one) => one.uid === uid && one.team === team)) return;
    const one: Stray = { uid, team, ...(kept ? { kept } : {}) };
    setMeta(this.db, STRAYS, [...all, one].slice(-2000));
  }
  /** This is where the note stands. @internal */
  place(uid: string, at: Known) {
    this.db
      .prepare(
        `UPDATE team_records SET team = ?, version = ?, deleted = ?, data = ?
         WHERE kind = 'note' AND uid = ?`,
      )
      .run(at.team, at.version, Number(at.deleted), JSON.stringify(at.data), uid);
  }
  /** The ops for `STRAYS`, in projects you are still in. */
  private strayOps(): PushOp[] {
    const all = getMeta<Stray[]>(this.db, STRAYS) ?? [];
    if (!all.length) return [];
    const here = new Map(this.allProjects().map((p) => [p.id, p]));
    return all
      .filter(({ team }) => here.has(team))
      .slice(0, 100)
      .map(({ uid, team, kept }) => {
        const item = this.itemOf(uid);
        const workspace = here.get(team)!.workspace;
        const base = {
          opId: opId(),
          kind: 'note' as const,
          uid,
          project: team,
          ...(workspace && this.features.has('keys') ? { workspace } : {}),
        };
        const says = kept && this.features.has('keys') ? { patch: { kept: true } } : {};
        return item ? (this.removal(base, item.id) as PushOp) : { ...base, deleted: true, ...says };
      });
  }
  /** Null: it is here again. @internal */
  remember(uid: string, how: Forgotten | null) {
    const { [uid]: was, ...all } = getMeta<Record<string, Forgotten>>(this.db, FORGOTTEN) ?? {};
    if (!was && !how) return;
    const next = Object.entries({ ...all, ...(how ? { [uid]: how } : {}) }).slice(-2000);
    setMeta(this.db, FORGOTTEN, Object.fromEntries(next));
  }
  /** `next`: the id of the note that had replaced it. Null: it is here again. */
  private went(uid: string, next: string | null) {
    const { [uid]: was, ...all } = getMeta<Record<string, string>>(this.db, WENT) ?? {};
    if (!was && !next) return;
    const now = Object.entries({ ...all, ...(next ? { [uid]: next } : {}) }).slice(-2000);
    setMeta(this.db, WENT, Object.fromEntries(now));
  }
  /**
   * Your note that had replaced this one, which was deleted for good here: the journal says nothing of it.
   * Null when you shared that one by itself. @internal
   */
  replacedGone(uid: string): number | null {
    const next = this.itemOf(getMeta<Record<string, string>>(this.db, WENT)?.[uid] ?? '');
    if (!next || next.author) return null;
    const said = this.items.said(next.id);
    return said?.how === 'open' && said.by === 'user' ? null : next.id;
  }
  /** @internal */
  forgotten = (uid: string) => getMeta<Record<string, Forgotten>>(this.db, FORGOTTEN)?.[uid];
  /** A note of yours that comes from another computer. @internal */
  create(uid: string, note: RemoteNote, batch: string) {
    this.items.applyRemote(uid, note, batch);
    this.remember(uid, null);
    return 1;
  }
  /** @internal */
  tell(uid: string, untold: boolean) {
    const all = getMeta<string[]>(this.db, UNTOLD) ?? [];
    if (untold !== all.includes(uid))
      setMeta(this.db, UNTOLD, untold ? [...all, uid].slice(-2000) : all.filter((u) => u !== uid));
  }
  /** You kept it here, and no other computer can have heard of that. @internal */
  untold = (uid: string) => !!getMeta<string[]>(this.db, UNTOLD)?.includes(uid);
  /** Your notes of a project that you do not keep from a team. */
  private openNotes(project: string): number[] {
    return (
      this.db
        .prepare("SELECT id FROM items WHERE project = ? AND kind = 'project' AND author IS NULL")
        .all(project) as Row[]
    )
      .map((r) => this.items.require(Number(r.id)))
      .filter((item) => keptOf(item) === null)
      .map((item) => item.id);
  }
  /** Your notes of a private copy that goes: kept to your computers, since no team ever had them. */
  private keepAll(project: string) {
    const batch = newBatch('kept');
    for (const note of this.openNotes(project))
      this.items.keep(note, 'me', { by: 'sync', line: false, batch });
  }
  private upsertUsers(users: Record<string, string>) {
    const statement = this.db.prepare(
      'INSERT INTO team_users(id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name',
    );
    for (const [id, name] of Object.entries(users)) statement.run(id, name);
  }

  // Outgoing: every change to a note in a team project is queued, then sent after a short delay.
  /** `heard`: it follows what another computer said. */
  private changed(before: MemoryItem | null, after: MemoryItem | null, heard = false) {
    const item = after ?? before;
    if (!item?.uid || item.author) {
      if (item?.uid && item.author) this.queueTeam(item, before, after);
      return;
    }
    // Your own computers: notes about you, notes kept from a team (and their removal there).
    // One that is new there goes at once; an edit waits a moment, so a burst of edits goes as one change.
    const there = !!before && inMe(before);
    if (inMe(item) || there) queueMe(this, item, there ? 2000 : 0);
    if (!after) this.remember(item.uid, keptOf(item) ? 'kept' : 'open');
    else if (!before) this.remember(item.uid, null);
    if (!after || !before) {
      const next = !after && item.supersededBy ? this.items.get(item.supersededBy)?.uid : null;
      this.went(item.uid, next ?? null);
    }
    if (item.kind !== 'project') return;
    const at = this.known('note', item.uid);
    // You kept it here: until a record says so, no other computer can know.
    if (before && after && !keptOf(before) !== !keptOf(after))
      this.tell(item.uid, !!keptOf(after) && !heard);
    if (!this.teamOf(item.project)) {
      const stands = at && !at.deleted && at.version > 0 && at.author === this.me;
      // It came here from a project of a server (you moved it, or took a merge back): it leaves there.
      if (stands && (!after || keptOf(after))) this.queue('note', item.uid, at.team, 0);
      if (stands && !after && keptOf(item)) this.rebase('note', item.uid, { kept: true });
      // Shared, and there is nobody to share it with yet: it goes when the project does.
      if (after?.share === 'shared') this.items.mark(after.id, 'local');
      if (after && !before && item.project) this.onUnjoined?.(item.project);
      return;
    }
    this.queueTeam(item, before, after);
    if (before && after && !keptOf(before) && keptOf(after)) this.sweepBeside();
    // A shared note that this one replaces names it only while it is open.
    if (before && after && !keptOf(before) !== !keptOf(after))
      for (const { id } of this.db
        .prepare(
          "SELECT id FROM items WHERE superseded_by = ? AND author IS NULL AND share = 'shared'",
        )
        .all(item.id) as Row[]) {
        const earlier = this.items.require(Number(id));
        this.queueTeam(earlier, earlier, earlier);
      }
    // Its last word stands: what another computer makes of a note you kept, and then forgot, is kept.
    if (!after && keptOf(item)) this.rebase('note', item.uid, { kept: true });
  }
  private queueTeam(item: MemoryItem, before: MemoryItem | null, after: MemoryItem | null) {
    const team = this.teamOf(item.project);
    if (!team) return;
    // In a team, notes from before you joined stay put until `mypi team share`; new ones are shared
    // by default. Your private workspace takes them all (the sweep sends the earlier ones).
    if (
      !team.personal &&
      !item.author &&
      item.share === 'local' &&
      item.created < Number(team.joined) - 60_000
    )
      return;
    const fresh = !before && !item.author;
    if (fresh && after && (after.share ?? 'local') === 'local')
      this.items.mark(after.id, 'pending');
    this.queue(
      'note',
      String(item.uid),
      String(team.id),
      fresh ? this.options.publishMinutes() * 60_000 : 2000,
    );
    // You shared it yourself while it waited: the time to keep it private is over (0.35.1).
    if (before?.share === 'pending' && after?.share === 'shared') this.goesNow(String(item.uid));
  }
  /** A note that waits goes with the next push. @internal */
  goesNow(uid: string) {
    this.db
      .prepare("UPDATE team_outbox SET due = ? WHERE kind = 'note' AND uid = ? AND due > ?")
      .run(Date.now(), uid, Date.now());
  }
  queue(kind: string, uid: string, team: string, delay: number) {
    const shadow = this.db
      .prepare('SELECT data FROM team_records WHERE kind = ? AND uid = ? AND deleted = 0')
      .get(kind, uid) as Row | undefined;
    this.db
      .prepare(
        `INSERT INTO team_outbox(kind, uid, team, op, base, due) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, uid) DO UPDATE SET due = max(team_outbox.due, excluded.due),
           base = CASE WHEN team = excluded.team THEN base END, team = excluded.team`,
      )
      .run(
        kind,
        uid,
        team,
        opId(),
        (shadow?.data as string | undefined) ?? null,
        Date.now() + delay,
      );
  }
  /** Automation found a teammate's note outdated: leave a suggestion instead of changing it. */
  private suggest(item: MemoryItem, patch: Record<string, unknown>) {
    const team = this.teamOf(item.project);
    if (!team || !item.uid) return;
    const said = suggestionWords(this.items, item, patch);
    if (!said) return;
    // The same suggestion once per note, not again with every daily run.
    const key = `${item.uid}|${said.text}`;
    const sent = getMeta<string[]>(this.db, SUGGESTED) ?? [];
    if (sent.includes(key)) return;
    this.put('comment', `c_${opId()}`, String(team.id), said);
    setMeta(this.db, SUGGESTED, [...sent, key].slice(-500));
  }
  /** Tell you when a teammate comments on your note or run. */
  /** @internal */
  commented(r: TeamRecord) {
    const on = String(r.data.on ?? '');
    const note = on.startsWith('note:')
      ? (this.db.prepare('SELECT author FROM items WHERE uid = ?').get(on.slice(5)) as
          | Row
          | undefined)
      : undefined;
    if (!(note && note.author == null) && !on.startsWith(`run:${this.me}:`)) return;
    const who = this.db.prepare('SELECT name FROM team_users WHERE id = ?').get(r.author) as
      | Row
      | undefined;
    const message = `${String(who?.name ?? 'A teammate')} commented on your ${note ? 'note' : 'run'}: ${String(r.data.text).slice(0, 200)}`;
    this.options.emit('notify', { message });
    this.options.emit('team.comment', {
      message,
      on,
      uid: r.uid,
      author: r.author,
      text: String(r.data.text ?? ''),
      direction: r.data.direction === true,
    });
  }
  /** Write a record of your own (comment, vote, run, summary) here and queue it for the server. */
  put(
    kind: 'comment' | 'vote' | 'run' | 'summary' | 'handoff',
    uid: string,
    team: string,
    data: Passed<Record<string, unknown>>,
    /** The team a run's result was made for (`readsTeam`, 0.35): it goes to no other. Never sent. */
    madeFor?: string,
  ) {
    this.db
      .prepare(
        `INSERT INTO team_records(kind, uid, team, author, updated_by, version, data, seq, created, updated)
         VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?)
         ON CONFLICT(kind, uid) DO UPDATE SET data = excluded.data, deleted = 0, updated = excluded.updated`,
      )
      .run(
        kind,
        uid,
        team,
        this.me,
        this.me,
        JSON.stringify({ ...data, local: true, ...(madeFor !== undefined ? { madeFor } : {}) }),
        Date.now(),
        Date.now(),
      );
    this.queue(kind, uid, team, kind === 'vote' ? 2000 : 0);
    return uid;
  }
  /** A comment on a note or run, as its person typed it. */
  comment(team: string, on: string, text: string, extra: { direction?: true } = {}) {
    return this.put('comment', `c_${opId()}`, team, typedWords({ on, text, ...extra }));
  }
  /** Your vote on a team note (+1 useful, -1 not useful, 0 none). */
  vote(item: MemoryItem, value: number) {
    const team = this.teamOf(item.project);
    if (!team || !item.uid) return;
    this.put('vote', `${item.uid}:${this.me}`, String(team.id), voteWords(item.uid, value));
    this.countVotes(item.uid);
  }
  /** @internal */
  countVotes(note: string) {
    const sum = this.db
      .prepare(
        "SELECT coalesce(sum(json_extract(data, '$.value')), 0) AS n FROM team_records WHERE kind = 'vote' AND deleted = 0 AND json_extract(data, '$.note') = ?",
      )
      .get(note) as Row;
    this.db.prepare('UPDATE items SET votes = ? WHERE uid = ?').run(Number(sum.n), note);
  }
  /** Send one change now (for choices made on the Team page). */
  async send(op: Omit<PushOp, 'opId'>) {
    const [result] = (
      await this.api!.post<{ results: PushResult[] }>('push', { ops: [{ ...op, opId: opId() }] })
    ).results;
    if (result?.record) this.saveRecord(result.record);
    if (!result?.ok) throw new Error(result?.error ?? 'The team server refused the change.');
    this.options.emit('team.changed', {});
  }
  record(kind: string, uid: string) {
    const row = this.db
      .prepare('SELECT * FROM team_records WHERE kind = ? AND uid = ?')
      .get(kind, uid) as Row | undefined;
    return row
      ? ({ ...row, data: JSON.parse(String(row.data)) } as Row & { data: Record<string, unknown> })
      : undefined;
  }
  /** What the server said of a note of yours, by its uid. */
  private markUid(uid: string, state: OpenState) {
    const row = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
    if (row) this.items.mark(Number(row.id), state);
  }
  /** @internal */
  itemOf(uid: string): MemoryItem | undefined {
    const row = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
    return row && this.items.get(Number(row.id));
  }
  /** What this computer knows of a record. */
  known(kind: string, uid: string): Known | undefined {
    const row = this.record(kind, uid);
    return (
      row && {
        version: Number(row.version),
        deleted: !!row.deleted,
        data: row.data,
        updated: Number(row.updated),
        team: String(row.team),
        author: String(row.author),
        seq: Number(row.seq),
      }
    );
  }
  /** A change of yours that waits to go, with the record it was made on. */
  waiting(kind: string, uid: string): { base: Record<string, unknown> | null } | null {
    const row = this.db
      .prepare('SELECT base FROM team_outbox WHERE kind = ? AND uid = ?')
      .get(kind, uid) as Row | undefined;
    return row
      ? { base: row.base ? (JSON.parse(String(row.base)) as Record<string, unknown>) : null }
      : null;
  }
  /** @internal */
  drop(kind: string, uid: string) {
    this.db.prepare('DELETE FROM team_outbox WHERE kind = ? AND uid = ?').run(kind, uid);
  }
  /** What waits is a change of this record now: what came with it is part of the note already. */
  rebase(kind: string, uid: string, data: Record<string, unknown>) {
    this.db
      .prepare('UPDATE team_outbox SET base = ? WHERE kind = ? AND uid = ?')
      .run(JSON.stringify(data), kind, uid);
  }
  /**
   * A note was kept on another computer, and its record in `me:` may come next: what this computer
   * changed of it, by `base`, is told from what the other one changed.
   */
  expectKept(item: MemoryItem, base: Record<string, unknown> | null) {
    if (!base) return;
    queueMe(this, item, 0);
    this.rebase('note', meUid(item), base);
  }
  /** A note that replaces one you keep is new words of it, unless you shared it by itself. */
  keepNext(next: MemoryItem, how: Kept) {
    if (!how || next.author || keptOf(next) || this.items.said(next.id)?.how === 'open') return;
    this.items.keep(next.id, how, { by: 'sync' });
  }
  /** @internal */
  live(kind: string, uid: string) {
    return !!this.db
      .prepare(
        'SELECT 1 FROM team_records WHERE kind = ? AND uid = ? AND deleted = 0 AND version > 0',
      )
      .get(kind, uid);
  }
  /** The op to send for one queued record (or two); null: nothing to send; undefined: wait a moment. */
  private buildOp(row: Row, ops: readonly PushOp[] = []): PushOp | PushOp[] | null | undefined {
    const kind = String(row.kind) as PushOp['kind'];
    const uid = String(row.uid);
    const shadow = this.db
      .prepare('SELECT * FROM team_records WHERE kind = ? AND uid = ?')
      .get(kind, uid) as Row | undefined;
    const place = () =>
      this.db
        .prepare('SELECT remote, personal, workspace FROM team_projects WHERE id = ?')
        .get(String(row.team)) as Row | undefined;
    let target = place();
    if (kind === 'note' && target?.remote !== 'me:') {
      // That project was merged or is gone, or the note moved while this waited: it goes to the one it is in
      // now, if that syncs.
      const item = this.itemOf(uid);
      const home = this.teamOf(item?.project ?? null);
      if (!target && !home) return null;
      const elsewhere = item && !item.author && !keptOf(item) && home && home.id !== row.team;
      if (!target || elsewhere) {
        row = { ...row, team: home!.id!, base: null };
        target = place();
      }
    }
    // The workspace this op was built for: if the project moved since, the server refuses it and
    // this computer checks it again under the new rules.
    const base = {
      opId: String(row.op),
      kind,
      uid,
      project: String(row.team),
      ...(target?.workspace && this.features.has('keys')
        ? { workspace: String(target.workspace) }
        : {}),
    };
    // The note was in another project of a server: it leaves there, and here it is new.
    const moved = kind === 'note' && !!shadow && shadow.team !== row.team;
    if (moved && !shadow.deleted && Number(shadow.version) > 0 && shadow.author === this.me)
      this.stray(uid, String(shadow.team));
    if (kind === 'note' && target?.remote === 'me:')
      return this.buildMeOp(row, base, moved ? undefined : shadow, ops);
    // Your MyPi's page and rules (0.35): from their own table, never from the copy of the server's.
    if (kind === 'agent') return buildAgentOp(this, base, shadow);
    const old =
      shadow && !moved ? (JSON.parse(String(shadow.data)) as Record<string, unknown>) : null;
    const live = shadow && !moved && !shadow.deleted && Number(shadow.version) > 0;
    if (kind !== 'note') {
      // Local comments, votes and runs: send the whole record (the server keeps the author).
      if (!shadow || shadow.deleted) return null;
      const { local: _local, madeFor, ...data } = old!;
      // A run that read all your notes (0.35), whose project is a team's by now: it does not go there.
      const its = `team:${String(target?.workspace ?? '')}`;
      if (kind === 'run' && !target?.personal && madeFor !== its) {
        if (!live)
          this.db.prepare("DELETE FROM team_records WHERE kind = 'run' AND uid = ?").run(uid);
        return null;
      }
      // A vote or a comment names a note: one the team does not have is not named there.
      const note = kind === 'vote' ? String(data.note) : /^note:(.+)$/.exec(String(data.on))?.[1];
      if (note && !target?.personal && !this.teamHad(note))
        return this.waiting('note', note) ? undefined : null;
      const said =
        kind === 'run' && target && !target.personal
          ? this.runWords(uid, String(row.team), data, {
              here: !deletedSince(this.db, Number(shadow.updated)),
            })
          : data;
      return { ...base, patch: said };
    }
    const found = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
    const item = found ? this.items.get(Number(found.id)) : undefined;
    const mine = !item?.author || item.author === this.me;
    // The server came back from a copy made before this note, and it was taken back since. Teammates may
    // hold it still, and nothing there tells them: a record without its words does. It goes in the same
    // push, so that no computer ever takes it for the note.
    if (
      (!item || (!item.author && keptOf(item))) &&
      shadow &&
      !moved &&
      Number(shadow.version) < 0
    ) {
      if (!target || target.personal) return null;
      return [
        { ...base, patch: { ...TAKEN_BACK, learned: Number(shadow.created) } },
        {
          ...base,
          opId: opId(),
          deleted: true,
          ...(this.features.has('keys') ? { patch: { kept: true } } : {}),
        },
      ];
    }
    if (!item)
      return live && String(shadow!.author) === this.me
        ? { ...base, deleted: true, ...(this.forgotKept(row) ? { patch: { kept: true } } : {}) }
        : null;
    // Kept on another computer, and not shared by an act of yours since: then it is kept here too.
    const taken = !item.author && !keptOf(item) && !!shadow?.deleted && old?.kept === true;
    const opened = () => this.items.said(item.id)?.how === 'open';
    if (taken && !opened()) {
      this.items.keep(item.id, this.live('note', meUid(item)) ? 'me' : 'here', { by: 'sync' });
      return null;
    }
    const decision = target?.personal
      ? shareCheck(item, 'personal')
      : this.mayGo(item, live ? old! : undefined);
    // A note that looks personal goes to your own computers instead of the team.
    if (decision.keep && !item.author) this.keepPersonal(item.id);
    else if (decision.share !== 'private') this.items.mark(item.id, decision.share);
    if (decision.share !== 'shared') return live && mine ? this.removal(base, item.id) : null;
    // One you keep replaces it: that there is such a note is yours too.
    const next = item.supersededBy ? this.items.get(item.supersededBy) : undefined;
    const superseding = next && (next.author || !keptOf(next)) ? (next.uid ?? null) : null;
    // A correction travels with the note it replaces: send the new note first. Not where each is said to
    // replace the other (on two computers at once): neither would ever go.
    const each = !!next && this.items.replaces(item.id, next.id);
    if (superseding && !each && !this.live('note', String(superseding))) {
      const waiting = this.db
        .prepare("UPDATE team_outbox SET due = min(due, ?) WHERE kind = 'note' AND uid = ?")
        .run(Date.now(), String(superseding));
      if (Number(waiting.changes)) return undefined;
    }
    const data: Record<string, unknown> = item.author
      ? { status: item.status, supersededBy: superseding, ...(item.held ? {} : { held: false }) }
      : {
          text: decision.text,
          type: item.type,
          status: item.status,
          supersededBy: superseding,
          source: sourceKind(item.source),
          learned: item.created,
          // Where it applies (0.34), only where the server offers it: an older one refuses the
          // whole note. The paths stay here, and go once it is offered (`sweepPaths`).
          ...(this.features.has('note-paths')
            ? { paths: item.paths?.length ? item.paths : null }
            : {}),
        };
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data))
      if (!live || !same(value, old?.[key])) patch[key] = value;
    if (!live && !item.author) for (const key of NOTE_FIELDS) patch[key] ??= data[key];
    // A new note says nothing of paths it does not have.
    if (!live && patch.paths === null) delete patch.paths;
    if (live && item.author && patch.held === false && !old?.held) delete patch.held;
    // Where a note came from never changes; a note that arrived from your other computer has no
    // local source to compare.
    if (live) delete patch.source;
    // Two computers changed it at once: the one whose words came second sent them again, and they won. Beside
    // the note they go with its next words. Other words there are a question, unless they say a note you keep.
    const beside = live && !item.author ? wordsBeside(old!) : null;
    if (beside && !same(beside.value, data.text))
      if (same(beside.value, old!.text) || this.besideKept(row.team, beside.value))
        patch.conflict = { ...beside, value: data.text };
    const from = row.base ? (JSON.parse(String(row.base)) as Record<string, unknown>) : old;
    const before =
      live && from ? Object.fromEntries(Object.keys(patch).map((k) => [k, from[k] ?? null])) : null;
    // Sharing again a note you had kept, by an act of yours: the record says so to your other computers
    // (`sharedByAct`). MyPi before 0.34.2 reads the same field as "no conflict".
    if (taken) return { ...base, patch: { ...patch, conflict: null }, before, unkeep: true };
    // Shared by itself, out of a line that is kept: the others are told apart by the same word.
    if (
      !item.author &&
      !(live && 'conflict' in old!) &&
      this.items.fromLine(item.id) &&
      this.items.sharedApart(item.id)
    )
      return { ...base, patch: { ...patch, conflict: null }, before: live ? (before ?? {}) : null };
    if (!Object.keys(patch).length) return null;
    return { ...base, patch, before };
  }
  /**
   * The op that takes a note of yours off the server. When you keep it, the record says so: then a
   * change that another computer of yours made without knowing does not bring it back.
   * @internal
   */
  removal<T extends Omit<PushOp, 'patch' | 'opId'>>(op: T, id: number): T & Partial<PushOp> {
    const item = this.items.get(id);
    const kept = !!item && keptOf(item) !== null && this.features.has('keys');
    return { ...op, deleted: true, ...(kept ? { patch: { kept: true } } : {}) };
  }
  /**
   * The team has this note, or had it when its server went back to an older copy: then its author sends it
   * again. Not one that you keep.
   */
  private teamHad(uid: string) {
    if (this.live('note', uid)) return true;
    const at = this.known('note', uid);
    const item = this.itemOf(uid);
    return !!at && !at.deleted && at.version < 0 && !(item && keptOf(item));
  }
  /** What a run's record says to the team that gets it (guard.ts). */
  runWords(
    uid: string,
    team: string,
    data: Record<string, unknown>,
    more: { held?: readonly string[]; here?: boolean } = {},
  ) {
    const row = this.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(team) as
      | Row
      | undefined;
    const project = row ? String(row.project) : null;
    const run = uid.slice(uid.indexOf(':') + 1);
    return runWords(this.db, { project, run, ...more }, data);
  }
  /** A record of this note stands on the server. */
  noteStands = (uid: string) => this.live('note', uid);
  /** What the team that has its project has of this note of yours. */
  standing(item: MemoryItem) {
    const known = item.uid ? this.known('note', item.uid) : undefined;
    const team = this.teamOf(item.project);
    const live = known && !known.deleted && known.version > 0 && known.team === team?.id;
    return live && !team!.personal ? known.data : undefined;
  }
  private forgotKept(row: Row) {
    const base = row.base ? (JSON.parse(String(row.base)) as Record<string, unknown>) : null;
    return base?.kept === true && this.features.has('keys');
  }
  /**
   * Whether a note of yours may go to a team, and with which words. Its first look decides about words that
   * look personal, unless you shared them by an act of yours: that a note is "shared" may only be what your
   * private workspace said of it, or be about other words, that undo has replaced. `there`: its record with
   * that team now.
   */
  mayGo(item: MemoryItem, there?: Record<string, unknown>) {
    if (item.author || keptOf(item)) return shareCheck(item, 'team', this.names());
    const names = this.names();
    const passed = (was?: { text?: unknown; type?: unknown }) =>
      !!was &&
      (forTeam(String(was.text)) === forTeam(item.text) ||
        looksPersonal({ type: was.type as ItemType, text: String(was.text) }, names));
    const said = this.items.said(item.id);
    const open = passed(there) || (said?.how === 'open' && !said.undone && passed(said.shared));
    // One that a run learned which read more than this team has (0.35) stays too, until you share it.
    const team = this.teamOf(item.project);
    const workspace = team && !team.personal && team.workspace != null ? team.workspace : null;
    // On another computer than the run's, only its record in your private workspace says that a run learned it.
    const learned = !!team?.personal && this.known('note', item.uid!)?.data.source === 'research';
    const readAll =
      learned || fromFullRun(this.db, item, workspace === null ? null : String(workspace));
    return shareCheck({ ...item, share: open ? 'shared' : 'pending' }, 'team', names, readAll);
  }
  /** MyPi keeps a note that looks personal: this one alone, since only its words were looked at. */
  keepPersonal(id: number) {
    const how = this.features.has('me') ? 'me' : 'here';
    this.items.keep(id, how, { by: 'sync', line: false, personal: true });
  }
  /**
   * Your notes whose paths the server has not got yet (0.34): set while it did not offer
   * `note-paths`, or before this computer knew it did. They go with the next push.
   */
  private sweepPaths() {
    if (!this.features.has('note-paths')) return 0;
    const rows = this.db
      .prepare(
        `SELECT i.uid, r.team FROM items i
         JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid AND r.deleted = 0 AND r.version > 0
         JOIN team_projects p ON p.id = r.team AND p.remote != 'me:'
         WHERE i.author IS NULL AND i.paths IS NOT NULL AND i.share = 'shared'
           AND json_extract(r.data, '$.paths') IS NOT
             (CASE WHEN json_valid(i.paths) THEN json(i.paths) END)
           AND NOT EXISTS (SELECT 1 FROM team_outbox o WHERE o.kind = 'note' AND o.uid = i.uid)`,
      )
      .all() as Row[];
    for (const row of rows) this.queue('note', String(row.uid), String(row.team), 0);
    return rows.length;
  }
  /** Whether words beside a note, which a team has with it (`wordsBeside`), say a note again that you keep. */
  private besideKept(team: unknown, words: unknown): boolean {
    const row = this.db
      .prepare('SELECT project FROM team_projects WHERE id = ? AND personal = 0')
      .get(String(team)) as Row | undefined;
    return !!row && saysKept(this.db, String(row.project), String(words));
  }
  /** Your notes that a team has with such words beside them: those go with the next push. */
  private sweepBeside() {
    const rows = this.db
      .prepare(
        `SELECT r.uid, r.team, json_extract(r.data, '$.conflict.value') AS words FROM team_records r
         JOIN items i ON i.uid = r.uid AND i.author IS NULL AND i.share = 'shared'
         JOIN team_projects p ON p.id = r.team AND p.personal = 0
         WHERE r.kind = 'note' AND r.deleted = 0 AND r.version > 0
           AND json_extract(r.data, '$.conflict.field') = 'text'
           AND json_extract(r.data, '$.conflict.value') IS NOT json_extract(r.data, '$.text')
           AND NOT EXISTS (SELECT 1 FROM team_outbox o WHERE o.kind = 'note' AND o.uid = r.uid)`,
      )
      .all() as Row[];
    for (const row of rows)
      if (this.besideKept(row.team, row.words))
        this.queue('note', String(row.uid), String(row.team), 0);
  }
  /** The op for a note in your `me:` project (a note about you, or one kept from a team). */
  private buildMeOp(
    row: Row,
    base: Omit<PushOp, 'patch'>,
    shadow: Row | undefined,
    ops: readonly PushOp[],
  ) {
    const uid = String(row.uid);
    const old = shadow ? (JSON.parse(String(shadow.data)) as Record<string, unknown>) : null;
    const live = !!shadow && !shadow.deleted && Number(shadow.version) > 0;
    const found = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(unkeptUid(uid)) as
      | Row
      | undefined;
    const item = found ? this.items.get(Number(found.id)) : undefined;
    // `cloud me off`: what is there stays there, until you forget the note or share it. Its record going would
    // say "forgotten" to your other computers. What changed here goes when you turn it on again (`sweepMe`).
    if (item && inMe(item) && !meOn(this)) return (setMeta(this.db, ME_UNSENT, true), null);
    const data = meData(this, item);
    if (data === 'blocked' && item?.kind === 'profile') this.items.mark(item.id, 'blocked');
    // Shared again: its kept copy goes with it, not before, or your other computers would lose it.
    if (live && item && item.uid !== uid && !keptOf(item) && this.waiting('note', item.uid!))
      if (!ops.some((op) => op.uid === item.uid)) return undefined;
    if (!data || data === 'blocked') return live ? { ...base, deleted: true } : null;
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data))
      if (!live || !same(value, old?.[key])) patch[key] = value;
    if (!live && patch.paths === null) delete patch.paths;
    if (live) delete patch.source;
    if (!Object.keys(patch).length) return null;
    const from = row.base ? (JSON.parse(String(row.base)) as Record<string, unknown>) : old;
    const before =
      live && from ? Object.fromEntries(Object.keys(patch).map((k) => [k, from[k] ?? null])) : null;
    return { ...base, patch, before };
  }
  /**
   * Send queued changes that are due. A server reads at most 1 MiB a call, so one push stops near
   * that; what does not fit goes with the next tick.
   */
  async push({ pulled = false } = {}) {
    if (this.pushing) return this.pushing;
    this.pushing = (async () => {
      // Look first: a note that waits here may be kept on another computer since. When that fails, what may
      // have words of one waits, and the rest goes: a comment, a hand-off.
      let blind: { error: unknown } | null = null;
      if (!pulled && this.notesDue())
        await this.pull().catch((error: unknown) => {
          blind = { error };
          this.later(error);
        });
      const ops: PushOp[] = [];
      let bytes = 0;
      const due = () =>
        this.db
          .prepare('SELECT * FROM team_outbox WHERE due <= ? ORDER BY due LIMIT 200')
          .all(Date.now()) as Row[];
      for (const row of [...due(), ...due()]) {
        if (ops.some((o) => o.kind === row.kind && o.uid === row.uid)) continue;
        if (blind && (row.kind === 'note' || row.kind === 'run')) continue;
        const op = this.buildOp(row, ops);
        const key = [row.kind as string, row.uid as string] as const;
        if (op) {
          bytes += Buffer.byteLength(JSON.stringify(op));
          if (ops.length && bytes > PUSH_BYTES) break;
          ops.push(...[op].flat());
        } else if (op === null)
          this.db.prepare('DELETE FROM team_outbox WHERE kind = ? AND uid = ?').run(...key);
      }
      // A shared note leaves `me:` first, and then stands in its project. MyPi before 0.34.2 reads them in
      // this order: it takes the note away, and has it again.
      const leaves = (op: PushOp) => Number(!!op.deleted && op.uid !== unkeptUid(op.uid));
      ops.sort((a, b) => leaves(b) - leaves(a));
      const strays = this.strayOps();
      ops.unshift(...strays);
      if (!ops.length) {
        if (blind) throw (blind as { error: unknown }).error;
        return;
      }
      let results: PushResult[];
      try {
        results = (await this.api!.post<{ results: PushResult[] }>('push', { ops })).results;
      } catch (error) {
        this.later(error, ops);
        throw error;
      }
      let moved = false;
      const was = ops.map((op) => this.known(op.kind, op.uid)?.seq);
      transaction(this.db, () => {
        for (const [i, result] of results.entries()) {
          const op = ops[i]!;
          if (strays.includes(op)) {
            if (result.ok || result.code !== 'moved') this.left(op.uid, op.project);
            continue;
          }
          // The project moved to another workspace since: check it again after a refresh.
          if (!result.ok && result.code === 'moved') {
            moved = true;
            this.db
              .prepare(
                'UPDATE team_outbox SET due = ?, op = ?, base = NULL WHERE kind = ? AND uid = ?',
              )
              .run(Date.now() + 2000, opId(), op.kind, op.uid);
            continue;
          }
          // The clock of this computer is ahead (0.35): it waits, and goes again with each sync.
          if (!result.ok && result.code === CLOCK_AHEAD) {
            this.db
              .prepare(
                'UPDATE team_outbox SET attempts = attempts + 1, due = ?, op = ?, error = ? WHERE kind = ? AND uid = ?',
              )
              .run(Date.now() + 300_000, opId(), CLOCK_AHEAD, op.kind, op.uid);
            continue;
          }
          this.db
            .prepare('DELETE FROM team_outbox WHERE kind = ? AND uid = ?')
            .run(op.kind, op.uid);
          if (result.record) this.saveRecord(result.record);
          if (op.kind === 'summary') {
            summaryPushed(this, op.uid, result.ok, result.error);
            continue;
          }
          if (op.kind === 'agent') {
            // The server answers with what it has: a newer one made elsewhere stays, there and here.
            if (result.record) applyAgent(this, result.record);
            else if (!result.ok)
              this.options.log(`team: a rule of your MyPi not synced: ${result.error}`);
            noteRefused(this, op.uid, result.ok ? null : serverText(result.error) || 'nothing');
            // Changed here while this was on its way: that goes next. Not over one the server has from
            // the future: it would answer the same each time.
            const next = { ...op, team: op.project, op: opId(), base: null };
            const stays = isAhead(result.record?.data.at, clockOf(this));
            if (result.ok && !stays && this.buildOp(next))
              this.queue(op.kind, op.uid, op.project, 0);
            continue;
          }
          const toMe = meRow(this)?.id === op.project;
          if (toMe && op.kind === 'note') {
            // A kept note has another id there (`keptUid`): this is one about you.
            if (!result.ok && /secret/.test(result.error ?? '')) this.markUid(op.uid, 'blocked');
            else if (result.ok) this.markUid(op.uid, op.deleted ? 'local' : 'shared');
            if (!result.ok) this.options.log(`team: note ${op.uid} not synced: ${result.error}`);
            else if (result.record) this.merged(op, result.record);
            // Its record in `me:` tells the others that it is kept.
            if (result.ok && !op.deleted) this.tell(unkeptUid(op.uid), false);
            continue;
          }
          if (!result.ok) {
            this.options.log(`team: ${op.kind} ${op.uid} not shared: ${result.error}`);
            if (op.kind === 'note' && /secret/.test(result.error ?? ''))
              this.markUid(op.uid, 'blocked');
            continue;
          }
          if (op.kind === 'note' && !op.deleted) this.markUid(op.uid, 'shared');
          // Its removal does, when there was something to remove: a record that was deleted before says
          // nothing new.
          if (op.kind === 'note' && op.deleted && result.record?.seq !== was[i])
            this.tell(op.uid, false);
          // A change made while this was on its way goes out in the next round.
          const again = this.buildOp({
            kind: op.kind,
            uid: op.uid,
            team: op.project,
            op: opId(),
            base: null,
          });
          if (again && op.kind === 'note') this.queue(op.kind, op.uid, op.project, 2000);
        }
      });
      this.options.emit('team.changed', {});
      // Kept on another computer in this very moment: hear of it, and keep it here too.
      if (results.some((result) => !result.ok && result.code === 'kept')) await this.pull();
      if (moved) setTimeout(() => void this.sync().catch(() => {}), 500).unref?.();
    })().finally(() => (this.pushing = null));
    return this.pushing;
  }
  /** The record of a stray is gone. */
  private left(uid: string, team: string) {
    const all = getMeta<Stray[]>(this.db, STRAYS) ?? [];
    setMeta(
      this.db,
      STRAYS,
      all.filter((one) => one.uid !== uid || one.team !== team),
    );
  }
  private notesDue() {
    return !!this.db
      .prepare("SELECT 1 FROM team_outbox WHERE kind = 'note' AND due <= ?")
      .get(Date.now());
  }
  /** The server did not answer: these wait a little longer each time. Without `ops`, the notes and runs due. */
  private later(error: unknown, ops?: PushOp[]) {
    const set = `UPDATE team_outbox SET attempts = attempts + 1,
      due = ? + min(3600000, 2000 * (1 << min(attempts, 10))), error = ?`;
    const now = Date.now();
    if (!ops)
      this.db
        .prepare(`${set} WHERE due <= ? AND kind IN ('note', 'run')`)
        .run(now, errorMessage(error), now);
    for (const op of ops ?? [])
      this.db
        .prepare(`${set} WHERE kind = ? AND uid = ?`)
        .run(now, errorMessage(error), op.kind, op.uid);
  }
  /**
   * A note of `me:` as the server has it after a push: a change of another computer may be in it. It is
   * taken over here, unless the note changed again while the push was on its way: then that goes next.
   */
  private merged(op: PushOp, r: TeamRecord) {
    const item = this.itemOf(unkeptUid(op.uid));
    const data = r.deleted ? null : meData(this, item);
    if (!item || !data || data === 'blocked') return;
    if (sameIn(this, item, r.data)) return;
    const sent = Object.entries(op.patch ?? {});
    if (sent.some(([key, value]) => key in data && !same(data[key], value)))
      return queueMe(this, item);
    takeChange(this, item, noteIn(this, r, item.project, null), data, newBatch('team'));
  }

  // Incoming: records newer than each project's cursor, applied in order.
  async pull() {
    if (this.pulling) return this.pulling;
    this.pulling = (async () => {
      let restarted = false;
      let complete = false;
      let brought = false;
      for (let page = 0; page < 50; page++) {
        const since = this.allProjects()
          .map(
            (p) =>
              `${p.id}:${String((this.db.prepare('SELECT cursor FROM team_projects WHERE id = ?').get(p.id) as Row).cursor)}`,
          )
          .join(',');
        const result = await this.api!.get<{
          records: TeamRecord[];
          cursors: Record<string, number>;
          more: boolean;
          removed: string[];
          users: Record<string, string>;
          projects: TeamProjectInfo[];
          epoch?: string;
        }>(`pull?since=${encodeURIComponent(since)}`);
        // The server's data came back from a copy: start again from the beginning.
        if (page === 0 && !restarted && this.newEpoch(result.epoch)) {
          restarted = true;
          page = -1;
          continue;
        }
        let notes = 0;
        transaction(this.db, () => {
          this.upsertUsers(result.users);
          const listed = result.projects.filter((p): p is TeamProjectInfo => !!p);
          for (const team of result.removed) this.removeProject(team);
          this.addProjects(
            listed.filter((p) => !p.mergedInto),
            listed.filter((p) => p.mergedInto),
            [...listed, ...this.allProjects()],
          );
          const batch = newBatch('team');
          this.takenBack.clear();
          // A kept note that is shared leaves `me:` in the push that brings it back to its project: that
          // is read first, so that the note is never gone in between. Before all comes that a note was
          // shared by itself: the one it replaced may be kept in the same push.
          const order = (r: TeamRecord) =>
            r.deleted && r.uid !== unkeptUid(r.uid)
              ? 2
              : r.kind === 'note' && r.data.conflict === null && this.live('note', r.uid)
                ? 0
                : 1;
          for (const record of [...result.records].sort((a, b) => order(a) - order(b)))
            notes += this.apply(record, batch);
          this.items.forgetWords([...this.takenBack]);
          for (const [team, cursor] of Object.entries(result.cursors))
            this.db
              .prepare('UPDATE team_projects SET cursor = max(cursor, ?) WHERE id = ?')
              .run(cursor, team);
        });
        if (notes) this.options.emit('memory.changed', { op: 'team', count: notes });
        if (result.records.length) {
          brought = true;
          this.options.emit('team.changed', {});
        }
        if (!result.more) {
          complete = true;
          break;
        }
      }
      this.lastPull = Date.now();
      if (complete) {
        if (getMeta<string[]>(this.db, UNREAD)?.length) setMeta(this.db, UNREAD, []);
        this.resendAfterRestore();
        this.setApart();
      }
      if (brought) for (const after of this.pulled) after();
    })().finally(() => (this.pulling = null));
    return this.pulling;
  }
  /**
   * Whether the server's data epoch changed since the last pull: the server was restored from a
   * copy. Then everything is pulled again (cursors back to 0), and what this computer knew of the
   * server's records counts for nothing until the server sends it again (versions below 0, so that an
   * older record is still told from a newer one).
   */
  private newEpoch(epoch: string | undefined): boolean {
    if (!epoch || !this.link) return false;
    const server = this.link.server;
    const seen = getMeta<string>(this.db, `team.epoch:${server}`);
    if (seen === epoch) return false;
    transaction(this.db, () => {
      setMeta(this.db, `team.epoch:${server}`, epoch);
      if (!seen) return;
      this.db.exec('UPDATE team_projects SET cursor = 0');
      this.db.exec('UPDATE team_records SET version = -version WHERE version > 0');
      setMeta(this.db, `team.resend:${server}`, true);
      forgetTopics(this);
      forgetUse(this);
    });
    if (seen)
      this.options.log('team: the server was restored from a copy; pulling everything again');
    return !!seen;
  }
  /**
   * After a restore and a full pull: send again what is yours and the server no longer has, or
   * has in an older form. Each op is compared with what the server sent, so only what differs goes.
   */
  private resendAfterRestore() {
    if (!this.link) return;
    const key = `team.resend:${this.link.server}`;
    if (!getMeta<boolean>(this.db, key)) return;
    let count = 0;
    transaction(this.db, () => {
      const notes = this.db
        .prepare(
          "SELECT uid, project FROM items WHERE uid IS NOT NULL AND author IS NULL AND share = 'shared'",
        )
        .all() as Row[];
      for (const row of notes) {
        const team = this.teamOf(row.project == null ? null : String(row.project));
        if (!team) continue;
        this.queue('note', String(row.uid), String(team.id), 0);
        count++;
      }
      // Notes of yours that were taken back, or forgotten, after they went to a team.
      for (const row of this.db
        .prepare(
          `SELECT r.uid, r.team FROM team_records r
           JOIN team_projects p ON p.id = r.team AND p.personal = 0
           LEFT JOIN items i ON i.uid = r.uid
           WHERE r.kind = 'note' AND r.author = ? AND r.version < 0
             AND (i.id IS NULL OR i.private_to = 'me' OR i.share = 'private')`,
        )
        .all(this.me) as Row[]) {
        this.queue('note', String(row.uid), String(row.team), 0);
        count++;
      }
      // What stands in `me:`: only what differs goes.
      for (const row of this.db
        .prepare(
          `SELECT id FROM items WHERE author IS NULL AND ((kind = 'project' AND private_to = 'me')
             OR (kind = 'profile' AND share = 'shared'))`,
        )
        .all() as Row[]) {
        queueMe(this, this.items.require(Number(row.id)), 0);
        count++;
      }
      const mine = this.db
        .prepare(
          "SELECT kind, uid, team FROM team_records WHERE kind != 'note' AND author = ? AND deleted = 0 AND version <= 0",
        )
        .all(this.me) as Row[];
      for (const row of mine) {
        this.queue(String(row.kind), String(row.uid), String(row.team), 0);
        count++;
      }
      setMeta(this.db, key, false);
    });
    this.options.log(`team: checking ${count} of your records against the restored server`);
  }
  /**
   * After a full pull: a note you keep stands in no project but your own `me:`. One that does (it stood
   * in your private workspace before 0.34.2, the server was restored, another computer brought it back)
   * leaves, and has its record in `me:` instead.
   */
  private setApart() {
    this.joinLines();
    this.keepCorrections();
    const standing = this.db.prepare(
      `SELECT i.id, i.uid, r.team, json_extract(r.data, '$.supersededBy') AS next FROM items i
       JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid AND r.deleted = 0 AND r.version > 0
       JOIN team_projects p ON p.id = r.team AND p.remote != 'me:'
       WHERE i.author IS NULL AND r.author = ? AND i.kind = 'project'
         AND (i.private_to = 'me' OR i.share = 'private')`,
    );
    // Corrected on another computer, which did not know that it is kept: its new words are kept too.
    for (const row of standing.all(this.me) as Row[]) {
      const next = row.next ? this.itemOf(String(row.next)) : undefined;
      if (next) this.keepNext(next, keptOf(this.items.require(Number(row.id))));
    }
    for (const row of standing.all(this.me) as Row[])
      this.queue('note', String(row.uid), String(row.team), 0);
    // A note you shared, whose kept copy came back with an older server.
    const copies = this.db
      .prepare(
        `SELECT i.id FROM items i JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid || '.me'
           AND r.deleted = 0 AND r.version > 0
         WHERE i.author IS NULL AND i.kind = 'project' AND i.private_to IS NULL AND i.share != 'private'`,
      )
      .all() as Row[];
    for (const { id } of copies)
      if (this.items.said(Number(id))?.how === 'open')
        queueMe(this, this.items.require(Number(id)), 0);
    sweepMe(this);
  }
  /**
   * MyPi 0.33 made an open note of new words for a kept one. It learned them as it said that they
   * replace the kept ones, and nothing says that they were shared by themselves: they are kept here,
   * and leave the team. Not one in the handbook: "team-wide" is an act. Nor where MyPi kept the first
   * one by itself, since only that one looks personal: it was replaced already as it came here.
   */
  private keepCorrections() {
    const rows = this.db
      .prepare(
        `SELECT n.id FROM items i JOIN items n ON n.id = i.superseded_by
         JOIN team_records m ON m.kind = 'note' AND m.uid = i.uid || '.me' AND m.deleted = 0
         JOIN team_records r ON r.kind = 'note' AND r.uid = n.uid AND r.deleted = 0 AND r.version > 0
         WHERE i.author IS NULL AND i.private_to = 'me' AND n.author IS NULL AND n.private_to IS NULL
           AND n.project = i.project
           AND n.share != 'private' AND json_type(r.data, '$.conflict') IS NULL
           AND abs(json_extract(r.data, '$.learned') - m.updated) < 15000
           AND (m.version > 1 OR EXISTS (SELECT 1 FROM team_records k
             WHERE k.kind = 'note' AND k.uid = i.uid AND k.deleted = 1))
           AND NOT EXISTS (SELECT 1 FROM journal j WHERE j.item = i.id AND j.op != 'sync'
             AND json_extract(j.after, '$.supersededBy') = n.id)`,
      )
      .all() as Row[];
    for (const { id } of rows) this.keepNext(this.items.require(Number(id)), 'me');
  }
  /** A note that was replaced, whose new words came after it: they are one line now. */
  private joinLines() {
    const cut = this.db
      .prepare(
        `SELECT i.id, r.uid, json_extract(r.data, '$.supersededBy') AS next FROM items i
         JOIN team_records r ON r.kind = 'note' AND r.deleted = 0 AND r.uid IN (i.uid, i.uid || '.me')
         WHERE i.author IS NULL AND i.status = 'superseded' AND i.superseded_by IS NULL
           AND json_extract(r.data, '$.supersededBy') IS NOT NULL`,
      )
      .all() as Row[];
    for (const row of cut) {
      const item = this.items.require(Number(row.id));
      const next = this.itemOf(unkeptUid(String(row.next)));
      if (!next) continue;
      this.items.join(item.id, next.id);
    }
  }
  /**
   * An answer may be an old one: of a push that went through, whose answer did not come, and since then
   * the project was merged, or the note moved. A removal in another project than the note's says nothing of
   * it, but for a teammate's note from before the server was restored: nothing else tells that it is gone.
   * @internal
   */
  saveRecord(r: TeamRecord) {
    if (!this.db.prepare('SELECT 1 FROM team_projects WHERE id = ?').get(r.project)) return;
    this.db
      .prepare(
        `INSERT INTO team_records(kind, uid, team, author, updated_by, version, deleted, data, seq, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, uid) DO UPDATE SET author = excluded.author, updated_by = excluded.updated_by,
           version = excluded.version, deleted = excluded.deleted, data = excluded.data, seq = excluded.seq,
           updated = excluded.updated, team = excluded.team
           WHERE (excluded.team = team_records.team AND excluded.version >= team_records.version)
             OR (excluded.team != team_records.team AND (excluded.deleted = 0 OR team_records.deleted = 1
                 OR (team_records.version < 0 AND excluded.author != ?))
               AND (excluded.seq > team_records.seq OR team_records.version < 0))`,
      )
      .run(
        r.kind,
        r.uid,
        r.project,
        r.author,
        r.updatedBy,
        r.version,
        Number(r.deleted),
        JSON.stringify(r.data),
        r.seq,
        r.created,
        r.updated,
        this.me,
      );
  }
  /** Apply one record from the server; returns 1 when a note changed here. */
  private apply(r: TeamRecord, batch: string): number {
    if (meRow(this)?.id === r.project) {
      const known = this.known(r.kind, r.uid);
      this.saveRecord(r);
      return applyMe(this, r, known, batch);
    }
    return applyRecord(this, r, batch);
  }
}
