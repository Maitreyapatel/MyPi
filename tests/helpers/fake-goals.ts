// A team's board (0.36, STEP4) in the stand-in server: in memory, and with the rules of the real one (MyPi-cloud,
// goals.ts and goal-store.ts), in the order it checks them. A test that passes here and fails there found a difference to
// mend here.
import { createHash } from 'node:crypto';
import {
  actProblem,
  FILE_LIMITS,
  filesProblem,
  GOAL_CODES,
  goalProblem,
  lookerOf,
  mayAct,
  runEnded,
  runNow,
  toldProblem,
  type ActBody,
  type FilesBody,
  type Goal,
  type GoalBody,
  type GoalDetail,
  type GoalEvent,
  type ToldBody,
} from '@mypi/protocol';

export interface GoalHost {
  people(): Map<string, { name: string }>;
  projects(): Map<
    string,
    { id: string; name: string; remote: string; personal?: boolean; team?: string }
  >;
  epoch(): string | undefined;
  role(project: string, user: string): string | null;
  now(): number;
  /** From which day names of files are taken, while they are not yet (`noFiles`). */
  filesFrom(): string | null;
  /** A live event to everyone who reads a project. */
  send(project: string, event: string, data?: object): void;
  tell(user: string, event: string, data: object): void;
}
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
const fail = (status: number, message: string, code?: string): never => {
  throw new Refused(status, message, code);
};
const movedOn = (message = 'This goal is not as you saw it. Look at it again.') =>
  fail(409, message, GOAL_CODES.movedOn);
const NO_GOAL = 'No such goal, or it is in a project you are not in.';
type Kept = Goal & { events: GoalEvent[]; follows: Set<string> };
interface Touch {
  project: string;
  path: string;
  user: string;
  at: number;
  goal: string | null;
}

export class FakeGoals {
  goals = new Map<string, Kept>();
  gone = new Map<string, { project: string; seq: number }>();
  yes = new Set<string>();
  touches = new Map<string, Touch>();
  /** Goals in one answer to `GET goals`. */
  page = 200;
  /** What computers told, call by call. */
  told: { goal: string; body: ToldBody }[] = [];
  private seq = 0;
  private numbers = new Map<string, number>();
  constructor(private host: GoalHost) {}

