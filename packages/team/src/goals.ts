// A team's board on this computer (0.36, STEP4 A8): goals as the server has them, and what this computer has to say about
// those its person took. The tables are `goals`, `goal_work` and `goal_proposals` (migration 26).
//
// Three rules hold everything here:
// - The server's copy is the truth. What a person does goes there at once, and nothing of it waits here: when the server
//   cannot be reached, they are told so.
// - What this computer says of a goal is whether its one check passed, and what the run is at. That does wait: the newest
//   word of each kind goes when the server answers again.
// - What an agent proposes stays here until its person puts it on the board.
import { createHash, randomBytes } from 'node:crypto';
import { getMeta, setMeta, transaction, type Row } from '@mypi/memory';
import {
  columnOf,
  errorMessage,
  forTeam,
  FORMER,
  GOAL_CODES,
  GOAL_ID,
  GOALS_AT_WORK,
  goalCard,
  goalPage,
  goalProblem,
  lapsed,
  goalRunNow,
  lookerOf,
  serverText,
  UserError,
  type ActBody,
  type BoardView,
  type Goal,
  type GoalAtWork,
  type GoalBody,
  type GoalCard,
  type GoalCheck,
  type GoalDetail,
  type GoalPage,
  type GoalPassed,
  type GoalRun,
  type GoalsAnswer,
  type ToldBody,
} from '@mypi/shared';
import { TeamError, type TeamApi } from './api.js';
import type { TeamSync } from './sync.js';
import { oneAtATime } from './threads.js';

const AT = 'goals.at';
const OFFERED = 'goals.offered';
/** Where this computer is in the server's list of goals, for one account, and what came with it. */
interface Place {
  account: string;
  epoch: string | null;
  cursor: number;
  reads: string;
  places: GoalPlace[];
  /** Names of the people, by their ids. */
  people: Record<string, string>;
  news: string[];
}
/** A project of a team that can have goals. `project`: its id on this computer, when it is here. */
export interface GoalPlace {
  id: string;
  name: string;
  leads: boolean;
  people: string[];
}
/** What the server is still to hear of a goal, with this computer's own times. */
interface Want {
  run?: GoalRun | null;
  branch?: string | null;
  passed?: (Omit<GoalPassed, 'by' | 'how'> & { how: 'fresh' | 'session' }) | null;
  failed?: { at: number; value?: number } | null;
}
export interface Proposal {
  id: string;
  /** The project's id on this computer. */
  project: string;
  body: Omit<GoalBody, 'id'>;
  agent: string | null;
  at: number;
}
const isGoal = (value: unknown): value is Goal => {
  const goal = value as Partial<Goal> | null;
  return (
    !!goal &&
    GOAL_ID.test(String(goal.id)) &&
    typeof goal.project === 'string' &&
    typeof goal.text === 'string' &&
    typeof goal.seq === 'number' &&
    !!goal.check &&
    ['command', 'number', 'look'].includes(goal.check.kind)
  );
};
/** A goal's words as this computer shows them: whatever a server sends, no line break and nothing hidden. */
const clean = (goal: Goal): Goal => ({
  ...goal,
  text: serverText(goal.text),
  why: goal.why == null ? null : serverText(goal.why),
  branch: goal.branch == null ? null : serverText(goal.branch),
  check:
    goal.check.kind === 'command'
      ? { ...goal.check, command: serverText(goal.check.command) }
      : goal.check.kind === 'number'
        ? { ...goal.check, name: serverText(goal.check.name), unit: serverText(goal.check.unit) }
        : goal.check,
});
export const newGoalId = () => `g_${randomBytes(18).toString('base64url')}`;
/** The id of the card that a run gets by itself: always the same one, so that a lost answer makes no second card. */
export const goalIdOfRun = (uid: string) =>
  `g_${createHash('sha256').update(`goal of run ${uid}`).digest('base64url').slice(0, 24)}`;
/** What of a goal goes to a team: no home folder, wherever it stands. */
const checkForTeam = (check: GoalCheck): GoalCheck =>
  check.kind === 'command'
    ? { ...check, command: forTeam(check.command) }
    : check.kind === 'number'
      ? { ...check, name: forTeam(check.name) }
      : check;
