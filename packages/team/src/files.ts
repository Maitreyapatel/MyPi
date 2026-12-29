// The heads-up on this computer (0.36, STEP4 A5): names of files that this person's agents are about to change go to the
// server, and those of teammates come from there, so that an agent hears of a teammate's change before its own. The tables
// are `file_names`, `teammate_files` and `heads_ups` (migration 26). A name is all that ever goes, never what is in a file.
//
// Four rules hold everything here:
// - Without this person's yes for a project, nothing of it goes, and nothing of others is said there.
// - An agent never waits: what it hears comes from this computer, and names go later, together.
// - What must not go is left out here (`leaving`), before anything is sent. The server refuses most of it too.
// - Names go after three days, and at once when the yes is taken back.
import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { getMeta, sessionPaused, setMeta, transaction, type Row } from '@mypi/memory';
import {
  columnOf,
  commandName,
  dayHere,
  errorMessage,
  FILE_LIMITS,
  filePathProblem,
  headsUpText,
  isPlainId,
  isRunSession,
  serverText,
  UserError,
  type BoardView,
  type FilesAnswer,
  type FilesBody,
  type Goal,
  type HeadsUp,
} from '@mypi/shared';
import { TeamError, type TeamApi } from './api.js';
import type { FilesPart } from './goal-routes.js';
import type { Goals } from './goals.js';
import { mostChanged, notIgnored } from './repo-files.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';
import { oneAtATime } from './threads.js';

const AT = 'files.at';
const OFFERED = 'files.offered';
const SAID = 'files.said';
const DAY = 86_400_000;
/** At most so many lines for one edit. The others are said at the next one. */
const LINES = 3;
/** What the server said last, for one account. */
interface Known {
  account: string;
  /** The projects where this person said yes, and how many others did. */
  yes: { project: string; others: number }[];
  /** From which day the server takes names, when it does not yet. */
  from: string | null;
  /** Projects where an agent of theirs changed a file before they were asked: Today asks. */
  ask: string[];
}
/** What a person said at this computer, by account and project, so that it holds when somebody else signs in meanwhile. */
interface Said {
  /** They were asked, or said something without that: they are not asked again. */
  answered: string[];
  /** A yes that they took back, or a no, that the server has not heard yet. */
  back: string[];
}
/** An edit that an agent is about to make, as `/rules/at` knows it. */
export interface AgentEdit {
  session: string;
  /** The project's id on this computer. */
  project: string;
  /** The top folder of the work tree, or null outside git. */
  top: string | null;
  /** The files inside it, as `pathInRepo` gives them. */
  paths: string[];
  /** The session keeps nothing. */
  paused: boolean;
}
/** A team's project on this computer, and what its person said of names of files there. */
export interface FilesPlace {
  /** The server's id of it, as on the board. */
  id: string;
  name: string;
  yes: boolean;
  /** How many others said yes. Null without a yes of one's own: the server does not tell then. */
  others: number | null;
  /** Today asks this person once: an agent of theirs changed a file here, and they have not answered. */
  ask: boolean;
  /** A yes was taken back here, and the server has not heard it yet. Nothing goes from this computer meanwhile. */
  waits: boolean;
}
/** `/files/state`: each project of a team that is on this computer. */
export interface FilesState {
  /** Whether the server takes names now, and else from which day, when it says so. */
  open: boolean;
  from: string | null;
  projects: FilesPlace[];
  /** The project of the folder that was asked for (`cwd`), when a team has it. */
  here: string | null;
}
/** Whether a file may be named at all. What git keeps for itself is no file of the project. */
const nameable = (path: string) => !filePathProblem(path) && !path.split('/').includes('.git');
const TABLES = ['file_names', 'teammate_files', 'heads_ups'] as const;

export class Files implements FilesPart {
  readonly pull = oneAtATime(() => this.pullOnce());
  readonly flush = oneAtATime(() => this.flushOnce());
  /** Names go together, at most so often (tests make it short). */
  everyMs = 30_000;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastSent = 0;
  /** The connection that the server's list of yeses came over. Before that, nothing goes. */
  private heardFrom: TeamApi | null = null;
  /** Counts what this person said here: an answer of the server from before that is not taken. */
  private turn = 0;
  /** What they said last of a project, also while the server is still being told. */
  private readonly word = new Map<string, boolean>();
  private readonly often = new Map<string, { at: number; paths: ReadonlySet<string> }>();
  /** What sessions that keep nothing were told today, by file. */
  private told = { day: '', files: new Set<string>() };

