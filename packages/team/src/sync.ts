import { createHash, randomBytes } from 'node:crypto';
import {
  keptOf,
  mergeProjects,
  newBatch,
  rightNow,
  sameProject,
  setTeamSince,
  teamName,
  teamSince,
  transaction,
  type Kept,
  type Memory,
  type Noted,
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
  NOT_READ,
  serverText,
  setMeta,
  sha256,
  keptUid,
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
  type ResearchSnapshot,
} from '@mypi/shared';
import { passesByItself, TeamApi, TeamError } from './api.js';
import { loadToken, readLink, type TeamLink } from './credentials.js';
import { applyRecord, noteIn, takeChange, WAS, type Known } from './apply.js';
import { agesOf, cameBack, mergedThere } from './came-back.js';
import { resultsAgain } from './runs.js';
import { sweep } from './workspaces.js';
import {
  comes,
  isOff,
  isUntold,
  leaveMe,
  saidSoFar,
  settle,
  staysOff,
  wasOff,
  wasRead,
} from './switched-off.js';
import { forgetTopics, sendTopics, topicsFor } from './topics.js';
import { forgetUse, shareUse, useFor } from './note-use.js';
import { liveChannel } from './live.js';
import { applyAgent, buildAgentOp, clockOf, keepTeams, noteRefused, sweepAgent } from './agent.js';
import {
  buildExpertOp,
  expertClockAhead,
  expertPushed,
  loadExperts,
  sweepExperts,
} from './experts-sync.js';
import type { Files } from './files.js';
import type { Goals } from './goals.js';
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
/** Your notes of a private copy of a project that a team has: which of them the team has shows the next pull. */
const REST = 'team.rest';
/** Your notes in a project that a team has since now, by a record from your own workspace: they may have stayed out. */
const UNSURE = 'team.unsure';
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
  copied,
  hasCopy,
  inMe,
  ME_UNSENT,
  meData,
  meOn,
  meRow,
  meUid,
  openCopies,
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
/**
 * The id of a change is for what it says: the server answers the same id with its first answer, and does nothing. So a
 * change that goes again as it was, because no answer came, keeps the id. When it says something else by then, it gets a
 * new one (0.35.9). How old a note is (`ages`) grows by itself, and says nothing new.
 */