const bodyForTeam = <T extends { text?: string; why?: string | null; check?: GoalCheck }>(
  body: T,
): T => ({
  ...body,
  ...(typeof body.text === 'string' ? { text: forTeam(body.text) } : {}),
  ...(typeof body.why === 'string' ? { why: forTeam(body.why) } : {}),
  ...(body.check ? { check: checkForTeam(body.check) } : {}),
});
const bad = (message: string, fix?: string) => new UserError(message, fix, 'BAD_REQUEST');

export class Goals {
  private readonly listeners = new Set<(goals: Goal[]) => void>();
  readonly pull = oneAtATime(() => this.pullOnce());
  readonly flush = oneAtATime(() => this.flushOnce());

  /** Whether a command that a run tries is kept in a sandbox on this computer (set by the background service). */
  sandbox: () => boolean = () => true;

  constructor(
    readonly sync: TeamSync,
    private readonly emit: (event: string, data: Record<string, unknown>) => void = () => {},
  ) {
    sync.onGoal = () => void this.pull();
    sync.synced.push(() => this.afterSync());
    sync.reconnected.push(() => void this.pull());
  }
  private get db() {
    return this.sync.db;
  }
  private get account() {
    return `${this.sync.link?.server ?? ''}|${this.sync.me}`;
  }
  private log(line: string) {
    this.sync.options.log(`goals: ${line}`);
  }
  /** Hear of goals that changed here. */
  on(listener: (goals: Goal[]) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  private tell(goals: Goal[]) {
    this.emit('team.goal', goals.length === 1 ? { goal: goals[0]!.id } : {});
    for (const listener of this.listeners) listener(goals);
  }

  // ─── What the server offers ─────────────────────────────────────────────────────────────────────

  /** Whether the server has a board, or had one when it last answered and cannot be asked now. */
  offered(): boolean {
    const { sync } = this;
    if (sync.features.has('goals')) return true;
    return !!sync.link && sync.state !== 'ok' && getMeta(this.db, OFFERED) === sync.link.server;
  }
  /** Say plainly why there is no board here, or nothing when there is. */
  require() {
    const { sync } = this;
    if (!sync.link)
      throw new UserError(
        'You are not signed in, so there is no team’s board yet.',
        'Sign in with `mypi login`, or join a team with `mypi team join LINK`.',
      );
    if (this.offered()) return;
    throw sync.state === 'ok'
      ? new UserError('This server has no board yet.', 'Ask the people who run it to update it.')
      : this.away();
  }
  private away() {
    return this.sync.state === 'signed-out'
      ? new UserError('You are signed out.', 'Run `mypi login`.')
      : new UserError(
          'Your server cannot be reached now.',
          'Check your connection, then try again.',
        );
  }
  private api(): TeamApi | null {
    return this.sync.features.has('goals') ? this.sync.api : null;
  }
  /** The API for something a person does now. */
  private now(): TeamApi {
    this.require();
    const api = this.api();
    if (!api) throw this.away();
    return api;
  }

  // ─── What this computer has ─────────────────────────────────────────────────────────────────────

  private place(): Place {
    const at = getMeta<Place>(this.db, AT);
    return at?.account === this.account
      ? at
      : {
          account: this.account,
          epoch: null,
          cursor: 0,
          reads: '',
          places: [],
          people: {},
          news: [],
        };
  }
  /** The team projects that can have goals. */
  places(): GoalPlace[] {
    return this.sync.me ? this.place().places : [];
  }
  /** A person's name, as the server last said it. */
  name(id: string): string {
    return serverText(this.place().people[id] ?? '') || FORMER;
  }
  private get names(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.place().people).map(([id, name]) => [id, serverText(name) || FORMER]),
    );
  }
  /** All goals of the person who is signed in, the last changed first. */
  all(project?: string): Goal[] {
    const places = new Set(this.places().map((place) => place.id));
    return (this.db.prepare('SELECT project, data FROM goals').all() as Row[])
      .filter((row) => places.has(String(row.project)) && (!project || row.project === project))
      .map((row) => JSON.parse(String(row.data)) as Goal)
      .sort((a, b) => b.updated - a.updated || b.n - a.n);
  }
  get(id: string): Goal | null {
    const row = this.db.prepare('SELECT project, data FROM goals WHERE id = ?').get(id) as
      | Row
      | undefined;
    if (!row || !this.places().some((place) => place.id === row.project)) return null;
    return JSON.parse(String(row.data)) as Goal;
  }
  /** A goal by its id, or by its number: `12` or `#12`. In more than one team a number may mean two. */
  find(word: string): Goal {
    const goal = this.get(word);
    if (goal) return goal;
    const n = Number(word.replace(/^#/, ''));
    const found = Number.isInteger(n) ? this.all().filter((one) => one.n === n) : [];
    if (found.length === 1) return found[0]!;
    if (!found.length)
      throw bad(`There is no goal ${word} on your board.`, 'See them with `mypi board`.');
    throw bad(
      `There is more than one goal ${word}, in ${found.map((one) => this.placeOf(one).name).join(' and ')}.`,
      'Run it in the folder of the project.',
    );
  }
  placeOf(goal: Pick<Goal, 'project'>): GoalPlace {
    return (
      this.places().find((place) => place.id === goal.project) ?? {
        id: goal.project,
        name: 'a project',
        leads: false,
        people: [],
      }
    );
  }
  /** The place of a project on this computer, when a team has it. */
  placeOfProject(project: string): GoalPlace | null {
    const synced = this.sync.projects().find((p) => !p.personal && p.project === project);
    return synced ? (this.places().find((place) => place.id === synced.id) ?? null) : null;
  }
  /** The project of a goal on this computer, or null when it is not here. */
  projectHere(goal: Pick<Goal, 'project'>): string | null {
    return this.sync.projects().find((p) => !p.personal && p.id === goal.project)?.project ?? null;
  }
  private person(goal: Goal) {
    return { id: this.sync.me ?? '', leads: this.placeOf(goal).leads };
  }
  private looks(goal: Goal) {
    const who = lookerOf(goal);
    return !who || this.placeOf(goal).people.includes(who);
  }
  card(goal: Goal): GoalCard {
    return goalCard(goal, this.names, this.person(goal), this.looks(goal));
  }
  private people(place: GoalPlace) {
    return place.people.map((id) => ({ id, name: this.name(id) }));
  }
  /** The board, as the page shows it. What is done for two weeks is not on it, nor what is set aside, unless `all`. */
  board(doneMs: number, all = false): Omit<BoardView, 'headsUp' | 'files'> {
    const { news } = this.place();
    const on = (goal: Goal) =>
      all || (columnOf(goal) !== null && (!goal.done || goal.done.at > Date.now() - doneMs));
    return {
      cards: this.all()
        .filter((goal) => on(goal) && (all || !lapsed(goal)))
        .map((goal) => this.card(goal)),
      places: this.places().map((place) => ({
        id: place.id,
        name: serverText(place.name),
        people: this.people(place),
      })),
      me: this.sync.me ?? '',
      news,
    };
  }
  page(goal: GoalDetail): GoalPage {
    const place = this.placeOf(goal);
    return goalPage(
      goal,
      this.names,
      this.person(goal),
      { id: place.id, name: serverText(place.name) },
      this.people(place),
      this.looks(goal),
    );
  }

  // ─── From the server ────────────────────────────────────────────────────────────────────────────

  private keep(goal: Goal) {
    const was = this.get(goal.id);
    this.db
      .prepare(
        `INSERT INTO goals(id, project, owner, data, seq) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET project = excluded.project, owner = excluded.owner, data = excluded.data,
           seq = excluded.seq WHERE excluded.seq >= goals.seq`,
      )
      .run(goal.id, goal.project, goal.owner, JSON.stringify(goal), goal.seq);
    // Somebody else has it now, or it is over: this computer has nothing more to say of it.
    if (goal.owner !== this.sync.me || goal.done)
      this.db.prepare('UPDATE goal_work SET want = NULL WHERE goal = ?').run(goal.id);
    // Given back and taken again, or opened again: what passed before says nothing of the work that begins now.
    if (was && was.taken !== goal.taken) this.seen(goal.id, null);
  }
  private async pullOnce() {
    const api = this.api();
    if (!api) return;
    const changed = new Map<string, Goal>();
    let gone = false;
    try {
      const place = this.place();
      // Somebody else was signed in here: what is here is theirs.
      if (getMeta<Place>(this.db, AT)?.account !== this.account)
        transaction(this.db, () => {
          this.db.prepare('DELETE FROM goals').run();
          this.db.prepare('DELETE FROM goal_work').run();
          this.db.prepare('DELETE FROM goal_runs').run();
        });
      let whole = place.cursor === 0;
      const listed = new Set<string>();
      for (let page = 0; page < 1000; page++) {
        const answer = await api.get<GoalsAnswer>(
          `goals?since=${place.cursor}&reads=${place.reads}`,
        );
        if (this.sync.api !== api) return;
        if (!Array.isArray(answer.goals) || typeof answer.cursor !== 'number')
          throw new Error('the server gave no list');
        const epoch = answer.epoch ?? '';
        const anew =
          (place.epoch !== null && place.epoch !== epoch) || answer.reads !== place.reads;
        if (answer.places) Object.assign(place, { places: answer.places });
        Object.assign(place, {
          epoch,
          reads: answer.reads,
          news: answer.news ?? [],
          people: { ...place.people, ...answer.people },
        });
        // Another data epoch, or other projects and people: the list is whole only from its beginning.
        if (anew && place.cursor > 0) {
          place.cursor = 0;
          whole = true;
          listed.clear();
          this.db.prepare('UPDATE goals SET seq = 0').run();
          continue;
        }
        whole ||= anew;
        transaction(this.db, () => {
          for (const goal of answer.goals.filter(isGoal).map(clean)) {
            listed.add(goal.id);
            const before = this.db.prepare('SELECT seq FROM goals WHERE id = ?').get(goal.id) as
              | Row
              | undefined;
            this.keep(goal);
            if (!before || Number(before.seq) < goal.seq) changed.set(goal.id, goal);
          }
          for (const id of answer.gone ?? []) gone = this.drop(String(id)) || gone;
          place.cursor = Math.max(place.cursor, answer.cursor);
          if (whole && !answer.more)
            for (const { id } of this.db.prepare('SELECT id FROM goals').all() as Row[])
              if (!listed.has(String(id))) gone = this.drop(String(id)) || gone;
          // A list that has to be whole is begun again when it breaks off: what is gone shows only at its end.
          setMeta(this.db, AT, whole && answer.more ? { ...place, cursor: 0 } : place);
        });
        if (!answer.more) break;
      }
    } catch (error) {
      if (this.sync.api === api) this.log(`not pulled: ${errorMessage(error)}`);
    }
    if (this.sync.api === api && (changed.size || gone)) this.tell([...changed.values()]);
  }
  private drop(id: string): boolean {
    this.db.prepare('DELETE FROM goal_work WHERE goal = ?').run(id);
    return Number(this.db.prepare('DELETE FROM goals WHERE id = ?').run(id).changes) > 0;
  }
  private async afterSync() {
    const { sync } = this;
    if (!sync.api || !sync.link) return;
    const server = sync.features.has('goals') ? sync.link.server : null;
    if ((getMeta(this.db, OFFERED) ?? null) !== server) setMeta(this.db, OFFERED, server);
    // For somebody in no team there is no board, and nothing is asked. One who just left their last team hears that once.
    if (!server || (!sync.inATeam && !this.places().length)) return;
    await this.pull();
    await this.flush();
  }
  /** What the server answered to something done here: kept at once, so the page shows it. */
  private took(answer: unknown): GoalDetail {
    if (!isGoal(answer)) throw new UserError('The server gave no goal.', 'Try again in a moment.');
    const goal = { ...(answer as GoalDetail), ...clean(answer) };
    const { events: _events, follows: _follows, ...kept } = goal;
    this.keep(kept);
    this.tell([kept]);
    return goal;
  }
  /** A refusal in words for a person. When the goal is not as they saw it, the newest one is fetched. */
  private async asked<T>(run: (api: TeamApi) => Promise<T>): Promise<T> {
    const api = this.now();
    try {
      return await run(api);
    } catch (error) {
      if (!(error instanceof TeamError)) throw error;
      if (error.status === 404 || error.code === GOAL_CODES.movedOn) await this.pull();
      if (!error.status) throw this.away();
      throw new UserError(
        serverText(error.message) || 'The server refused this.',
        undefined,
        error.code,
      );
    }
  }

  // ─── What a person does ─────────────────────────────────────────────────────────────────────────

  async read(id: string): Promise<GoalDetail> {
    return this.asked(async (api) => this.took(await api.get<unknown>(`goals/${id}`)));
  }
  async add(place: string, body: Omit<GoalBody, 'id'>, id = newGoalId()): Promise<GoalDetail> {
    const goal: GoalBody = { ...bodyForTeam(body), id };
    const problem = goalProblem(goal);
    if (problem) throw bad(problem);
    return this.asked(async (api) =>
      this.took(await api.post<unknown>(`projects/${place}/goals`, goal)),
    );
  }
  async act(id: string, body: ActBody): Promise<GoalDetail> {
    return this.asked(async (api) =>
      this.took(await api.post<unknown>(`goals/${id}/act`, bodyForTeam(body))),
    );
  }
  async follow(id: string, on: boolean) {
    await this.asked((api) => api.request('PUT', `goals/${id}/follow`, { on }));
    await this.pull();
  }
  async remove(id: string) {
    await this.asked((api) => api.request('DELETE', `goals/${id}`));
    if (this.drop(id)) this.tell([]);
  }

  // ─── What an agent proposes ─────────────────────────────────────────────────────────────────────

  proposals(): Proposal[] {
    return (this.db.prepare('SELECT * FROM goal_proposals ORDER BY at').all() as Row[]).map(
      (row) => ({
        id: String(row.id),
        project: String(row.project),
        body: JSON.parse(String(row.body)) as Proposal['body'],
        agent: row.agent == null ? null : String(row.agent),
        at: Number(row.at),
      }),
    );
  }
  propose(project: string, body: Omit<GoalBody, 'id'>, agent: string | null): Proposal {
    const id = newGoalId();
    const goal = { ...bodyForTeam(body), from: 'agent' as const };
    const problem = goalProblem({ ...goal, id });
    if (problem) throw bad(problem);
    if (this.proposals().length >= 50)
      throw bad('Fifty goals wait on Today already.', 'Decide on those first.');
    this.db
      .prepare('INSERT INTO goal_proposals(id, project, body, agent, at) VALUES (?, ?, ?, ?, ?)')
      .run(id, project, JSON.stringify(goal), agent, Date.now());
    this.emit('team.goal', {});
    return this.proposals().find((one) => one.id === id)!;
  }
  /** Its person decided: it is on the board now, or nowhere. */
  settled(id: string) {
    this.db.prepare('DELETE FROM goal_proposals WHERE id = ?').run(id);
    this.emit('team.goal', {});
  }

  // ─── What this computer has to say ──────────────────────────────────────────────────────────────

  /** Goals this person has whose card says that a run works on them. */
  running(): Goal[] {
    return this.all().filter(
      (goal) => goal.owner === this.sync.me && !goal.done && goalRunNow(goal),
    );
  }
  /** Goals this person has that are at work: those a check here can say something of. */
  mine(): Goal[] {
    return this.all().filter((goal) => goal.owner === this.sync.me && !goal.done && !goal.aside);
  }
  /** What an agent that works in this project hears of: goals of its person that a command decides, the last taken first. */
  atWork(project: string): GoalAtWork[] {
    if (!this.offered()) return [];
    const place = this.placeOfProject(project);
    if (!place) return [];
    const rows = this.db
      .prepare('SELECT data FROM goals WHERE project = ? AND owner = ?')
      .all(place.id, this.sync.me) as Row[];
    return rows
      .map((row) => JSON.parse(String(row.data)) as Goal)
      .filter((goal) => columnOf(goal) === 'work')
      .sort((a, b) => (b.taken ?? 0) - (a.taken ?? 0))
      .flatMap(({ id, n, text, check }) =>
        // Between backticks it would be another command.
        check.kind === 'command' && !check.command.includes('`')
          ? [{ id, n, text, command: check.command }]
          : [],
      )
      .slice(0, GOALS_AT_WORK);
  }
  /** The run on this computer that works on a goal, and the other way round. */
  taskOf(goal: string): string | null {
    const row = this.db.prepare('SELECT task FROM goal_work WHERE goal = ?').get(goal) as
      | Row
      | undefined;
    return row?.task == null ? null : String(row.task);
  }
  goalOfTask(task: string): string | null {
    const row = this.db.prepare('SELECT goal FROM goal_runs WHERE task = ?').get(task) as
      | Row
      | undefined;
    return row ? String(row.goal) : null;
  }
  /** The row of a session's check that passed for a goal, while no commit holds what it saw. */
  seen(goal: string, check: number | null) {
    this.db.prepare('UPDATE goal_work SET seen = ? WHERE goal = ?').run(check, goal);
  }
  /** Goals of this person whose check passed on code that no commit held. */
  uncommitted(): { goal: Goal; check: number }[] {
    return (
      this.db.prepare('SELECT goal, seen FROM goal_work WHERE seen IS NOT NULL').all() as Row[]
    ).flatMap((row) => {
      const goal = this.mine().find((one) => one.id === row.goal);
      return goal ? [{ goal, check: Number(row.seen) }] : [];
    });
  }
  work(goal: string, task: string) {
    this.db
      .prepare(
        `INSERT INTO goal_work(goal, task, at) VALUES (?, ?, ?)
         ON CONFLICT(goal) DO UPDATE SET task = excluded.task, at = excluded.at`,
      )
      .run(goal, task, Date.now());
    if (task)
      this.db
        .prepare(
          `INSERT INTO goal_runs(task, goal) VALUES (?, ?)
           ON CONFLICT(task) DO UPDATE SET goal = excluded.goal`,
        )
        .run(task, goal);
  }
  /** A goal's command that a teammate wrote, on a computer that cannot isolate it: its person says yes to that first. */
  bare(goal: Goal): boolean {
    return goal.check.kind === 'command' && goal.author !== this.sync.me && !this.sandbox();
  }
  /** Say something of a goal's check. Newer words of one kind take the place of older ones that did not go yet. */
  say(goal: string, want: Want) {
    const row = this.db.prepare('SELECT want FROM goal_work WHERE goal = ?').get(goal) as
      | Row
      | undefined;
    const before = row?.want ? (JSON.parse(String(row.want)) as Want) : {};
    // Two sessions may be read in another order than they ran: the newest result counts, with its branch.
    const at = Math.max(before.passed?.at ?? 0, before.failed?.at ?? 0);
    if ((want.passed ?? want.failed) && (want.passed ?? want.failed)!.at < at) {
      const { passed: _passed, failed: _failed, branch: _branch, ...rest } = want;
      want = rest;
      if (!Object.keys(want).length) return;
    }
    const next: Want = { ...before, ...want };
    // A check that passed and one that failed take each other's place.
    if (want.passed) delete next.failed;
    if (want.failed) delete next.passed;
    this.db
      .prepare(
        `INSERT INTO goal_work(goal, want, at) VALUES (?, ?, ?)
         ON CONFLICT(goal) DO UPDATE SET want = excluded.want, at = excluded.at`,
      )
      .run(goal, JSON.stringify(next), Date.now());
    void this.flush();
  }
  private async flushOnce() {
    const api = this.api();
    if (!api) return;
    const rows = this.db
      .prepare('SELECT goal, want FROM goal_work WHERE want IS NOT NULL ORDER BY at')
      .all() as Row[];
    for (const row of rows) {
      const [goal, said] = [String(row.goal), String(row.want)];
      let want = JSON.parse(said) as Want;
      // Its project was taken off this computer while this waited: nothing of it is said from here any more.
      const known = this.get(goal);
      if (known && !this.projectHere(known)) {
        this.db.prepare('UPDATE goal_work SET want = NULL WHERE goal = ?').run(goal);
        continue;
      }
      // Results of runs were switched off while this waited: the card only stops saying that one works on it.
      if (want.run && this.sync.tellsRuns?.() === false) want = { run: null };
      try {
        const answer = await api.request<unknown>('PUT', `goals/${goal}/told`, toldNow(want));
        if (this.sync.api !== api) return;
        // Only what went: more may have been said meanwhile.
        this.db
          .prepare('UPDATE goal_work SET want = NULL WHERE goal = ? AND want = ?')
          .run(goal, said);
        this.took(answer);
      } catch (error) {
        if (this.sync.api !== api) return;
        // Not reached, or too many calls: it goes with the next sync.
        if (
          !(error instanceof TeamError) ||
          !error.status ||
          error.status === 429 ||
          error.status >= 500
        )
          return;
        this.db
          .prepare('UPDATE goal_work SET want = NULL WHERE goal = ? AND want = ?')
          .run(goal, said);
        this.log(`not told (${error.status}${error.code ? `, ${error.code}` : ''})`);
        if (error.code === GOAL_CODES.movedOn || error.status === 404) await this.pull();
      }
    }
  }
}
/** What goes, with times as how long ago: this computer's clock may be wrong. */
function toldNow({ passed, failed, ...rest }: Want): ToldBody {
  const ago = (at: number) => Math.max(0, Date.now() - at);
  const since = <T extends { at: number }>({ at, ...more }: T) => ({ ...more, ago: ago(at) });
  return {
    ...rest,
    ...(passed === undefined ? {} : { passed: passed && since(passed) }),
    ...(failed === undefined ? {} : { failed: failed && since(failed) }),
  } as ToldBody;
}