  constructor(
    readonly sync: TeamSync,
    private readonly goals: Goals,
    private readonly host: Pick<TeamHost, 'emit' | 'copies'>,
  ) {
    sync.onFiles = () => void this.pull();
    sync.synced.push(() => this.afterSync());
    sync.reconnected.push(() => void this.pull());
    // Also for somebody who signed out: names of files do not stay.
    setInterval(() => this.clean(), 3_600_000).unref();
  }
  private get db() {
    return this.sync.db;
  }
  private get account() {
    return `${this.sync.link?.server ?? ''}|${this.sync.me}`;
  }
  private log(line: string) {
    this.sync.options.log(`files: ${line}`);
  }
  private changed() {
    this.host.emit('team.files', {});
  }

  // ─── What is known ──────────────────────────────────────────────────────────────────────────────

  private known(): Known {
    const at = getMeta<Known>(this.db, AT);
    return at?.account === this.account
      ? at
      : { account: this.account, yes: [], from: null, ask: [] };
  }
  private keep(next: Partial<Known>) {
    // Somebody else was signed in here: what is here is theirs.
    if (getMeta<Known>(this.db, AT)?.account !== this.account)
      for (const table of TABLES) this.db.prepare(`DELETE FROM ${table}`).run();
    setMeta(this.db, AT, { ...this.known(), ...next });
  }
  private said(what: keyof Said, project: string): boolean {
    return !!getMeta<Said>(this.db, SAID)?.[what].includes(`${this.account} ${project}`);
  }
  private say(what: keyof Said, project: string, on = true) {
    const said = getMeta<Said>(this.db, SAID) ?? { answered: [], back: [] };
    const key = `${this.account} ${project}`;
    if (said[what].includes(key) === on) return;
    const rest = said[what].filter((one) => one !== key);
    setMeta(this.db, SAID, { ...said, [what]: on ? [...rest, key] : rest });
  }
  /** Whether the server takes names, or did when it last answered and cannot be asked now. */
  private offered(): boolean {
    const { link, features, state } = this.sync;
    if (!link) return false;
    if (features.has('files')) return true;
    // Without an answer nothing is known of what it can do, also while it is being asked.
    return (state !== 'ok' || !features.size) && getMeta(this.db, OFFERED) === link.server;
  }
  private api(): TeamApi | null {
    // A server with a board has these routes. One that takes no names yet says from when on it will.
    return this.sync.features.has('goals') ? this.sync.api : null;
  }
  private places() {
    return this.sync.projects().filter((p) => !p.personal);
  }
  private saidYes(project: string): boolean {
    return (
      this.known().yes.some((one) => one.project === project) &&
      this.places().some((p) => p.id === project)
    );
  }

  // ─── An agent is about to change files ──────────────────────────────────────────────────────────