  copy() {
    return structuredClone({ goals: [...this.goals.values()], seq: this.seq });
  }
  restore(copy: ReturnType<FakeGoals['copy']>) {
    this.goals = new Map(
      copy.goals.filter((goal) => !this.gone.has(goal.id)).map((goal) => [goal.id, goal]),
    );
    // Numbers jump far ahead, as the real server's do.
    this.seq = copy.seq + 1_000_000_000;
    this.touches.clear();
  }
  /** The projects a person reads that can have goals. */
  private mine(user: string) {
    return [...this.host.projects().values()]
      .filter((p) => !p.personal && !/^(handbook|me):/.test(p.remote) && this.host.role(p.id, user))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  private readers(project: string) {
    return [...this.host.people()]
      .filter(([id]) => this.host.role(project, id))
      .sort(([, a], [, b]) => a.name.localeCompare(b.name))
      .map(([id]) => id);
  }
  private of(id: string, user: string): Kept {
    const goal = this.goals.get(id);
    return goal && this.host.role(goal.project, user) ? goal : fail(404, NO_GOAL);
  }
  private detail({ follows, ...goal }: Kept, user: string): GoalDetail {
    return structuredClone({ ...goal, follows: follows.has(user) });
  }
  private save(goal: Kept, next: Partial<Goal>, events: Omit<GoalEvent, 'at'>[]) {
    const at = this.host.now();
    Object.assign(goal, next, { updated: at, seq: ++this.seq });
    goal.events.push(...events.map((event) => ({ at, ...event })));
    this.host.send(goal.project, 'goal', { id: goal.id });
    return goal;
  }
  /** Someone cannot read a project any more. */
  left(project: string, user: string) {
    for (const goal of this.goals.values()) {
      if (goal.project !== project) continue;
      if (goal.offered === user) this.save(goal, { offered: null }, []);
      if (goal.owner === user) this.save(goal, goal.done ? { owner: null } : UNWORKED, []);
    }
    this.yes.delete(`${project} ${user}`);
    for (const [key, touch] of this.touches)
      if (touch.project === project && touch.user === user) this.touches.delete(key);
  }
  /** GitHub said something of the pull request of a branch, as the real server hears it. */
  pull(branch: string, pull: NonNullable<Goal['pull']>) {
    for (const goal of this.goals.values())
      if (goal.branch === branch && goal.owner && !goal.done)
        this.save(
          goal,
          {
            pull,
            ...(pull.state === 'merged'
              ? { done: { at: this.host.now(), how: 'merged' as const }, run: runEnded(goal) }
              : {}),
          },
          [{ what: pull.state === 'open' ? 'opened' : pull.state, who: null, pull: pull.number }],
        );
  }

  handle(
    user: string,
    method: string,
    parts: string[],
    body: Record<string, unknown>,
    url: URL,
  ): [number, unknown] | null {
    try {
      const answer = this.route(user, method, parts, body, url);
      return answer === undefined ? null : [200, answer];
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return [
        error.status,
        { error: { message: error.message, ...(error.code ? { code: error.code } : {}) } },
      ];
    }
  }
  private route(
    user: string,
    method: string,
    parts: string[],
    body: Record<string, unknown>,
    url: URL,
  ): unknown {
    const [first, id = '', what, last] = parts;
    if (first === 'goals' && method === 'GET' && !id) return this.list(user, url);
    if (first === 'files' && method === 'GET') return this.files(user);
    if (first === 'projects' && what === 'goals' && method === 'POST')
      return this.add(user, id, body);
    if (first === 'projects' && what === 'files' && last === 'yes' && method === 'PUT') {
      this.need(user, id);
      if (typeof body.on !== 'boolean') fail(400, 'Send { on: true } or { on: false }.');
      if (body.on) this.needOpen();
      const key = `${id} ${user}`;
      if (body.on) this.yes.add(key);
      else {
        this.yes.delete(key);
        for (const [at, touch] of this.touches)
          if (touch.project === id && touch.user === user) this.touches.delete(at);
      }
      this.host.send(id, 'files');
      return { ok: true };
    }
    if (first === 'projects' && what === 'files' && method === 'POST')
      return this.names(user, id, body);
    if (first !== 'goals' || !id) return undefined;
    const goal = this.of(id, user);
    if (method === 'GET' && !what) return this.detail(goal, user);
    if (method === 'POST' && what === 'act') return this.detail(this.act(goal, user, body), user);
    if (method === 'PUT' && what === 'told') return this.detail(this.tell(goal, user, body), user);
    if (method === 'PUT' && what === 'follow') {
      if (typeof body.on !== 'boolean') fail(400, 'Send { on: true } or { on: false }.');
      if (body.on) goal.follows.add(user);
      else goal.follows.delete(user);
      this.host.tell(user, 'goal', { project: goal.project, id });
      return { ok: true };
    }
    if (method === 'DELETE' && !what) {
      if (!mayAct('delete', goal, this.person(goal, user)))
        fail(403, 'Only an owner of the project deletes a goal that somebody has.');
      this.goals.delete(id);
      this.gone.set(id, { project: goal.project, seq: ++this.seq });
      this.host.send(goal.project, 'goal', { id });
      return { ok: true };
    }
    return undefined;
  }
  private person = (goal: Goal, user: string) => ({
    id: user,
    leads: this.host.role(goal.project, user) === 'owner',
  });
  private need(user: string, project: string) {
    if (!this.host.role(project, user)) fail(404, 'No such project, or you are not a member.');
    if (!this.mine(user).some((p) => p.id === project))
      fail(409, 'Only a project of a team has this.');
  }
  private list(user: string, url: URL) {
    const since = Number(url.searchParams.get('since') ?? 0) || 0;
    const projects = this.mine(user);
    const places = projects.map((p) => ({
      id: p.id,
      name: p.name,
      leads: this.host.role(p.id, user) === 'owner',
      people: this.readers(p.id),
    }));
    const names = (ids: (string | null | undefined)[]) =>
      Object.fromEntries(
        ids.flatMap((one) =>
          one && this.host.people().has(one) ? [[one, this.host.people().get(one)!.name]] : [],
        ),
      );
    const reads = createHash('sha256')
      .update(JSON.stringify([places, names(places.flatMap((p) => p.people))]))
      .digest('hex')
      .slice(0, 16);
    const known = url.searchParams.get('reads') === reads;
    const ids = new Set(projects.map((p) => p.id));
    const rows = [
      ...[...this.goals.values()].map((goal) => ({
        id: goal.id,
        project: goal.project,
        seq: goal.seq,
        goal,
      })),
      ...[...this.gone].map(([id, gone]) => ({ id, ...gone, goal: null })),
    ]
      .filter((row) => ids.has(row.project) && row.seq > since)
      .sort((a, b) => a.seq - b.seq);
    const page = rows.slice(0, this.page);
    const goals = page.flatMap(({ goal }) => {
      if (!goal) return [];
      const { events: _events, follows: _follows, ...one } = goal;
      return [structuredClone(one)];
    });
    return {
      goals,
      gone: page.filter((row) => !row.goal).map((row) => row.id),
      people: {
        ...names(
          goals.flatMap((g) => [
            g.author,
            g.owner,
            g.offered,
            g.passed?.by,
            g.done?.by,
            g.aside?.by,
            lookerOf(g),
          ]),
        ),
        ...(known ? {} : names(places.flatMap((p) => p.people))),
      },
      news: [...this.goals.values()]
        .filter((g) => g.done && !g.aside && g.follows.has(user) && ids.has(g.project))
        .map((g) => g.id),
      cursor: page.at(-1)?.seq ?? since,
      more: rows.length > this.page,
      reads,
      ...(known ? {} : { places }),
      epoch: this.host.epoch() ?? '',
    };
  }
  private add(user: string, project: string, body: Record<string, unknown>) {
    if (!this.host.role(project, user)) fail(404, 'No such project, or you are not a member.');
    const problem = goalProblem(body);
    if (problem) fail(400, problem);
    const made = body as unknown as GoalBody;
    const there = this.goals.get(made.id);
    if (there) {
      if (there.author !== user || there.project !== project)
        fail(409, 'There is another goal with this id.');
      return this.detail(there, user);
    }
    if (this.gone.has(made.id)) fail(409, 'This goal was deleted.');
    const place = this.mine(user).find((p) => p.id === project);
    if (!place) fail(409, 'Only a project of a team has a board. Share it with your team first.');
    if (made.offer === user) fail(400, 'That is you. Take it instead.');
    if (made.offer && !this.host.role(project, made.offer))
      fail(400, 'That person is not in this project.');
    if (made.check.kind === 'look' && made.check.who && !this.host.role(project, made.check.who))
      fail(400, 'Who looks at it has to be in this project.');
    const n = (this.numbers.get(project) ?? 0) + 1;
    this.numbers.set(project, n);
    const at = this.host.now();
    const goal: Kept = {
      id: made.id,
      project,
      n,
      text: made.text.trim(),
      why: made.why?.trim() ?? null,
      check: made.check,
      from: made.from ?? 'person',
      author: user,
      owner: made.take ? user : null,
      offered: made.offer ?? null,
      taken: made.take ? at : null,
      run: null,
      branch: null,
      passed: null,
      failed: null,
      pull: null,
      done: null,
      aside: null,
      created: at,
      updated: at,
      seq: ++this.seq,
      follows: new Set(),
      events: [
        { at, what: 'made', who: user },
        ...(made.take ? [{ at, what: 'take' as const, who: user }] : []),
        ...(made.offer ? [{ at, what: 'offer' as const, who: user, to: made.offer }] : []),
      ],
    };
    this.goals.set(goal.id, goal);
    this.host.send(project, 'goal', { id: goal.id });
    return this.detail(goal, user);
  }
  private act(goal: Kept, user: string, raw: Record<string, unknown>) {
    const problem = actProblem(raw);
    if (problem) fail(400, problem);
    const body = raw as unknown as ActBody;
    const looker = lookerOf(goal);
    const looks = !looker || !!this.host.role(goal.project, looker);
    if (!mayAct(body.act, goal, this.person(goal, user), looks)) movedOn();
    const at = this.host.now();
    const did = (next: Partial<Goal>, more: Partial<GoalEvent> = {}) =>
      this.save(goal, next, [{ what: body.act, who: user, ...more }]);
    switch (body.act) {
      case 'take':
        return did({ owner: user, offered: null, taken: at, run: null });
      case 'offer':
        if (body.to === goal.owner) fail(400, 'It is theirs already.');
        if (!this.host.role(goal.project, body.to!))
          fail(400, 'That person is not in this project.');
        return did({ offered: body.to! }, { to: body.to! });
      case 'refuse':
        return did({ offered: null });
      case 'free':
        return did(UNWORKED);
      case 'aside':
        return did({ aside: { at, by: user }, offered: null });
      case 'back':
        return did({ aside: null });
      case 'done':
        return did({ done: { at, how: 'said', by: user }, offered: null, run: runEnded(goal) });
      case 'again':
        return did({
          ...{ done: null, passed: null, failed: null, branch: null, pull: null },
          ...(goal.owner && this.host.role(goal.project, goal.owner)
            ? { taken: at }
            : { owner: null, taken: null }),
        });
      case 'good':
        if (goal.pull?.state === 'open' && body.saw !== goal.pull.head)
          movedOn('A new commit came since you looked. Look at it again.');
        return did({
          passed: { how: 'look', at, by: user, ...(goal.pull ? { commit: goal.pull.head } : {}) },
          failed: null,
        });
      case 'not-good':
        return did({ passed: null, failed: { at } });
      case 'edit':
        return did({
          text: body.text?.trim() ?? goal.text,
          why: body.why === undefined ? goal.why : (body.why?.trim() ?? null),
          check: body.check ?? goal.check,
        });
    }
  }
  private tell(goal: Kept, user: string, raw: Record<string, unknown>) {
    const problem = toldProblem(raw);
    if (problem) fail(400, problem);
    const body = raw as unknown as ToldBody;
    this.told.push({ goal: goal.id, body: structuredClone(body) });
    if (goal.owner !== user || goal.done) movedOn();
    if (goal.check.kind === 'look' && (body.passed || body.failed))
      fail(400, 'Someone looks at this goal. No computer can say that it is done.');
    const { passed, failed, run, branch } = body;
    const { check } = goal;
    if (check.kind === 'number' && passed) {
      if (passed.value === undefined) fail(400, 'Say which number was reached.');
      const lower = check.direction === 'lower';
      const at = (than: number) => (lower ? passed.value! < than : passed.value! > than);
      const fine =
        check.target !== null
          ? at(check.target) || passed.value === check.target
          : check.now === null || at(check.now);
      if (!fine) fail(400, 'That number is not what the goal asks for.');
    }
    if (run?.ended && goal.run && goal.run.uid !== run.uid) return goal;
    if (!run && branch != null && branch !== goal.branch && goal.pull?.state === 'open')
      return goal;
    const next: Partial<Goal> = {};
    const events: Omit<GoalEvent, 'at'>[] = [];
    if (run !== undefined) {
      if (run && !run.ended && run.uid !== goal.run?.uid) events.push({ what: 'run', who: null });
      if (runNow(goal) && (!run || run.ended)) events.push({ what: 'run-ended', who: null });
      next.run = run;
    }
    const newest = Math.max(goal.taken ?? 0, goal.passed?.at ?? 0, goal.failed?.at ?? 0);
    const time = (ago: number) => this.host.now() - ago;
    const since = (ago: number) => Math.max(goal.taken ?? 0, time(ago));
    const older = (ago: number) => time(ago) < newest - 5_000;
    const last = goal.passed;
    const again =
      !!passed &&
      last?.how === passed.how &&
      last.value === passed.value &&
      (!last.commit || !passed.commit || last.commit === passed.commit) &&
      Math.abs(last.at - time(passed.ago)) < 10_000;
    const late = (!!failed && older(failed.ago)) || (!!passed && !again && older(passed.ago));
    if (failed && !late) {
      const { ago, value } = failed;
      if (value !== undefined && value !== goal.failed?.value)
        events.push({ what: 'number', who: null, value });
      else if (value === undefined && !goal.failed) events.push({ what: 'failed', who: null });
      next.failed = { at: since(ago), ...(value === undefined ? {} : { value }) };
      next.passed = null;
    } else if (failed === null) next.failed = null;
    if (passed && !late) {
      const { ago, how, commit, of, value } = passed;
      if (!again)
        events.push({ what: 'passed', who: null, ...(value === undefined ? {} : { value }) });
      next.passed = {
        how,
        at: again ? last.at : since(ago),
        ...(commit ? { commit } : again && last.commit ? { commit: last.commit } : {}),
        ...(of ? { of } : {}),
        ...(value === undefined ? {} : { value }),
      };
      next.failed = null;
    } else if (passed === null) next.passed = null;
    if (branch !== undefined && branch !== goal.branch && !late)
      Object.assign(next, { branch, pull: null });
    return this.save(goal, next, events);
  }
  private needOpen() {
    const from = this.host.filesFrom();
    if (from) fail(409, `Names of files can go here from ${from} on. The privacy page says why.`);
  }
  private names(user: string, project: string, raw: Record<string, unknown>) {
    this.need(user, project);
    this.needOpen();
    const problem = filesProblem(raw);
    if (problem) fail(400, problem);
    const { files, goal } = raw as unknown as FilesBody;
    if (!this.yes.has(`${project} ${user}`))
      fail(409, 'You have not said yes to this for the project.');
    if (goal && this.goals.get(goal)?.project !== project)
      fail(400, 'There is no such goal in this project.');
    for (const { path, ago } of files)
      if (ago < FILE_LIMITS.keepMs)
        this.touches.set(`${project} ${user} ${path}`, {
          project,
          path,
          user,
          at: this.host.now() - ago,
          goal: goal ?? null,
        });
    this.host.send(project, 'files');
    return { ok: true };
  }
  private files(user: string) {
    const from = this.host.filesFrom();
    if (from) return { yes: [], files: [], people: {}, from };
    const said = this.mine(user).filter((p) => this.yes.has(`${p.id} ${user}`));
    const ids = new Set(said.map((p) => p.id));
    const files = [...this.touches.values()]
      .filter(
        (t) => ids.has(t.project) && t.user !== user && this.host.now() - t.at < FILE_LIMITS.keepMs,
      )
      .sort((a, b) => b.at - a.at)
      .map(({ at, ...touch }) => ({ ...touch, ago: Math.max(0, this.host.now() - at) }));
    return {
      yes: said.map((p) => ({
        project: p.id,
        others: [...this.yes].filter(
          (key) => key.startsWith(`${p.id} `) && key !== `${p.id} ${user}`,
        ).length,
      })),
      files,
      people: Object.fromEntries(
        files.map(({ user: who }) => [who, this.host.people().get(who)?.name ?? '']),
      ),
    };
  }
}
const UNWORKED: Partial<Goal> = {
  owner: null,
  offered: null,
  taken: null,
  run: null,
  branch: null,
  passed: null,
  failed: null,
  pull: null,
};
