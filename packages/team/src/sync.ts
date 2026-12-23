import { randomBytes } from 'node:crypto';
import { mergeProjects, newBatch, transaction, type Memory, type Row } from '@mypi/memory';
import {
  CLOCK_AHEAD,
  compareVersions,
  type InfoResponse,
  errorMessage,
  getMeta,
  isAhead,
  keyKind,
  localProjectId,
  serverText,
  setMeta,
  unkeptUid,
  type MemoryItem,
  type MeResponse,
  type PushOp,
  type PushResult,
  type TeamProjectInfo,
  type TeamRecord,
  type TeamWorkspace,
} from '@mypi/shared';
import { passesByItself, TeamApi, TeamError } from './api.js';
import { loadToken, readLink, type TeamLink } from './credentials.js';
import { applyRecord } from './apply.js';
import { sweep } from './workspaces.js';
import { forgetTopics, sendTopics, topicsFor } from './topics.js';
import { forgetUse, shareUse, useFor } from './note-use.js';
import { liveChannel } from './live.js';
import { applyAgent, buildAgentOp, clockOf, keepTeams, noteRefused, sweepAgent } from './agent.js';
import { fromFullRun, shareCheck, sourceKind } from './guard.js';
import type { Threads } from './threads.js';

/** Suggestions this computer already left on teammates' notes (0.24), so none repeats. */
const SUGGESTED = 'team.suggested';
import {
  applyMe,
  inMe,
  meData,
  meRow,
  projectFor,
  queueMe,
  queueSummaries,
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
  async start() {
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
    topicsFor(this, this.link.server, token);
    useFor(this, this.link.server, token);
    this.items.onChange = (before, after) => this.changed(before, after);
    this.items.onSuggest = (item, patch, cause) => this.suggest(item, patch, cause);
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
      queueSummaries(this);
      // One that runs already has nothing of what was queued since it began.
      if (this.pushing) await this.pushing;
      await this.push();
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
    try {
      await work();
      this.state = 'ok';
      this.error = null;
    } catch (error) {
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
      if (this.features.has('me'))
        this.db
          .prepare(
            `UPDATE items SET private_to = 'me', share = 'private' WHERE project = ? AND kind = 'project'
             AND author IS NULL AND share IN ('shared','pending','local') AND private_to IS NULL`,
          )
          .run(localProjectId(extra.remote));
      await this.api!.request('DELETE', `projects/${extra.id}`).catch(() => {});
    }
    transaction(this.db, () => {
      // Merged on another computer (0.25): not removed here, but followed below.
      const keep = new Set([...projects, ...merged].map((p) => p.id));
      for (const p of this.allProjects()) if (!keep.has(p.id)) this.removeProject(p.id);
      for (const p of projects) this.addProject(p);
      for (const p of merged) this.followMerge(p, projects);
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
  addProject(p: TeamProjectInfo) {
    const before = this.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(p.id) as
      | Row
      | undefined;
    const project = localProjectId(p.remote);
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
  }
  /**
   * A project merged into another on the server (0.25): the sync state moves to the project it
   * went into, then this computer's copies merge the same way (notes, sessions, runs, topics).
   */
  followMerge(from: TeamProjectInfo, listed: { id: string; remote: string }[]) {
    const row = this.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(from.id) as
      | Row
      | undefined;
    const target = listed.find((p) => p.id === from.mergedInto);
    if (!row) return;
    // The project it went into is gone too (deleted, or you left it): as if removed.
    if (!target) return this.removeProject(from.id);
    const into = this.db
      .prepare('SELECT project FROM team_projects WHERE id = ?')
      .get(target.id) as Row | undefined;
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
    for (const r of this.db
      .prepare('SELECT uid FROM items WHERE project = ? AND author IS NOT NULL')
      .all(String(row.project)) as Row[])
      this.items.applyRemote(String(r.uid), null, batch);
    // Notes you keep to your own computers stay kept; the rest are local again.
    this.db
      .prepare("UPDATE items SET share = 'local' WHERE project = ? AND private_to IS NULL")
      .run(String(row.project));
    for (const table of ['team_records', 'team_outbox'])
      this.db.prepare(`DELETE FROM ${table} WHERE team = ?`).run(team);
    this.db.prepare('DELETE FROM team_projects WHERE id = ?').run(team);
    this.options.emit('memory.changed', { op: 'team' });
  }
  private upsertUsers(users: Record<string, string>) {
    const statement = this.db.prepare(
      'INSERT INTO team_users(id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name',
    );
    for (const [id, name] of Object.entries(users)) statement.run(id, name);
  }

  // Outgoing: every change to a note in a team project is queued, then sent after a short delay.
  private changed(before: MemoryItem | null, after: MemoryItem | null) {
    const item = after ?? before;
    if (!item?.uid || item.author) {
      if (item?.uid && item.author) this.queueTeam(item, before, after);
      return;
    }
    // Your own computers: notes about you, notes kept from a team (and their removal there).
    // A new note goes at once; an edit waits a moment, so a burst of edits goes as one change.
    if (inMe(this, item) || (before && inMe(this, before))) queueMe(this, item, before ? 2000 : 0);
    if (item.kind !== 'project') return;
    if (!this.teamOf(item.project)) {
      if (after && !before && item.project) this.onUnjoined?.(item.project);
      return;
    }
    this.queueTeam(item, before, after);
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
    if (fresh && after)
      this.db
        .prepare("UPDATE items SET share = 'pending' WHERE id = ? AND share = 'local'")
        .run(after.id);
    this.queue(
      'note',
      String(item.uid),
      String(team.id),
      fresh ? this.options.publishMinutes() * 60_000 : 2000,
    );
  }
  queue(kind: string, uid: string, team: string, delay: number) {
    const shadow = this.db
      .prepare('SELECT data FROM team_records WHERE kind = ? AND uid = ? AND deleted = 0')
      .get(kind, uid) as Row | undefined;
    this.db
      .prepare(
        `INSERT INTO team_outbox(kind, uid, team, op, base, due) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, uid) DO UPDATE SET due = max(team_outbox.due, excluded.due)`,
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
  private suggest(item: MemoryItem, patch: Record<string, unknown>, cause: string) {
    const team = this.teamOf(item.project);
    if (!team || !item.uid) return;
    const text =
      patch.status === 'retired'
        ? `MyPi thinks this note is out of date (${cause}).`
        : patch.text
          ? `MyPi suggests: ${String(patch.text)}`
          : `MyPi suggests a change (${cause}).`;
    // The same suggestion once per note, not again with every daily run.
    const key = `${item.uid}|${text}`;
    const sent = getMeta<string[]>(this.db, SUGGESTED) ?? [];
    if (sent.includes(key)) return;
    this.comment(String(team.id), `note:${item.uid}`, text, { suggestion: { ...patch, cause } });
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
    data: Record<string, unknown>,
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
  /** A comment (or suggestion) on a note or run. */
  comment(team: string, on: string, text: string, extra: Record<string, unknown> = {}) {
    return this.put('comment', `c_${opId()}`, team, { on, text, ...extra });
  }
  /** Your vote on a team note (+1 useful, -1 not useful, 0 none). */
  vote(item: MemoryItem, value: number) {
    const team = this.teamOf(item.project);
    if (!team || !item.uid) return;
    this.put('vote', `${item.uid}:${this.me}`, String(team.id), { note: item.uid, value });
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
  private live(kind: string, uid: string) {
    return !!this.db
      .prepare(
        'SELECT 1 FROM team_records WHERE kind = ? AND uid = ? AND deleted = 0 AND version > 0',
      )
      .get(kind, uid);
  }
  /** The op to send for one queued record; null: nothing to send; undefined: wait a moment. */
  private buildOp(row: Row): PushOp | null | undefined {
    const kind = String(row.kind) as PushOp['kind'];
    const uid = String(row.uid);
    const shadow = this.db
      .prepare('SELECT * FROM team_records WHERE kind = ? AND uid = ?')
      .get(kind, uid) as Row | undefined;
    const target = this.db
      .prepare('SELECT remote, personal, workspace FROM team_projects WHERE id = ?')
      .get(String(row.team)) as Row | undefined;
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
    if (kind === 'note' && target?.remote === 'me:') return this.buildMeOp(row, base, shadow);
    // Your MyPi's page and rules (0.35): from their own table, never from the copy of the server's.
    if (kind === 'agent') return buildAgentOp(this, base, shadow);
    const old = shadow ? (JSON.parse(String(shadow.data)) as Record<string, unknown>) : null;
    const live = shadow && !shadow.deleted && Number(shadow.version) > 0;
    if (kind !== 'note') {
      // Local comments, votes and runs: send the whole record (the server keeps the author).
      if (!shadow) return live ? { ...base, deleted: true } : null;
      const { local: _local, madeFor, ...data } = old!;
      // A run that read all your notes (0.35), whose project is a team's by now: it does not go there.
      const its = `team:${String(target?.workspace ?? '')}`;
      if (kind === 'run' && !target?.personal && madeFor !== its) {
        if (!live)
          this.db.prepare("DELETE FROM team_records WHERE kind = 'run' AND uid = ?").run(uid);
        return null;
      }
      return shadow.deleted ? (live ? { ...base, deleted: true } : null) : { ...base, patch: data };
    }
    const found = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
    const item = found ? this.items.get(Number(found.id)) : undefined;
    const mine = !item?.author || item.author === this.me;
    if (!item)
      return live && String(shadow!.author) === this.me ? { ...base, deleted: true } : null;
    const workspace = target?.workspace == null ? null : String(target.workspace);
    const decision = shareCheck(
      item,
      target?.personal ? 'personal' : 'team',
      this.names(),
      !target?.personal && fromFullRun(this.db, item, workspace),
    );
    if (!item.author && item.share !== decision.share)
      this.db.prepare('UPDATE items SET share = ? WHERE id = ?').run(decision.share, item.id);
    // A note that looks personal goes to your own computers instead of the team.
    if (decision.keep && !item.author && this.features.has('me')) {
      this.db.prepare("UPDATE items SET private_to = 'me' WHERE id = ?").run(item.id);
      queueMe(this, { ...item, privateTo: 'me' });
    }
    if (decision.share !== 'shared')
      return live && mine
        ? {
            ...base,
            deleted: true,
            // Kept to your computers: older MyPi on your other computers can't bring it back.
            ...(this.features.has('me') && (decision.keep || item.privateTo === 'me')
              ? { patch: { kept: true } }
              : {}),
          }
        : null;
    const superseding = item.supersededBy
      ? ((
          this.db.prepare('SELECT uid FROM items WHERE id = ?').get(item.supersededBy) as
            | Row
            | undefined
        )?.uid ?? null)
      : null;
    // A correction travels with the note it replaces: send the new note first.
    if (superseding && !this.live('note', String(superseding))) {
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
    if (!Object.keys(patch).length) return null;
    const from = row.base ? (JSON.parse(String(row.base)) as Record<string, unknown>) : old;
    const before =
      live && from ? Object.fromEntries(Object.keys(patch).map((k) => [k, from[k] ?? null])) : null;
    // Sharing again a note you had kept to your own computers.
    const unkeep = !live && !!shadow && old?.kept === true;
    return { ...base, patch, before, ...(unkeep ? { unkeep: true } : {}) };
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
  /** The op for a note in your `me:` project (a note about you, or one kept from a team). */
  private buildMeOp(row: Row, base: Omit<PushOp, 'patch'>, shadow: Row | undefined) {
    const uid = String(row.uid);
    const old = shadow ? (JSON.parse(String(shadow.data)) as Record<string, unknown>) : null;
    const live = !!shadow && !shadow.deleted && Number(shadow.version) > 0;
    const found = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(unkeptUid(uid)) as
      | Row
      | undefined;
    const item = found ? this.items.get(Number(found.id)) : undefined;
    const data = meData(this, item);
    if (data === 'blocked' && item?.kind === 'profile')
      this.db.prepare("UPDATE items SET share = 'blocked' WHERE id = ?").run(item.id);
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
  async push() {
    if (this.pushing) return this.pushing;
    this.pushing = (async () => {
      const ops: PushOp[] = [];
      let bytes = 0;
      const due = () =>
        this.db
          .prepare('SELECT * FROM team_outbox WHERE due <= ? ORDER BY due LIMIT 200')
          .all(Date.now()) as Row[];
      for (const row of [...due(), ...due()]) {
        if (ops.some((o) => o.kind === row.kind && o.uid === row.uid)) continue;
        const op = this.buildOp(row);
        const key = [row.kind as string, row.uid as string] as const;
        if (op) {
          bytes += Buffer.byteLength(JSON.stringify(op));
          if (ops.length && bytes > PUSH_BYTES) break;
          ops.push(op);
        } else if (op === null)
          this.db.prepare('DELETE FROM team_outbox WHERE kind = ? AND uid = ?').run(...key);
      }
      if (!ops.length) return;
      let results: PushResult[];
      try {
        results = (await this.api!.post<{ results: PushResult[] }>('push', { ops })).results;
      } catch (error) {
        for (const op of ops)
          this.db
            .prepare(
              'UPDATE team_outbox SET attempts = attempts + 1, due = ? + min(3600000, 2000 * (1 << min(attempts, 10))), error = ? WHERE kind = ? AND uid = ?',
            )
            .run(Date.now(), errorMessage(error), op.kind, op.uid);
        throw error;
      }
      let moved = false;
      transaction(this.db, () => {
        for (const [i, result] of results.entries()) {
          const op = ops[i]!;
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
            if (!result.ok && /secret/.test(result.error ?? ''))
              this.db
                .prepare("UPDATE items SET share = 'blocked' WHERE uid = ? AND kind = 'profile'")
                .run(op.uid);
            else if (result.ok)
              this.db
                .prepare(
                  "UPDATE items SET share = CASE WHEN ? THEN 'local' ELSE 'shared' END WHERE uid = ? AND kind = 'profile' AND author IS NULL",
                )
                .run(Number(!!op.deleted), op.uid);
            if (!result.ok) this.options.log(`team: note ${op.uid} not synced: ${result.error}`);
            continue;
          }
          if (!result.ok) {
            this.options.log(`team: ${op.kind} ${op.uid} not shared: ${result.error}`);
            if (op.kind === 'note' && /secret/.test(result.error ?? ''))
              this.db
                .prepare("UPDATE items SET share = 'blocked' WHERE uid = ? AND author IS NULL")
                .run(op.uid);
            continue;
          }
          if (op.kind === 'note')
            this.db
              .prepare(
                "UPDATE items SET share = CASE WHEN ? THEN 'private' ELSE 'shared' END WHERE uid = ? AND author IS NULL AND share IN ('pending','shared','local')",
              )
              .run(Number(!!op.deleted), op.uid);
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
      if (moved) setTimeout(() => void this.sync().catch(() => {}), 500).unref?.();
    })().finally(() => (this.pushing = null));
    return this.pushing;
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
          for (const p of listed) if (!p.mergedInto) this.addProject(p);
          // Merged on the server (0.25): follow it, never add it back.
          for (const p of listed)
            if (p.mergedInto) this.followMerge(p, [...listed, ...this.allProjects()]);
          const batch = newBatch('team');
          for (const record of result.records) notes += this.apply(record, batch);
          for (const [team, cursor] of Object.entries(result.cursors))
            this.db
              .prepare('UPDATE team_projects SET cursor = max(cursor, ?) WHERE id = ?')
              .run(cursor, team);
          for (const team of result.removed) this.removeProject(team);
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
      if (complete) this.resendAfterRestore();
      if (brought) for (const after of this.pulled) after();
    })().finally(() => (this.pulling = null));
    return this.pulling;
  }
  /**
   * Whether the server's data epoch changed since the last pull: the server was restored from a
   * copy. Then everything is pulled again (cursors back to 0), and what this computer knew of the
   * server's records counts for nothing until the server sends it again (versions back to 0).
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
      this.db.exec('UPDATE team_records SET version = 0');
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
      const mine = this.db
        .prepare(
          "SELECT kind, uid, team FROM team_records WHERE kind != 'note' AND author = ? AND deleted = 0 AND version = 0",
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
  /** @internal */
  saveRecord(r: TeamRecord) {
    this.db
      .prepare(
        `INSERT INTO team_records(kind, uid, team, author, updated_by, version, deleted, data, seq, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, uid) DO UPDATE SET author = excluded.author, updated_by = excluded.updated_by,
           version = excluded.version, deleted = excluded.deleted, data = excluded.data, seq = excluded.seq,
           updated = excluded.updated, team = excluded.team WHERE excluded.version >= team_records.version`,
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
      );
  }
  /** Apply one record from the server; returns 1 when a note changed here. */
  private apply(r: TeamRecord, batch: string): number {
    if (meRow(this)?.id === r.project) {
      this.saveRecord(r);
      return applyMe(this, r, batch);
    }
    return applyRecord(this, r, batch);
  }
}