  /**
   * What the agent hears, or null. It comes from this computer alone. The names of its own files are written down, and go
   * later. A copy that MyPi made, for a run or a request, is not where anybody works on the project.
   */
  atEdit(edit: AgentEdit): string | null {
    if (!edit.top || isRunSession(edit.session) || this.inCopy(edit.top) || !this.offered())
      return null;
    const place = this.places().find((p) => p.project === edit.project);
    const paths = edit.paths.filter(nameable);
    if (!place || !paths.length) return null;
    if (!this.saidYes(place.id)) {
      if (!edit.paused) this.askOnce(place.id);
      return null;
    }
    const text = this.hear(place.id, paths, edit.paused);
    if (!edit.paused) this.write(place.id, paths, edit.top, edit.session);
    return text;
  }
  private inCopy(top: string): boolean {
    const { copies } = this.host;
    if (!copies) return false;
    let folder = resolve(copies);
    try {
      folder = realpathSync(folder);
    } catch {
      // Not made yet: nothing is in it.
    }
    return `${top}${sep}`.startsWith(`${folder}${sep}`);
  }
  /** One item on Today, the first time. Not where nobody else is: a yes there would tell nobody anything. */
  private askOnce(project: string) {
    const { ask } = this.known();
    if (ask.includes(project) || this.said('answered', project)) return;
    const others = this.goals.places().find((place) => place.id === project)?.people ?? [];
    if (!others.some((id) => id !== this.sync.me)) return;
    this.keep({ ask: [...ask, project] });
    this.changed();
  }
  /** Which of these files teammates changed lately, the newest first, each said once a day. */
  private hear(project: string, paths: string[], paused: boolean): string | null {
    const now = Date.now();
    const day = dayHere(now);
    const rows = this.db
      .prepare(
        `SELECT path, user, name, goal, max(at) AS at FROM teammate_files
         WHERE project = ? AND user != ? AND at > ? AND path IN (SELECT value FROM json_each(?))
         GROUP BY path ORDER BY at DESC, path`,
      )
      .all(project, this.sync.me, now - FILE_LIMITS.keepMs, JSON.stringify(paths)) as Row[];
    if (!rows.length) return null;
    const before = this.db.prepare(
      'SELECT 1 FROM heads_ups WHERE project = ? AND path = ? AND day = ?',
    );
    if (this.told.day !== day) this.told = { day, files: new Set() };
    const { files } = this.told;
    const key = (path: unknown) => `${this.account} ${project} ${String(path)}`;
    const fresh = rows
      .filter(({ path }) => !before.get(project, String(path), day) && !files.has(key(path)))
      .slice(0, LINES);
    const note = this.db.prepare(
      'INSERT OR IGNORE INTO heads_ups(project, path, day) VALUES (?, ?, ?)',
    );
    transaction(this.db, () => {
      for (const { path } of fresh)
        if (paused) files.add(key(path));
        else note.run(project, String(path), day);
    });
    return headsUpText(
      fresh.map((row) => ({
        path: String(row.path),
        name: String(row.name),
        user: String(row.user),
        ago: Math.max(0, now - Number(row.at)),
        goal: this.sentence(row.goal),
      })),
      commandName(),
    );
  }
  private sentence = (goal: unknown): string | null =>
    goal == null ? null : (this.goals.get(String(goal))?.text ?? null);
  private write(project: string, paths: string[], top: string, session: string) {
    // Not `goals.mine()`: that reads all goals there are, and an agent waits here.
    const mine = this.db
      .prepare('SELECT data FROM goals WHERE project = ? AND owner = ?')
      .all(project, this.sync.me) as Row[];
    const working = mine
      .map((row) => JSON.parse(String(row.data)) as Goal)
      .filter((goal) => columnOf(goal) === 'work');
    const goal = working.length === 1 ? working[0]!.id : null;
    const put = this.db.prepare(
      `INSERT INTO file_names(project, path, at, goal, sent, top, session) VALUES (?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(project, path) DO UPDATE SET at = excluded.at, goal = excluded.goal, sent = 0,
         top = excluded.top, session = excluded.session`,
    );
    transaction(this.db, () => {
      for (const path of paths) put.run(project, path, Date.now(), goal, top, session);
    });
    this.soon();
  }

  // ─── Names on their way ─────────────────────────────────────────────────────────────────────────