function idFor(op: PushOp): string {
  const { opId: last, ages: _ages, ...says } = op;
  const mark = createHash('sha256').update(JSON.stringify(says)).digest('base64url').slice(0, 16);
  return last.endsWith(`_${mark}`) ? last : `${opId()}_${mark}`;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Other words that a record of a note has beside its own: two computers changed it at once. */
const wordsBeside = (data: Record<string, unknown>) => {
  const beside = (data.conflict ?? null) as { field?: string; value?: unknown } | null;
  return beside?.field === 'text' ? beside : null;
};
/** What waits is that the server forgets what a note said last that stayed behind (0.35.7). */
const LAST_STATE = { left: true };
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

const ROW = 'uid, team, author, updated_by, version, seq, created, updated';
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
  /** Whether the person who is signed in is in a team, as the server said last. */
  get inATeam(): boolean {
    return this.workspaces.some((one) => !one.personal);
  }
  /** What the server offers (InfoResponse.features): `keys`, `me`, `handbook` from 0.20. */
  features = new Set<string>();
  private infoRead = false;
  /** Set by cloud.ts: a note was added in a project that does not sync yet. */
  onUnjoined: ((project: string) => void) | undefined;
  /** A private project is on the server under a name that it had here before (0.35.8). */
  onRenamed: ((project: string) => void) | undefined;
  /** Projects that were turned on again on another computer, or here while the server did not answer (0.35.8). */
  readonly turnedOn = new Set<string>();
  /** They join again, once it is known that this computer syncs at all. */
  joinAgain() {
    if (this.state !== 'ok' || !this.onUnjoined) return;
    const ids = [...this.turnedOn];
    this.turnedOn.clear();
    for (const id of ids) if (!this.teamOf(id) && !isOff(this, { id })) this.onUnjoined(id);
  }
  /** The projects that the server listed last (0.35.8). */
  listed: readonly TeamProjectInfo[] = [];
  /**
   * Of these, the ones that are read although they are off here: they are about to go from the server. True where another
   * one has its place here (`placeOf`).
   */
  private readonly reading = new Map<string, boolean>();
  private readAll = false;
  /** The projects here that a team had until this look at the server. */
  private untilNow = new Set<string>();
  /**
   * All that the server has of these projects, and in `me:`, is read, and then they go from there (0.35.8): a note from the
   * browser, or of a computer that is gone, may be nowhere else. Meanwhile nothing is sent of them. Those that did not sync
   * here do not after this either, whatever becomes of it.
   */
  async readFirst<T>(projects: readonly TeamProjectInfo[], then: () => Promise<T>): Promise<T> {
    const here = new Set(this.allProjects().map((p) => p.id));
    for (const p of projects) this.reading.set(p.id, false);
    try {
      for (const p of projects)
        if (!this.addProject(p) && !this.addInstead(p))
          throw new TeamError(409, `${p.name} could not be read before it goes.`);
      // One that runs already does not know of these.
      await this.pulling?.catch(() => {});
      for (let left = 5; ; left--) {
        do await this.pull();
        while (!this.readAll);
        try {
          return await then();
        } catch (error) {
          // Something new came in between. The server deletes nothing that this computer has not read.
          if (!left || !(error instanceof TeamError) || error.code !== NOT_READ) throw error;
        }
      }
    } finally {
      for (const p of projects) {
        const named = localProjectId(p.remote);
        if (!here.has(p.id)) this.removeProject(p.id);
        // What was read under a name from before belongs to the project that it is now.
        if (this.reading.get(p.id))
          this.db
            .prepare('UPDATE items SET project = ? WHERE project = ? AND author IS NULL')
            .run(sameProject(this.db, named), named);
        this.reading.delete(p.id);
      }
    }
  }
  /** A project that is read before it goes, where another one has its place here: that is gone, or both are listed. */
  private addInstead(p: TeamProjectInfo): boolean {
    const other = this.teamOf(this.placeOf(p, localProjectId(p.remote)));
    if (other && !this.listed.some((q) => q.id === other.id)) this.removeProject(String(other.id));
    else this.reading.set(p.id, true);
    return this.addProject(p);
  }
  /** Up to where this computer has read what is about to go: these projects, and `me:`. */
  readTo(): Record<string, number> {
    const rows = this.db.prepare('SELECT id, remote, cursor FROM team_projects').all() as Row[];
    return Object.fromEntries(
      rows
        .filter((row) => row.remote === 'me:' || this.reading.has(String(row.id)))
        .map((row) => [String(row.id), Number(row.cursor)]),
    );
  }
  /** Set by cloud.ts: a sync went through (refresh, pull and push). */
  onSynced: (() => void) | undefined;
  /** Set by evidence.ts: the server says a card of this person changed (0.33, live `evidence`). */
  onEvidence: ((data: Record<string, unknown>) => void) | undefined;
  /** Threads with teammates (0.35), once the background service has set them up. */
  threads: Threads | undefined;
  /** A team's board on this computer (0.36). Set by the plugin. */
  goals: Goals | undefined;
  /** Whether what a run says goes to the team that has its project (runs.ts). */
  sharesRun: ((task: ResearchSnapshot['task']) => boolean) | undefined;
  /** Whether anything of a run may go to a team: `team-share-runs` (runs.ts). */
  tellsRuns: (() => boolean) | undefined;
  /** Names of files for the heads-up (0.36). Set by the plugin. */
  files: Files | undefined;
  /** Set by threads.ts: a thread with a teammate changed (0.35, live `thread`). */
  onThread: ((data: Record<string, unknown>) => void) | undefined;
  /** 0.36: a goal of a project you read changed (goals.ts). The event says which, and nothing of it. */
  onGoal: ((data: Record<string, unknown>) => void) | undefined;
  /** 0.36: teammates' agents changed files in a project (heads-up). */
  onFiles: ((data: Record<string, unknown>) => void) | undefined;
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
  /** The first look at the server since the start (`refresh`), or that there is none to be had. */
  private hasLooked = () => {};
  private looked: Promise<void> = new Promise((resolve) => (this.hasLooked = resolve));
  /** The looks that were asked for, in their order, and the newest one that is over. */
  private asked = 0;
  looks = 0;
  /**
   * What the server has now: somebody is about to say something of a project (0.35.8). When the service has just started,
   * this waits for its first look. Not for long: without an answer it counts here, and the server hears later. Returns
   * whether there was one.
   */
  async lookNow(ms = 8000): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
    // One that is on its way may be from before what another computer just said.
    const { asked } = this;
    const look = async () => {
      await this.signInRead(ms);
      await this.looked;
      if (this.api && this.looks <= asked) await this.refresh();
    };
    await Promise.race([look().catch(() => {}), enough]);
    clearTimeout(timer);
    return this.looks > asked;
  }
  async start() {
    try {
      await this.begin();
    } finally {
      this.signInKnown = true;
      this.hasRead();
      if (!this.api) this.hasLooked();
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
    this.items.onReworded = (next) => this.reworded(next);
    this.items.onSuggest = (item, patch) => this.suggest(item, patch);
    this.abort = new AbortController();
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref?.();
    this.ready = this.sync()
      .catch(() => {})
      .finally(() => this.hasLooked());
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
    this.items.onReworded = undefined;
    this.items.onSuggest = undefined;
    this.api = null;
    this.state = 'off';
  }
  async reload() {
    this.signInKnown = false;
    this.read = new Promise((resolve) => (this.hasRead = resolve));
    this.looked = new Promise((resolve) => (this.hasLooked = resolve));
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
    // What it can do may change on a day it named (experts, 0.39), without a new start: learn it here too.
    if (info?.features && info.features.join() !== [...this.features].join()) {
      this.features = new Set(info.features);
      setMeta(this.db, 'team.features', [...this.features]);
      setMeta(this.db, 'team.featuresOf', this.link.server);
    }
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
      // Your experts on all your computers (0.39): all of them once, then each change with the pull.
      await loadExperts(this);
      // Notes that came into a project of your private workspace after it joined (a folder you
      // linked, a second copy of a repository): they go now. A team's project only takes notes
      // from before you joined through `mypi team share` (`goes`).
      for (const p of this.allProjects())
        if (p.personal && !/^(me|handbook):/.test(p.remote)) sweep(this, p.id);
      this.sweepTeams();
      sweepMe(this);
      sweepAgent(this);
      sweepExperts(this);
      this.sweepPaths();
      this.sweepBeside();
      this.sweepStatus();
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
    this.joinAgain();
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
  /** Whether it is a project of your private workspace, by its id there. */
  isPrivate = (team: string) =>
    !!this.db.prepare('SELECT 1 FROM team_projects WHERE id = ? AND personal = 1').get(team);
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
    let asked = 0;
    let mine = 0;
    const look = async (): Promise<MeResponse> => {
      asked = saidSoFar(this);
      mine = ++this.asked;
      const answer = await this.api!.get<MeResponse>(mePath);
      // `mypi cloud on` or `off` was said here meanwhile: that answer may be from before it.
      if (saidSoFar(this) !== asked) return look();
      if (this.looks < mine) this.listed = answer.projects.filter((p): p is TeamProjectInfo => !!p);
      return answer;
    };
    let me = await look();
    // One that was asked for later was faster: this one is old.
    if (this.looks > mine) return;
    // `mypi cloud off` before anything else: what was said on this computer, and on the others (0.35.8).
    if (await settle(this, me)) me = await look();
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
      if (missing.length) me = await look();
    }
    while (saidSoFar(this) !== asked) me = await look();
    if (this.looks > mine) return;
    this.workspaces = me.teams ?? [];
    keepTeams(this);
    // Who you are on the server, for recall to find hand-offs to you (0.26).
    if (getMeta<string>(this.db, 'team.me') !== me.user.id) setMeta(this.db, 'team.me', me.user.id);
    this.upsertUsers({ [me.user.id]: me.user.name });
    const listed = this.listed.filter((p) => !isUntold(this, p));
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
      // Your notes from the private copy stay on your computers (kept from the team) before it goes. Not
      // before this computer has seen which of them the team has already (`keepRest`).
      if (this.features.has('me')) this.restOf(extra.id);
      await this.api!.request('DELETE', `projects/${extra.id}`).catch(() => {});
    }
    transaction(this.db, () => {
      // Merged on another computer (0.25): not removed here, but followed below.
      const keep = new Set([...projects, ...merged].map((p) => p.id));
      const teams = this.allProjects()
        .filter((p) => !p.personal)
        .map((p) => ({ project: p.project, since: teamSince(this.db, p.project) }));
      this.untilNow = new Set(teams.map(({ project }) => project));
      for (const p of this.allProjects()) if (!keep.has(p.id)) this.removeProject(p.id);
      this.addProjects(projects, merged, projects);
      this.untilNow.clear();
      // The same team made its project anew: for your notes nothing has changed by that. Another team, which has this
      // repository too, is not the one that you shared them with.
      for (const { project, since } of teams) {
        const now = this.teamOf(project);
        const same = now?.personal === 0 && since?.team === teamName(this.db, now.workspace);
        if (since && same) setTeamSince(this.db, project, since);
      }
    });
    await leaveMe(this);
    Object.assign(me, { projects });
    this.looks = Math.max(this.looks, mine);
    this.hasLooked();
    this.joinAgain();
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
  /**
   * It is there, and off as far as this computer knows (0.35.8). Somebody turned it on again, or brought it under a name of
   * its own: a pull carries no words, so the next look at the server says which.
   */
  private unclear(p: TeamProjectInfo) {
    if (!p.personal || p.mergedInto || keyKind(p.remote) === 'me') return false;
    if (this.db.prepare('SELECT 1 FROM team_projects WHERE id = ?').get(p.id)) return false;
    return isOff(this, { id: sameProject(this.db, localProjectId(p.remote)) });
  }
  /**
   * Which project here is one of the server's. A private one may have got another name on this computer while it was off,
   * which the server has not heard of yet (0.35.8). `alone`: the server has one of that name as well. This computer syncs
   * with that one, and reads the other before it goes.
   */
  private placeOf(p: TeamProjectInfo, named: string, alone = false): string {
    if (!p.personal || alone) return named;
    const here = sameProject(this.db, named);
    return here !== named && (wasOff(this, named) || wasOff(this, here)) ? here : named;
  }
  /** False: this repository has another project here, which `refresh` has to look at first. */
  addProject(p: TeamProjectInfo): boolean {
    const before = this.db
      .prepare('SELECT project, personal FROM team_projects WHERE id = ?')
      .get(p.id) as Row | undefined;
    const named = localProjectId(p.remote);
    const project = this.placeOf(p, named, this.reading.get(p.id));
    // Another project of the server has this repository here. `refresh` says which one it is: a team's
    // before your private one, and none that is gone.
    const other = this.db
      .prepare('SELECT id, remote, personal FROM team_projects WHERE project = ? AND id != ?')
      .get(project, p.id) as Row | undefined;
    if (other) {
      // That one stands here for want of this one, by a name that it had before (`placeOf`).
      const instead = !!other.personal && localProjectId(String(other.remote)) !== project;
      if (!p.personal || project !== named || !instead) return false;
      this.removeProject(String(other.id));
    }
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
    if (!before && !this.reading.has(p.id)) {
      // You had it switched off, and a team has it now, or another computer of yours. Not where a team had it all the
      // while, and made its project anew.
      if (p.personal || !this.untilNow.has(project)) comes(this, project, p);
      if (project !== named) this.onRenamed?.(project);
    }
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
      const since = teamSince(this.db, old);
      if (since && !p.personal) setTeamSince(this.db, project, since);
      setTeamSince(this.db, old, null);
      try {
        mergeProjects(this.db, old, project, 'key changed on another computer');
      } catch (error) {
        this.options.log(`team: could not move ${old} to ${project}: ${errorMessage(error)}`);
      }
    }
    if (!p.personal && (!before || before.personal)) this.nowATeams(project);
    return true;
  }
  /**
   * A team has this project from now on, as far as this computer knows (0.35.7). A note that it does not have yet was
   * never meant for it: what waited here was on its way to your own workspace.
   */
  private nowATeams(project: string) {
    const team = this.teamOf(project);
    setTeamSince(this.db, project, rightNow(this.db, teamName(this.db, team?.workspace)));
    // What it was in your own workspace, once, is nothing to a team.
    this.db
      .prepare(
        `DELETE FROM team_records WHERE kind = '${WAS}' AND uid IN (SELECT uid FROM items WHERE project = ?)`,
      )
      .run(project);
    this.notForATeam(project, String(team?.id));
  }
  /** What waited here for your own workspace waits for you to share it. */
  private notForATeam(project: string, team: string) {
    const unsure: string[] = [];
    for (const id of this.openNotes(project)) {
      const item = this.items.require(id);
      // The record this computer has of it is from your own workspace. Whether it went along, the next pull says.
      if (this.teamHas(item.uid!, team)) {
        unsure.push(item.uid!);
        continue;
      }
      this.waitsForYou(id, item.uid!);
    }
    if (unsure.length) setMeta(this.db, UNSURE, [...new Set([...this.unsure(), ...unsure])]);
  }
  private unsure = () => getMeta<string[]>(this.db, UNSURE) ?? [];
  /**
   * The project of this note went from your own workspace to a team, and the note did not go along: another computer
   * of yours kept it out of the list, or had put it out of use. Then it waits here too, whatever was changed of it
   * here meanwhile. False: this is no such note. @internal
   */
  leftBehind(item: MemoryItem): boolean {
    const uid = String(item.uid);
    if (!this.unsure().includes(uid)) return false;
    const said = this.items.said(item.id);
    const since = this.since(item)?.entry ?? 0;
    if (said?.how === 'open' && !said.undone && (said.at ?? 0) > since) return false;
    if (this.items.lastNoted('listed', item) > since) return false;
    this.waitsForYou(item.id, uid);
    return true;
  }
  /** All of the project was read: what a team does not have of those notes by now, it does not get by itself. */
  private wentAlong() {
    const uids = this.unsure();
    for (const uid of uids) {
      const item = this.itemOf(uid);
      const team = item && !item.author && !keptOf(item) ? this.teamOf(item.project) : null;
      if (!item || !team || team.personal) continue;
      if (this.teamHas(uid, team.id)) this.wordsWait(item);
      else this.leftBehind(item);
    }
    // One that you forgot meanwhile may come back by an undo.
    const gone = uids.filter((uid) => !this.itemOf(uid)).slice(-2000);
    if (gone.length < uids.length) setMeta(this.db, UNSURE, gone);
  }
  /**
   * The note went along, and here it had other words by then, which were not sent and on no list. It says what the team read,
   * as everywhere. The others are a note of their own that waits.
   */
  private wordsWait(item: MemoryItem) {
    const { data } = this.known('note', item.uid!)!;
    const note = noteIn(this, { data, created: item.created }, item.project, null);
    if (!this.waiting('note', item.uid!) || forTeam(item.text) === note.text) return;
    const batch = newBatch('team');
    let { status, supersededBy } = item;
    if (status === 'active' || status === 'pinned') {
      const uid = `n_${sha256(`${item.uid} ${item.text}`).slice(0, 16)}`;
      const { text, type } = item;
      supersededBy = this.items.applyRemote(uid, { ...note, text, type, status }, batch)!;
      this.waitsForYou(supersededBy, uid);
      this.drop('note', item.uid!);
      status = 'superseded';
    }
    this.items.applyRemote(item.uid!, { ...note, status, supersededBy }, batch);
  }
  /**
   * It goes to no team before you share it (`goes`): nothing of it is on its way. What was, and looks personal, goes to
   * your own computers all the same (`me:`).
   */
  private waitsForYou(id: number, uid: string) {
    const item = this.items.get(id);
    this.items.mark(id, 'local');
    this.drop('note', uid);
    const waited = item?.share === 'pending' || item?.share === 'shared';
    if (item && waited && this.mayGo(item).keep) this.keepPersonal(id);
  }
  /** A team has this note of yours, or had it when its server went back to an older copy. */
  private teamHas(uid: string, team: unknown) {
    const at = this.known('note', uid);
    return !!at && at.team === String(team) && !at.deleted && at.version !== 0;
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
    if (!row) return target && this.followName(from, target);
    // The project it went into is gone too (deleted, or you left it): as if removed.
    if (!target) return this.removeProject(from.id);
    const into = known.get(target.id) as Row | undefined;
    if (row.personal && !into?.personal) this.unread(target.id);
    const local = String(row.project);
    const there = into ? String(into.project) : localProjectId(target.remote);
    for (const table of ['team_records', 'team_outbox'])
      this.db.prepare(`UPDATE ${table} SET team = ? WHERE team = ?`).run(target.id, from.id);
    // What waited here was on its way to your own workspace, not to the team that has it now.
    if (row.personal && into && !into.personal) this.notForATeam(local, target.id);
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
  /**
   * A project that was off here came back at another computer under another name, and went into that one (0.35.8,
   * `namesFollow`). This computer never synced it since. It is that project here as well.
   */
  private followName(from: TeamProjectInfo, target: { id: string; remote: string }) {
    const local = localProjectId(from.remote);
    if (!from.personal || !wasOff(this, local) || !this.isPrivate(target.id)) return;
    const there = String(
      (this.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(target.id) as Row)
        .project,
    );
    const here = this.db.prepare('SELECT merged_into FROM projects WHERE id = ?').get(local);
    if (!here || (here as Row).merged_into || local === there || this.teamOf(local)) return;
    try {
      mergeProjects(this.db, local, there, 'merged on the server');
      sweep(this, target.id);
    } catch (error) {
      this.options.log(`team: could not merge ${local} into ${there}: ${errorMessage(error)}`);
    }
    this.options.emit('memory.changed', { op: 'team' });
  }
  /** After leaving or removal: teammates' notes go, your own stay here as personal notes. */
  /** @internal */
  removeProject(team: string) {
    const row = this.db
      .prepare('SELECT project, personal FROM team_projects WHERE id = ?')
      .get(team) as Row | undefined;
    if (!row) return;
    forgetTopics(this, team);
    const batch = newBatch('team-leave');
    const theirs = this.db
      .prepare('SELECT id, uid FROM items WHERE project = ? AND author IS NOT NULL')
      .all(String(row.project)) as Row[];
    for (const r of theirs) this.items.applyRemote(String(r.uid), null, batch);
    this.items.forgetWords(theirs.map((r) => Number(r.id)));
    // Notes you keep stay kept; the rest are local again. When the project is back, by a team that makes it anew or
    // since you are in it again, those that it had wait for your word (0.35.7).
    for (const note of this.openNotes(String(row.project))) {
      if (!row.personal && this.teamHas(String(this.items.require(note).uid), team))
        this.items.noted('left', note);
      this.items.mark(note, 'local');
    }
    // A private one may come back: what was known of your notes says then what changed since (0.35.8).
    if (row.personal) {
      const known = this.db
        .prepare(
          "SELECT uid FROM team_records WHERE team = ? AND kind = 'note' AND author = ? AND deleted = 0 AND version > 0",
        )
        .all(team, this.me) as Row[];
      this.fromBefore(known.map((one) => String(one.uid)));
      // So does the result of a run, which may be from a computer that is gone.
      this.db
        .prepare(
          `INSERT OR REPLACE INTO team_records(kind, deleted, data, ${ROW})
           SELECT '${WAS}', 1, json_set(data, '$.place', ?), ${ROW} FROM team_records
           WHERE team = ? AND kind = 'run' AND author = ? AND deleted = 0 AND version > 0`,
        )
        .run(String(row.project), team, this.me);
    }
    this.db.prepare('DELETE FROM team_records WHERE team = ? AND kind != ?').run(team, WAS);
    this.db.prepare('DELETE FROM team_outbox WHERE team = ?').run(team);
    this.db.prepare('DELETE FROM team_projects WHERE id = ?').run(team);
    setTeamSince(this.db, String(row.project), null);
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
  /** Your notes of a private copy that goes, since a team has the project too. */
  private restOf(copy: string) {
    const row = this.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(copy) as
      | Row
      | undefined;
    if (!row) return;
    const uids = this.openNotes(String(row.project)).map((id) => this.items.require(id).uid!);
    setMeta(this.db, REST, [...new Set([...(getMeta<string[]>(this.db, REST) ?? []), ...uids])]);
  }
  /** Those that the team does not have are kept to your computers: no team was ever to have them. */
  private keepRest() {
    const uids = getMeta<string[]>(this.db, REST);
    if (!uids?.length) return;
    const batch = newBatch('kept');
    for (const uid of uids) {
      const item = this.itemOf(uid);
      const team = item && !item.author && !keptOf(item) ? this.teamOf(item.project) : null;
      if (item && !(team && !team.personal && this.teamHas(uid, team.id)))
        this.items.keep(item.id, 'me', { by: 'sync', line: false, batch });
    }
    setMeta(this.db, REST, []);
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
    // Or it is open again, and its copy there is all that they have of it.
    else if (this.live('note', keptUid(item.uid))) queueMe(this, item);
    if (!after) this.remember(item.uid, keptOf(item) ? 'kept' : 'open');
    else if (!before) this.remember(item.uid, null);
    if (!after || !before) {
      const next = !after && item.supersededBy ? this.items.get(item.supersededBy)?.uid : null;
      this.went(item.uid, next ?? null);
    }
    if (item.kind !== 'project') return;
    const at = this.known('note', item.uid);
    if (!before && after && at?.deleted && this.leftBehind(after)) return;
    // Forgotten after it stayed behind: the server has what it said last, for your other computers (0.35.7).
    if (!after && at?.deleted && at.version > 0 && this.features.has('left-behind'))
      if (this.teamOf(item.project)?.id === at.team) {
        this.queue('note', item.uid, at.team, 0);
        return this.rebase('note', item.uid, LAST_STATE);
      }
    // You kept it here: until a record says so, no other computer can know.
    if (before && after && !keptOf(before) !== !keptOf(after))
      this.tell(item.uid, !!keptOf(after) && !heard);
    // Kept another way: an expert that rests on it leaves your other computers at once, not with the next full sync (0.39).
    if (before && after && keptOf(before) !== keptOf(after)) {
      if (!heard && item.kind === 'project')
        try {
          sweepExperts(this);
        } catch (error) {
          this.options.log(`team: experts not looked at: ${errorMessage(error)}`);
        }
    }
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
    const uid = String(item.uid);
    let fresh = !before && !item.author;
    // Your private workspace takes them all (the sweep sends the earlier ones). A team that does not have a note of
    // yours gets it only when it may go there: a new one, by default, or one you shared.
    if (!team.personal && !item.author && !this.teamHas(uid, team.id)) {
      if (!after || !this.goes(item)) return this.waitsForYou(item.id, uid);
      // Its time to be kept back begins now, unless you said yourself that they may have it.
      const said = this.items.said(item.id);
      fresh = !this.waiting('note', uid) && !(said?.how === 'open' && !said.undone);
    }
    if (fresh && after && ['local', 'blocked'].includes(after.share ?? 'local'))
      this.items.mark(after.id, 'pending');
    this.queue('note', uid, String(team.id), fresh ? this.options.publishMinutes() * 60_000 : 2000);
    // You shared it yourself while it waited: the time to keep it private is over (0.35.1).
    if (before?.share === 'pending' && after?.share === 'shared') this.goesNow(uid);
  }
  private since = (item: MemoryItem) => teamSince(this.db, String(item.project));
  /**
   * With each sync: a note that a server has in use, and that is out of use here (0.35.7). It was replaced by one that went
   * only later, or nobody could tell the server.
   */
  private sweepStatus() {
    const rows = this.db
      .prepare(
        `SELECT r.uid, r.team FROM items i JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid
           AND r.deleted = 0 AND r.version > 0
         JOIN team_projects p ON p.id = r.team AND p.project = i.project
         WHERE i.status NOT IN ('active', 'pinned') AND i.private_to IS NULL AND i.share != 'private'
           AND json_extract(r.data, '$.status') IN ('active', 'pinned')
           AND NOT EXISTS (SELECT 1 FROM team_outbox o WHERE o.kind = 'note' AND o.uid = r.uid)`,
      )
      .all() as Row[];
    for (const row of rows) this.queue('note', String(row.uid), String(row.team), 0);
  }
  /**
   * With each sync: a note of yours that may go to the team, is not there and not on its way (0.35.7). It was written
   * or shared while this computer was signed out, or changed by a way that told nobody. Only one with an entry of the
   * journal since the team has the project can be such a note (`goes`).
   */
  private sweepTeams() {
    for (const p of this.allProjects().filter((one) => !one.personal)) {
      const rows = this.db
        .prepare(
          `SELECT id FROM items i WHERE project = ? AND kind = 'project' AND author IS NULL
             AND private_to IS NULL AND share NOT IN ('private', 'blocked') AND status IN ('active', 'pinned')
             AND EXISTS (SELECT 1 FROM journal WHERE item = i.id AND id > ?
               AND op NOT IN ('topic', 'feedback', 'hide'))
             AND NOT EXISTS (SELECT 1 FROM team_outbox WHERE kind = 'note' AND uid = i.uid)`,
        )
        .all(p.project, teamSince(this.db, p.project)?.entry ?? 0) as Row[];
      for (const { id } of rows) {
        const item = this.items.require(Number(id));
        if (!this.teamHas(String(item.uid), p.id) && this.goes(item))
          this.queueTeam(item, item, item);
      }
    }
  }
  /**
   * Whether a note of yours may go to the team that has its project, and does not have the note (0.35.7). You shared
   * it since the team has the project, by itself or on the list of `mypi team share`. Or it was written there since:
   * new notes are shared by default. Or it is new words of such a note. Everything else waits for the list: what is
   * from before, whatever was said of it then, and what came with a folder that became the team's repository. The
   * answer comes from what is written down of the note, whatever happened in between: an undo, a sign-out, another
   * project. One that is out of use stays here in any case: a team needs no history of what it never had.
   */
  private goes(item: MemoryItem): boolean {
    const team = this.teamOf(item.project);
    if (item.author || (team && this.teamHas(String(item.uid), team.id))) return true;
    return ['active', 'pinned'].includes(item.status) && this.maySee(item);
  }
  /** The same, whether the note is in use or was replaced since. */
  private maySee = (item: MemoryItem): boolean => this.allowed(item) === true;
  /**
   * What is written down of a note, for whether the team may have it. False: you took back that you shared it, or it had
   * to wait for you from the start; so do new words of it. Null: nothing says that the team may. `then`: asked for new
   * words of it, as they were written (`at` in the journal, `on` by the clock). What was said of the first words only later
   * is no word about those. `there`: that the team has it counts too.
   */
  private allowed(
    item: MemoryItem,
    then: { at: number; on: number; share: OpenState | null } | null = null,
    seen: readonly number[] = [],
    there = true,
  ): boolean | null {
    const team = this.teamOf(item.project);
    const { at, entry: since } = this.since(item) ?? { at: Infinity, entry: Infinity };
    const said = this.items.said(item.id, then?.at);
    // Said of these words, and in this project: in a folder that became the repository later, it was no word for this
    // team.
    const word = (entry: number) => entry > since && this.items.isAbout(item, entry);
    const noted = (what: Noted) => this.items.lastNoted(what, item, then?.at);
    const open = said?.how === 'open' && !said.undone;
    if (open && said.shared?.project === item.project && word(said.at ?? 0)) return true;
    if (word(noted('listed'))) return true;
    // It is as it was before you said so: not shared, or one that you keep.
    if (said?.undone && said.unshared && (said.how !== 'open' || (said.was ?? 'local') === 'local'))
      return false;
    // New words from before the team had the project, on a computer that had not sent them: they were on no list. But an
    // older MyPi wrote nothing down as the team came (`firstLook`): then the clock says which these are.
    if (then && then.at <= since && then.on < at) return null;
    const has = there && !!team && this.teamHas(String(item.uid), team.id);
    if (has && (!then || then.at <= since)) return true;
    const born = this.items.born(item.id);
    if (born?.waits) return false;
    const passed = word(noted('passed'));
    // New words of a note may go when that one may. What they are themselves says nothing. Not those that you wrote while
    // you were out of that team, nor when the first words were put back since: then they are two notes.
    const first = this.items.rewordingOf(item.id);
    if (first) {
      const was = seen.includes(first.id) ? undefined : this.items.lastSeen(first.id);
      // Another project that it was in then says nothing: that may have been yours alone.
      const share = first.project === item.project ? first.share : null;
      const asked = { at: born?.entry ?? 0, on: born?.at ?? 0, share };
      // Asked for this team, wherever the first one is by now: your private workspace may have it again, and says nothing.
      const { project } = item;
      const here =
        was && (was.project === project ? was : { ...was, project, share: 'local' as const });
      const may = here ? this.allowed(here, asked, [...seen, item.id]) : null;
      if (may === false || passed) return may !== false;
      const left = here ? this.items.lastNoted('left', here) : 0;
      const outside = !born || (born.entry <= since && left > 0 && born.entry > left);
      const stands =
        was?.supersededBy === item.id || (!!was && this.items.replaces(item.id, was.id));
      return outside || !stands ? null : may;
    }
    if (passed) return true;
    // It was on its way, or with the team, before you forgot it and brought it back. That you shared it with other words,
    // or in another project, says nothing of this; but the team had it as new words were written, when it has it still.
    const state = then && then.at > since ? then.share : item.share;
    if ((!open || (!!then && has)) && (state === 'pending' || state === 'shared')) return true;
    // The team had it, and you took it back: only your word brings it there again.
    const last = this.known('note', String(item.uid));
    if (last?.deleted && last.team === String(team?.id)) return null;
    // Written here since, and not only now: a note that you bring along from elsewhere says when it is from.
    if (!born || born.project !== item.project) return null;
    if (item.created < Math.min(at, born.at) - 60_000) return null;
    return born.entry > since && born.entry > noted('left') ? true : null;
  }
  /**
   * New words were written for a note (`Items.supersede`): only now can be told which note they are of. When they may go,
   * that is written down: the first ones may be deleted for good before these went, or go on another computer.
   */
  private reworded(next: MemoryItem) {
    const team = next.author || keptOf(next) ? null : this.teamOf(next.project);
    if (!team || team.personal) return;
    if (this.goes(this.items.require(next.id))) this.items.noted('passed', next.id);
    else this.waitsForYou(next.id, String(next.uid));
  }
  /** A note that waits goes with the next push. @internal */
  goesNow(uid: string) {
    this.db
      .prepare("UPDATE team_outbox SET due = ? WHERE kind = 'note' AND uid = ? AND due > ?")
      .run(Date.now(), uid, Date.now());
  }
  queue(kind: string, uid: string, team: string, delay: number) {
    // One that you kept, and that goes to its project now: its record in `me:` leaves in the same push (`buildMeOp`).
    if (kind === 'note' && uid === unkeptUid(uid) && this.live('note', keptUid(uid))) {
      const item = this.itemOf(uid);
      if (item && !item.author && !keptOf(item)) queueMe(this, item, delay);
    }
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
  /** All that waits for this project goes now. */
  async flush(team: string) {
    const waits = () =>
      this.db
        .prepare('UPDATE team_outbox SET due = min(due, ?) WHERE team = ?')
        .run(Date.now(), team).changes;
    // One push takes so many of them. What is still there after that waits for something else.
    for (let left = Number(waits()), before = left + 1; left && left < before; ) {
      if (this.pushing) await this.pushing;
      await this.push({ pulled: true });
      before = left;
      left = Number(waits());
    }
  }
  /** Send one change now (for choices made on the Team page). */
  async send(...ops: Omit<PushOp, 'opId'>[]) {
    // A few calls for many: a server takes only so many calls a minute (0.35.7).
    for (let i = 0; i < ops.length; i += 100) {
      const { results } = await this.api!.post<{ results: PushResult[] }>('push', {
        ops: ops.slice(i, i + 100).map((op) => ({ ...op, opId: opId() })),
      });
      for (const { record } of results) if (record) this.saveRecord(record);
      const refused = results.find((result) => !result.ok);
      if (refused || !results.length)
        throw new Error(refused?.error ?? 'The team server refused the change.');
      this.options.emit('team.changed', {});
    }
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
  /**
   * What this computer knew of a note of yours, before its project went from the server (0.35.8). When the project is on
   * again, it says what was changed since. Nobody else asks for it: for everything else the record is gone.
   */
  was(uid: string): Known | undefined {
    const row = this.record(WAS, uid);
    return (
      row && {
        ...{ version: Number(row.version), deleted: false, data: row.data },
        ...{ updated: Number(row.updated), team: String(row.team) },
        ...{ author: String(row.author), seq: Number(row.seq) },
      }
    );
  }
  /** The records of these notes went from the server, with their project. @internal */
  fromBefore(uids: readonly string[]) {
    const keep = this.db.prepare(
      `INSERT OR REPLACE INTO team_records(kind, deleted, data, ${ROW})
       SELECT '${WAS}', 1, data, ${ROW} FROM team_records WHERE kind = 'note' AND uid = ?`,
    );
    const drop = this.db.prepare("DELETE FROM team_records WHERE kind = 'note' AND uid = ?");
    for (const uid of uids) {
      keep.run(uid);
      drop.run(uid);
    }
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
    // Your experts (0.39): from their own tables, never from the copy of the server's.
    if (kind === 'expert') return buildExpertOp(this, base, shadow);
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
    if (!item) {
      // Gone from there already, but for what it said last (`changed`).
      const last = !!shadow && !moved && row.base === JSON.stringify(LAST_STATE);
      if ((!live && !last) || String(shadow!.author) !== this.me) return null;
      const kept = live && this.forgotKept(row);
      return { ...base, deleted: true, ...(kept ? { patch: { kept: true } } : {}) };
    }
    // Kept on another computer, and not shared by an act of yours since: then it is kept here too.
    const taken = !item.author && !keptOf(item) && !!shadow?.deleted && old?.kept === true;
    const opened = () => this.items.said(item.id)?.how === 'open';
    if (taken && !opened()) {
      this.items.keep(item.id, this.live('note', meUid(item)) ? 'me' : 'here', { by: 'sync' });
      return null;
    }
    const yours = !!target && !target.personal && !item.author && !keptOf(item);
    // You shared it, or the note whose new words these are, and took that back: the team has it no longer (0.35.7).
    const undone = () =>
      !!this.items.said(item.id)?.undone || this.allowed(item, null, [], false) === false;
    if (yours && live && item.share === 'local' && undone()) return this.removal(base, item.id);
    const decision = target?.personal
      ? shareCheck(item, 'personal')
      : this.mayGo(item, live ? old! : undefined);
    // The last question before it goes, whatever queued it.
    const had = live || (!!shadow && !moved && Number(shadow.version) < 0);
    if (yours && !had && decision.share === 'shared' && !this.goes(item))
      return (this.items.mark(item.id, 'local'), null);
    // A note that looks personal goes to your own computers instead of the team.
    if (decision.keep && !item.author) this.keepPersonal(item.id);
    else if (decision.share !== 'private') this.items.mark(item.id, decision.share);
    if (decision.share !== 'shared') return live && mine ? this.removal(base, item.id) : null;
    // One you keep replaces it: that there is such a note is yours too.
    const next = this.nextThere(item, !!target?.personal);
    const superseding = next && (next.author || !keptOf(next)) ? (next.uid ?? null) : null;
    // A correction travels with the note it replaces: send the new note first. Not where each is said to
    // replace the other (on two computers at once): neither would ever go.
    const each = !!next && this.items.replaces(item.id, next.id);
    let now = { status: item.status, supersededBy: superseding };
    if (superseding && !each && !this.live('note', String(superseding))) {
      // They were written while no team could have them, and may go by now.
      const goes = !!target?.personal || !next || next.author || this.goes(next);
      if (yours && goes && next?.share === 'local') {
        this.items.mark(next.id, 'pending');
        this.queue('note', String(superseding), String(row.team), 0);
      }
      const waiting = this.db
        .prepare("UPDATE team_outbox SET due = min(due, ?) WHERE kind = 'note' AND uid = ?")
        .run(Date.now(), String(superseding));
      if (Number(waiting.changes)) return undefined;
      // A note that the team does not get takes none from it: there, this one stands as it did.
      if (!goes && live)
        now = {
          status: old!.status as typeof now.status,
          supersededBy: (old!.supersededBy as string | null) ?? null,
        };
    }
    const data: Record<string, unknown> = item.author
      ? { status: item.status, supersededBy: superseding, ...(item.held ? {} : { held: false }) }
      : {
          text: decision.text,
          type: item.type,
          ...now,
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
    // Shared by itself, out of a line that is kept: the others are told apart by the same word. So is a note whose words
    // came from one with a copy in `me:` (0.35.7): another computer takes that one for kept, and these for its new words.
    const apart = () => this.items.fromLine(item.id) && this.items.sharedApart(item.id);
    if (!item.author && !(live && 'conflict' in old!) && (hasCopy(this, item) || apart()))
      return { ...base, patch: { ...patch, conflict: null }, before: live ? (before ?? {}) : null };
    if (!Object.keys(patch).length) return null;
    // How old it is: another computer of yours may bring it as well, with newer parts or older ones (0.35.8).
    const ages = target?.personal ? agesOf(this, item) : undefined;
    return { ...base, patch, before, ...(ages ? { ages } : {}) };
  }
  /**
   * What stands for a replaced note with its team: its new words, or the ones after them when those were replaced before
   * they went (0.35.7). Undefined: nothing. The last of them was marked wrong or forgotten, and so is out of use there too.
   */
  private nextThere(item: MemoryItem, personal: boolean): MemoryItem | undefined {
    const after = ({ supersededBy }: MemoryItem) =>
      supersededBy ? this.items.get(supersededBy) : undefined;
    const direct = after(item);
    if (personal) return direct;
    const seen = new Set([item.id]);
    for (let next = direct; ; next = after(next)) {
      if (!next || next.author || keptOf(next) || this.live('note', next.uid!)) return next;
      if (['active', 'pinned'].includes(next.status)) return next;
      // Two that replace each other.
      if (seen.has(next.id)) return direct;
      seen.add(next.id);
    }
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
    if (item && (inMe(item) || copied(this, item)) && !meOn(this))
      return (setMeta(this.db, ME_UNSENT, true), null);
    // `cloud off`: a note you keep in that project stays on your computers, as the project does (0.35.8).
    if (item && inMe(item) && staysOff(this, item.project)) return null;
    const data = meData(this, item);
    if (data === 'blocked' && item?.kind === 'profile') this.items.mark(item.id, 'blocked');
    // Shared again: its kept copy goes with it, not before, or your other computers would lose it.
    if (live && item && item.uid !== uid && !keptOf(item) && this.waiting('note', item.uid!))
      if (!ops.some((op) => op.uid === item.uid)) return undefined;
    // New words of a note whose copy stands there, and that waits as they do: they stand there first.
    const next =
      item && copied(this, item) && item.supersededBy
        ? this.items.get(item.supersededBy)
        : undefined;
    const waits = next && !this.live('note', meUid(next)) && !this.waiting('note', meUid(next));
    if (waits && copied(this, next) && meData(this, next) !== 'blocked') {
      queueMe(this, next, 0);
      return undefined;
    }
    if (!data || data === 'blocked') return live ? { ...base, deleted: true } : null;
    // What replaced it may be another note on each computer: they would answer each other for ever.
    if (live && item && !inMe(item) && sameIn(this, item, old!)) return null;
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data))
      if (!live || !same(value, old?.[key])) patch[key] = value;
    if (!live && patch.paths === null) delete patch.paths;
    if (live) delete patch.source;
    if (!Object.keys(patch).length) return null;
    const from = row.base ? (JSON.parse(String(row.base)) as Record<string, unknown>) : old;
    const before =
      live && from ? Object.fromEntries(Object.keys(patch).map((k) => [k, from[k] ?? null])) : null;
    const ages = item && agesOf(this, item);
    return { ...base, patch, before, ...(ages ? { ages } : {}) };
  }
  /**
   * Send queued changes that are due. A server reads at most 1 MiB a call, so one push stops near
   * that; what does not fit goes with the next tick.
   */
  async push({ pulled = false } = {}) {
    if (this.pushing) return this.pushing;
    this.pushing = (async () => {
      // An expert that waits longer than a clock ahead makes it wait was timed by that clock, set right since: it goes now,
      // and the server says whether the clock still is ahead (0.39, `expertClockAhead`).
      this.db
        .prepare(
          "UPDATE team_outbox SET due = ?1 WHERE kind = 'expert' AND error = ?2 AND due > ?1 + 300000",
        )
        .run(Date.now(), CLOCK_AHEAD);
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
        if (this.reading.has(String(row.team))) continue;
        if (blind && (row.kind === 'note' || row.kind === 'run')) continue;
        const op = this.buildOp(row, ops);
        const key = [row.kind as string, row.uid as string] as const;
        if (op) {
          bytes += Buffer.byteLength(JSON.stringify(op));
          if (ops.length && bytes > PUSH_BYTES) break;
          const [first, ...more] = [op].flat();
          const named = { ...first!, opId: idFor(first!) };
          // Written down before it goes: the answer may never come, or this program may end first.
          if (named.opId !== row.op)
            this.db
              .prepare('UPDATE team_outbox SET op = ? WHERE kind = ? AND uid = ?')
              .run(named.opId, ...key);
          ops.push(named, ...more);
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
      const here = new Set(this.allProjects().map((p) => p.id));
      transaction(this.db, () => {
        for (const [i, result] of results.entries()) {
          const op = ops[i]!;
          // A whole note of your private workspace, which another computer may have sent as well (0.35.8).
          const whole = !!op.ages && !op.before;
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
          // The clock of this computer is ahead (0.35): it waits, and goes again with each sync. An expert stamped anew from
          // a clock set right since goes with the next push.
          if (!result.ok && result.code === CLOCK_AHEAD) {
            const anew = op.kind === 'expert' && expertClockAhead(this.db, op.uid);
            this.db
              .prepare(
                'UPDATE team_outbox SET attempts = attempts + 1, due = ?, op = ?, error = ? WHERE kind = ? AND uid = ?',
              )
              .run(anew ? Date.now() : Date.now() + 300_000, opId(), CLOCK_AHEAD, op.kind, op.uid);
            continue;
          }
          this.db
            .prepare('DELETE FROM team_outbox WHERE kind = ? AND uid = ?')
            .run(op.kind, op.uid);
          // Its project went from this computer while it was on its way: switched off, or left (0.35.8). It is here
          // alone, whatever the server says of that moment.
          if (!here.has(op.project)) {
            if (op.kind === 'note' && this.teamOf(this.itemOf(op.uid)?.project ?? null) === null)
              this.markUid(op.uid, 'local');
            continue;
          }
          // An older MyPi sent it first, and nobody can say which is newer: it is as if that came in now.
          if (whole && !result.ok && result.record) {
            this.apply(result.record, newBatch('team'));
            continue;
          }
          if (result.record) this.saveRecord(result.record);
          if (op.kind === 'summary') {
            summaryPushed(this, op.uid, result);
            continue;
          }
          if (op.kind === 'expert') {
            expertPushed(this, op, result);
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
            else if (result.record && whole) mergedThere(this, op.uid, result.record, op.patch!);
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
          // Another computer of yours had sent it: what is newer of that counts here too.
          if (whole && result.record) mergedThere(this, op.uid, result.record, op.patch!);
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
      // Or sent by another computer, with other words: those count, and what was changed here since goes on top.
      if (results.some(({ ok, code }) => !ok && (code === 'kept' || code === 'exists')))
        await this.pull();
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
      let look = false;
      let again = 0;
      for (let page = 0; page < 50; page++) {
        const since = this.allProjects()
          .map(
            (p) =>
              `${p.id}:${String((this.db.prepare('SELECT cursor FROM team_projects WHERE id = ?').get(p.id) as Row).cursor)}`,
          )
          .join(',');
        const asked = [saidSoFar(this), this.looks].join();
        const result = await this.api!.get<{
          records: TeamRecord[];
          cursors: Record<string, number>;
          more: boolean;
          removed: string[];
          users: Record<string, string>;
          projects: TeamProjectInfo[];
          epoch?: string;
        }>(
          `pull?since=${encodeURIComponent(since)}${this.features.has('switches') ? '&times=1' : ''}${this.features.has('experts') ? '&experts=1' : ''}`,
        );
        // A project was switched off or on meanwhile, here or on another computer: this lists the projects from before
        // that (0.35.8). Not for ever, where one look follows the other.
        if ([saidSoFar(this), this.looks].join() !== asked && again++ < 5) {
          page--;
          continue;
        }
        // The server's data came back from a copy: start again from the beginning.
        if (page === 0 && !restarted && this.newEpoch(result.epoch)) {
          restarted = true;
          page = -1;
          continue;
        }
        let notes = 0;
        transaction(this.db, () => {
          this.upsertUsers(result.users);
          const listed = result.projects.filter(
            (p): p is TeamProjectInfo =>
              !!p && (this.reading.has(p.id) || (!isUntold(this, p) && !this.unclear(p))),
          );
          if (listed.length < result.projects.filter(Boolean).length) look = true;
          const here = new Set([...listed, ...this.allProjects()].map((p) => p.id));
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
          const records = result.records.filter((r) => here.has(r.project));
          for (const record of records.sort((a, b) => order(a) - order(b)))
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
      this.readAll = complete;
      if (complete) {
        if (getMeta<string[]>(this.db, UNREAD)?.length) setMeta(this.db, UNREAD, []);
        this.keepRest();
        this.wentAlong();
        wasRead(this);
        resultsAgain(this);
        this.resendAfterRestore();
        this.setApart();
      }
      if (brought) for (const after of this.pulled) after();
      if (look) setTimeout(() => void this.sync().catch(() => {}), 500).unref?.();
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
    for (const note of openCopies(this))
      if (this.items.said(note.id)?.how === 'open' && !copied(this, note)) queueMe(this, note, 0);
    sweepMe(this);
  }
  /**
   * MyPi 0.33 made an open note of new words for a kept one. It learned them as it said that they
   * replace the kept ones, and nothing says that they were shared by themselves: they are kept here,
   * and leave the team. Not one in the handbook: "team-wide" is an act. Nor where MyPi kept the first
   * one by itself, since only that one looks personal: it was replaced already as it came here.
   *
   * Its kept copy names a copy of the new words that never was in `me:`. A later MyPi names one that is there, or was: then
   * you shared the new words (0.35.7).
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
           AND json_extract(m.data, '$.supersededBy') = n.uid || '.me'
           AND NOT EXISTS (SELECT 1 FROM team_records k WHERE k.kind = 'note' AND k.uid = n.uid || '.me')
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
        // Since when each of its parts is so, beside them (`dated` in came-back.ts).
        JSON.stringify(r.times ? { ...r.data, times: r.times } : r.data),
        r.seq,
        r.created,
        r.updated,
        this.me,
      );
  }
  /** Apply one record from the server; returns 1 when a note changed here. */
  private apply(r: TeamRecord, batch: string): number {
    const known = this.known(r.kind, r.uid);
    // A note of yours, whose project was off for a while. So is one that stands in two projects, and is read in the one
    // that this computer does not sync, before that goes.
    const beside = this.reading.get(r.project) && known?.team !== r.project;
    const came = cameBack(this, r, beside ? undefined : known, batch);
    if (came !== undefined) return came;
    if (meRow(this)?.id === r.project) {
      this.saveRecord(r);
      return applyMe(this, r, known, batch);
    }
    return applyRecord(this, r, batch);
  }
}