  /** The first name waits a second for others of the same moment, the next ones until half a minute is over. */
  private soon() {
    if (this.timer) return;
    const since = Date.now() - this.lastSent;
    const wait = since >= 0 && since < this.everyMs ? this.everyMs - since : 0;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.flush().catch((error: unknown) => this.log(errorMessage(error)));
      },
      Math.max(wait, Math.min(1000, this.everyMs)),
    );
    this.timer.unref?.();
  }
  /**
   * Those that may leave this computer. What git ignores never does, nor what most changes touch, nor a secret's name, nor
   * anything of a session that its person paused or forgot since. Git is asked in the work tree the name came from: one
   * that is gone cannot say what it ignored.
   */
  private async leaving(
    names: { path: string; top: string | null; session: string | null }[],
  ): Promise<Set<string>> {
    const by = new Map<string, string[]>();
    for (const { path, top, session } of names)
      if (top && nameable(path) && !(session && sessionPaused(this.db, session)))
        by.set(top, [...(by.get(top) ?? []), path]);
    const may = new Set<string>();
    for (const [top, asked] of by) {
      const often = await this.oftenIn(top);
      for (const path of await notIgnored(top, asked)) if (!often.has(path)) may.add(path);
    }
    return may;
  }
  /** Looked up once a day. */
  private async oftenIn(top: string): Promise<ReadonlySet<string>> {
    const last = this.often.get(top);
    if (last && Math.abs(Date.now() - last.at) < DAY) return last.paths;
    const paths = await mostChanged(top);
    this.often.set(top, { at: Date.now(), paths });
    return paths;
  }
  private async flushOnce() {
    const api = this.api();
    // Not before the server said where the yes stands: it may have been taken back elsewhere.
    if (!api || this.heardFrom !== api || !this.offered()) return;
    const waiting = this.db.prepare(
      `SELECT path, at, goal, top, session FROM file_names
       WHERE project = ? AND sent = 0 AND at > ? ORDER BY at`,
    );
    const drop = this.db.prepare('DELETE FROM file_names WHERE project = ? AND path = ?');
    for (const { project } of this.known().yes) {
      const rows = (waiting.all(project, Date.now() - FILE_LIMITS.keepMs) as Row[]).map((row) => ({
        path: String(row.path),
        at: Number(row.at),
        goal: row.goal == null ? null : String(row.goal),
        top: row.top == null ? null : String(row.top),
        session: row.session == null ? null : String(row.session),
      }));
      if (!rows.length) continue;
      const may = await this.leaving(rows);
      // Signed out, or the yes was taken back, while git was asked.
      if (this.sync.api !== api) return;
      for (const { path } of rows) if (!may.has(path)) drop.run(project, path);
      for (const goal of new Set(rows.map((row) => row.goal))) {
        const go = rows.filter((row) => row.goal === goal && may.has(row.path));
        for (let i = 0; i < go.length; i += FILE_LIMITS.perCall) {
          if (this.sync.api !== api) return;
          if (!this.saidYes(project)) break;
          if (!(await this.send(api, project, go.slice(i, i + FILE_LIMITS.perCall), goal))) return;
        }
      }
    }
  }
  /** One call. False: the server cannot take them now, and they wait for the next sync. */
  private async send(
    api: TeamApi,
    project: string,
    files: { path: string; at: number }[],
    goal: string | null,
  ): Promise<boolean> {
    this.lastSent = Date.now();
    const body: FilesBody = {
      files: files.map(({ path, at }) => ({ path, ago: Math.max(0, Date.now() - at) })),
      ...(goal ? { goal } : {}),
    };
    const after = (sql: string) => {
      if (this.sync.api !== api) return;
      const run = this.db.prepare(`${sql} WHERE project = ? AND path = ? AND at = ?`);
      transaction(this.db, () => {
        for (const { path, at } of files) run.run(project, path, at);
      });
    };
    try {
      await api.post(`projects/${project}/files`, body);
      after('UPDATE file_names SET sent = 1');
      return true;
    } catch (error) {
      const status = error instanceof TeamError ? error.status : 0;
      if (!status || status === 401 || status === 426 || status === 429 || status >= 500)
        return false;
      // The goal was deleted meanwhile: the names go without it.
      if (status === 400 && goal) return this.send(api, project, files, null);
      this.log(`not taken (${status})`);
      after('DELETE FROM file_names');
      if (status === 400) return true;
      // The yes was taken back on another computer, or on the dashboard. Nothing more goes before that is known.
      if (this.sync.api === api) this.heardFrom = null;
      void this.pull();
      return false;
    }
  }

  // ─── From the server ────────────────────────────────────────────────────────────────────────────

  private async afterSync() {
    const { sync } = this;
    if (!sync.api || !sync.link) return;
    const server = sync.features.has('files') ? sync.link.server : null;
    if ((getMeta(this.db, OFFERED) ?? null) !== server) setMeta(this.db, OFFERED, server);
    this.clean();
    if (!this.api() || (!sync.inATeam && !this.known().yes.length)) return;
    await this.tellBack();
    await this.pull();
  }
  private async pullOnce() {
    const api = this.api();
    if (!api) return;
    const { turn } = this;
    let answer: FilesAnswer;
    try {
      answer = await api.get<FilesAnswer>('files');
      if (!Array.isArray(answer.yes) || !Array.isArray(answer.files))
        throw new Error('the server gave no list');
    } catch (error) {
      if (this.sync.api === api) this.log(`not pulled: ${errorMessage(error)}`);
      return;
    }
    if (this.sync.api !== api) return;
    // This person said something here while the server answered: it is asked anew.
    if (this.turn !== turn) return void this.pull();
    // The day has come from which it takes names. What it can do is read again with the next sync.
    if (this.known().from && !answer.from) this.sync.forgetInfo();
    this.take(answer);
    this.heardFrom = api;
    if (this.db.prepare('SELECT 1 FROM file_names WHERE sent = 0').get()) this.soon();
  }
  private take(answer: FilesAnswer) {
    const mine = new Set(this.places().map((p) => p.id));
    const yes = answer.yes.flatMap(({ project, others }) =>
      mine.has(project) && !this.said('back', project)
        ? [{ project, others: Number(others) || 0 }]
        : [],
    );
    const on = new Set(yes.map(({ project }) => project));
    const files = answer.files.filter(
      ({ project, path, user, ago }) =>
        on.has(project) &&
        !filePathProblem(path) &&
        isPlainId(user) &&
        user !== this.sync.me &&
        typeof ago === 'number' &&
        ago >= 0 &&
        ago < FILE_LIMITS.keepMs,
    );
    const print = () =>
      JSON.stringify([
        this.known(),
        this.db.prepare('SELECT project, path, user FROM teammate_files ORDER BY 1, 2, 3').all(),
      ]);
    const before = print();
    const now = Date.now();
    transaction(this.db, () => {
      this.keep({
        yes,
        from: serverText(answer.from) || null,
        ask: this.known().ask.filter((project) => mine.has(project) && !on.has(project)),
      });
      for (const project of on) this.say('answered', project);
      // Without the yes nothing of a project stays. What teammates changed is the server's list, whole.
      this.db.prepare('DELETE FROM teammate_files').run();
      for (const table of ['file_names', 'heads_ups'])
        this.db
          .prepare(`DELETE FROM ${table} WHERE project NOT IN (SELECT value FROM json_each(?))`)
          .run(JSON.stringify([...on]));
      const put = this.db.prepare(
        `INSERT OR REPLACE INTO teammate_files(project, path, user, name, at, goal)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const { project, path, user, ago, goal } of files) {
        const name = serverText(answer.people?.[user]);
        put.run(project, path, user, name, now - ago, typeof goal === 'string' ? goal : null);
      }
    });
    if (print() !== before) this.changed();
  }
  /** Names go when nobody touched the file for three days. */
  private clean() {
    try {
      const old = Date.now() - FILE_LIMITS.keepMs;
      for (const table of ['file_names', 'teammate_files'])
        this.db.prepare(`DELETE FROM ${table} WHERE at <= ?`).run(old);
      this.db.prepare('DELETE FROM heads_ups WHERE day < ?').run(dayHere(old));
    } catch (error) {
      this.log(`not cleaned: ${errorMessage(error)}`);
    }
  }

  // ─── What the person says ───────────────────────────────────────────────────────────────────────

  view(): BoardView['files'] {
    const open = this.offered();
    return { open, from: open ? null : this.known().from };
  }
  /** Files that this person's agent and a teammate's both changed: the board's line. */
  headsUp(): HeadsUp[] {
    const old = Date.now() - FILE_LIMITS.keepMs;
    const rows = this.db
      .prepare(
        `SELECT t.* FROM teammate_files t JOIN file_names f ON f.project = t.project AND f.path = t.path
         WHERE t.at > ? AND f.at > ? AND t.user != ? ORDER BY t.at DESC LIMIT 100`,
      )
      .all(old, old, this.sync.me) as Row[];
    return rows
      .filter((row) => this.saidYes(String(row.project)))
      .slice(0, 20)
      .map((row) => ({
        project: String(row.project),
        path: String(row.path),
        user: String(row.user),
        name: String(row.name) || 'A teammate',
        ago: Math.max(0, Date.now() - Number(row.at)),
        goal: this.sentence(row.goal),
      }));
  }
  state(cwd?: string): FilesState {
    const { yes, ask } = this.known();
    const open = this.offered();
    const here = cwd ? this.sync.options.memory.project(cwd).id : null;
    const places = this.places();
    return {
      ...this.view(),
      projects: places.map(({ id, name }) => {
        const said = this.saidYes(id);
        return {
          id,
          name: serverText(name),
          yes: said,
          others: said ? (yes.find((one) => one.project === id)?.others ?? 0) : null,
          ask: open && !said && ask.includes(id) && !this.said('answered', id),
          waits: this.said('back', id),
        };
      }),
      here: places.find((p) => p.project === here)?.id ?? null,
    };
  }
  /** The yes for one project, or that it is taken back. That holds here at once, also when the server cannot be reached. */
  async answer(project: string, on: boolean): Promise<FilesPlace> {
    this.word.set(project, on);
    if (on) await this.sayYes(project);
    else await this.sayNo(project);
    this.changed();
    return this.state().projects.find((place) => place.id === project)!;
  }
  private tell = (api: TeamApi, project: string, on: boolean) =>
    api.request('PUT', `projects/${project}/files/yes`, { on });
  private async sayYes(project: string) {
    this.goals.require();
    // One that was taken back a moment ago goes first.
    if (this.said('back', project)) await this.tellBack();
    try {
      const api = this.api();
      if (!api) throw new TeamError(0, '');
      await this.tell(api, project, true);
    } catch (error) {
      if (!(error instanceof TeamError)) throw error;
      throw error.status
        ? new UserError(serverText(error.message) || 'The server refused this.')
        : new UserError(
            'Your server cannot be reached now.',
            'Check your connection, then try again.',
          );
    }
    // They said no while the server was told of the yes.
    if (this.word.get(project) === false) return this.sayNo(project);
    this.turn++;
    transaction(this.db, () => {
      this.answered(project);
      this.say('back', project, false);
      const { yes } = this.known();
      if (!yes.some((one) => one.project === project))
        this.keep({ yes: [...yes, { project, others: 0 }] });
    });
    await this.pull();
  }
  private answered(project: string) {
    this.say('answered', project);
    this.keep({ ask: this.known().ask.filter((one) => one !== project) });
  }
  private async sayNo(project: string) {
    this.turn++;
    const { state, features } = this.sync;
    // An older server has no names, and nothing to be told.
    const older = state === 'ok' && features.size > 0 && !features.has('goals');
    transaction(this.db, () => {
      this.answered(project);
      if (!older) this.say('back', project);
      this.keep({ yes: this.known().yes.filter((one) => one.project !== project) });
      for (const table of TABLES)
        this.db.prepare(`DELETE FROM ${table} WHERE project = ?`).run(project);
    });
    await this.tellBack();
  }
  /** The server hears what was taken back here. Until it did, its own list does not count for these projects. */
  private readonly tellBack = oneAtATime(async () => {
    const api = this.api();
    if (!api) return;
    for (const { id } of this.places()) {
      if (!this.said('back', id)) continue;
      try {
        await this.tell(api, id, false);
      } catch (error) {
        if (this.sync.api !== api) return;
        const status = error instanceof TeamError ? error.status : 0;
        // Not in the project any more: nothing of this person is there.
        if (![403, 404, 409].includes(status)) {
          this.log(`a yes that was taken back is not told yet: ${errorMessage(error)}`);
          continue;
        }
      }
      if (this.sync.api !== api) return;
      this.say('back', id, false);
    }
  });
}

/** What the pages and the terminal ask. The yes is a person's alone, and is said at this computer. */
export function fileRoutes(host: TeamHost, sync: TeamSync, goals: Goals): Files {
  const files = new Files(sync, goals, host);
  const bad = (message: string, fix?: string) => new UserError(message, fix, 'BAD_REQUEST');
  const word = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;
  host.routes.set('/files/state', (b) => files.state(word(b.cwd)));
  host.routes.set('/files/yes', (b) => {
    if (b.agent !== undefined && b.agent !== null)
      throw bad(
        'Only you decide whether names of files go to your team.',
        'Run `mypi board heads-up on` in a terminal, or `off`.',
      );
    if (typeof b.on !== 'boolean') throw bad('Say yes or no: `on` is true or false.');
    if (b.on) goals.require();
    const [id, cwd] = [word(b.project), word(b.cwd)];
    if (!id && !cwd) throw bad('Say which project: its folder, or its id.');
    const { projects, here } = files.state(cwd);
    const project = projects.find((place) => place.id === (id ?? here));
    if (!project)
      throw bad(
        'This is not a project of a team, so nobody there hears of your files.',
        'Share it first: `mypi team share`.',
      );
    return files.answer(project.id, b.on);
  });
  return files;
}
