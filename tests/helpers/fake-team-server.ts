// A stand-in sync server for client tests: everything in memory, no sign-up pages, no storage.
// It decides with the same merge function as real servers (@mypi/protocol), so the rules cannot drift.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  API_HEADER,
  cardStatus,
  CLOCK_AHEAD,
  EVIDENCE_NOT_PUSHED,
  evidenceProblem,
  heldAfterMove,
  isAhead,
  keyKind,
  LEGACY_KINDS,
  LIMITS,
  LONG_AGO,
  mergeOp,
  newerWord,
  NOT_READ,
  noteUseProblem,
  OP_ID,
  OWN_KEYS,
  PERSONAL_KEYS,
  projectMark,
  SWITCHED_OFF,
  switchesProblem,
  TEAM_API,
  TEAM_API_OLDEST,
  type CardStatus,
  type CardWhy,
  type EvidencePostBody,
  type Evidence,
  type LiveCard,
  type NoteUseCount,
  type NoteUseSum,
  type PushOp,
  type PushResult,
  type Said,
  type SwitchesBody,
  type SwitchWord,
  type TeamRecord,
} from '@mypi/protocol';
import { FakeLinks } from './fake-links.js';
import { isWhole, personProblem, projectName, teamProblem } from './fake-names.js';
import { FakeGoals } from './fake-goals.js';
import { AHEAD_SAID, FakeThreads } from './fake-threads.js';

interface Person {
  id: string;
  name: string;
  email: string;
  token: string;
}
interface Project {
  id: string;
  name: string;
  remote: string;
  members: Map<string, { role: 'owner' | 'member'; joined: number }>;
  /** A private workspace: nothing waits for a teammate's OK. */
  personal?: boolean;
  /** The workspace it belongs to (servers with workspaces). */
  team?: string;
  /** Merged into this project (0.25): its records are there now. */
  mergedInto?: string;
}
interface Workspace {
  id: string;
  slug: string;
  name: string;
  personal: boolean;
  members: Map<string, 'owner' | 'member'>;
}
/** Evidence of version 2 (0.34), which a server without `evidence-2` refuses. */
const isVersion2 = (value: unknown) =>
  !!value && typeof value === 'object' && (value as { v?: unknown }).v === 2;
/** A person's evidence card for one branch, as a server that posts them holds it (0.33). */
export interface HeldCard {
  project: string;
  author: string;
  branch: string;
  evidence: Evidence;
  now: EvidencePostBody['now'];
  state: 'posted' | 'waiting';
  status: CardStatus | null;
  why: CardWhy[];
  pr: number | null;
  url: string | null;
  head: string | null;
  marked: boolean;
  /** The sign-in (token) that sent its evidence: a repeat must come from another (0.33). */
  device?: string;
}
/** A pull request on the code host, as the GitHub App would tell the server about it. */
export interface Pull {
  number: number;
  /** Its newest commit, and every commit in it. */
  head: string;
  commits: string[];
  /** It comes from a fork: MyPi posts nothing on it. */
  fork?: boolean;
}
const FORK =
  'That pull request comes from a fork. MyPi posts cards only on branches of the repository itself.';
const REPEAT_VERDICTS = ['confirmed', 'not confirmed', 'worse', 'incomplete', 'passed', 'failed'];
const measured = (value: unknown) =>
  value === null || (typeof value === 'number' && Number.isFinite(value));
const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2_000_000_000;
/** Why a repeat's body cannot be taken, or null: the server's own checks and sentences. */
function repeatProblem(body: Record<string, unknown>): string | null {
  if (!whole(body.pr)) return 'Give the pull request as a whole number.';
  if (
    typeof body.head !== 'string' ||
    !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(body.head.toLowerCase())
  )
    return 'Give the commit the repeat measured.';
  const repeat = body.repeat;
  if (!repeat || typeof repeat !== 'object' || Array.isArray(repeat))
    return 'Say what the repeat measured.';
  if (Object.keys(repeat).sort().join() !== 'at,base,head,noise,verdict')
    return 'Say what the repeat measured.';
  const r = repeat as Record<string, unknown>;
  if (!measured(r.base) || !measured(r.head) || !measured(r.noise))
    return 'A measured value of the repeat is not a number.';
  if (typeof r.noise === 'number' && r.noise < 0)
    return 'The noise of a repeat cannot be negative.';
  if (!REPEAT_VERDICTS.includes(r.verdict as string))
    return 'The verdict of the repeat is not one MyPi knows.';
  if (typeof r.at !== 'number' || !Number.isFinite(r.at)) return 'Say when the repeat ran.';
  return null;
}
export interface Seen {
  method: string;
  path: string;
  body: Record<string, unknown>;
}
const id = (prefix: string) => `${prefix}_${randomBytes(6).toString('base64url')}`;
const cursors = (text: string) =>
  Object.fromEntries(
    text
      .split(',')
      .filter(Boolean)
      .map((pair) => {
        const at = pair.lastIndexOf(':');
        return [pair.slice(0, at), Number(pair.slice(at + 1)) || 0];
      }),
  );

export class FakeTeamServer {
  /** Remote use: memories linked from computers, and their streams. */
  links = new FakeLinks();
  people = new Map<string, Person>();
  projects = new Map<string, Project>();
  records = new Map<string, TeamRecord>();
  /** Workspaces, when the stand-in plays a server that has them. */
  teams = new Map<string, Workspace>();
  /** Every request received, for tests that check what a client sends. */
  seen: Seen[] = [];
  /** The sign-ins ended with `auth/revoke`, by their token. */
  revoked: string[] = [];
  /** Play a proxy that holds the live channel back: it opens and nothing ever arrives. */
  holdEvents = false;
  /** Who the next sign-in from a computer is approved as (the person "at the browser"). */
  nextSignIn: string | null = null;
  /** The data epoch sent with pulls (a server from 0.15.2 on); changes on a restore. */
  epoch: string | undefined = undefined;
  /** Play a server that turns this client away as too old (HTTP 426). */
  tooOld = false;
  /** Play a server from before 0.20: no other keys, no `me:` project, no handbooks (API 2). */
  legacy = false;
  /** Play a server from before 0.22: no `topics` feature and no `PUT /v1/topics`. */
  noTopics = false;
  /** A server from before 0.23: run records may not say which agent did them. */
  noRunAgent = false;
  /** A server from before 0.25: projects that sync cannot be merged. */
  noMerge = false;
  /** Notes that are out of use go along into a team, as before 0.35.7. */
  takesAll = false;
  /** What a note said last that stayed behind (0.35.7), by its place: for its person's other computers. */
  private lastSaid = new Map<string, Pick<TeamRecord, 'version' | 'data'>>();
  /** A server from before 0.26: no hand-offs. */
  noHandoff = false;
  /** A server from before 0.29: run records may not say their kind. */
  noRunKind = false;
  /**
   * A server from before 0.30: run records may not carry what was tried. Like such a server, it
   * refuses a run record with that field.
   */
  noRunTried = false;
  /**
   * A server from before 0.33: run records may not carry evidence. Like such a server, it refuses
   * a run record with that field.
   */
  noRunEvidence = false;
  /** A server from before 0.33: it posts no evidence cards (no `evidence-post`, no routes). */
  noEvidencePost = false;
  /**
   * A server from before 0.34: notes may not say where they apply. Like such a server, it refuses
   * a note with `paths`.
   */
  noNotePaths = false;
  /** A server from before 0.34: it takes no counts of use and gives no sums (no `note-use`). */
  noNoteUse = false;
  /**
   * A server from before 0.34: evidence is version 1 only (no `evidence-2`). Like such a server,
   * it refuses version 2, in a card and in a run record.
   */
  noEvidence2 = false;
  /**
   * A server from before 0.35: it takes no page and no rules of anyone's MyPi (no `agent-page`).
   * Like such a server, it refuses records of kind `agent`.
   */
  noAgentPage = false;
  /** A server from before 0.39, or MyPi Cloud before the day it keeps experts: no `experts`, and it refuses them. */
  noExperts = false;
  /**
   * A server from before 0.35.8: it holds no switches (no `switches`, no route), so whoever works in a project
   * that another computer switched off brings it back.
   */
  noSwitches = false;
  /** A server where this person has switched as many projects as fit: it refuses one more. */
  fullSwitches = false;
  /** The last word of each person about a project, by `projectMark` (0.35.8), and how far its versions in `me:` went. */
  switches = new Map<string, Map<string, SwitchWord & { floor?: number }>>();
  /** What time it is on the server, when a test turns the clock of the computers: all are one process. */
  now = () => Date.now();
  /** A server from before 0.35: no threads (no `threads`, and none of their routes). */
  noThreads = false;
  /** Threads between two people of a team, through their MyPis (0.35). */
  threads = new FakeThreads({
    people: () => this.people,
    projects: () => this.projects,
    records: () => this.records,
    epoch: () => this.epoch,
    team: (key) => this.findTeam(key),
    role: (project, user) => this.role(project, user),
    now: () => this.now(),
    tell: (user, event, data) => {
      for (const s of this.streams)
        if (s.user === user) s.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
  });
  /** A server from before 0.36: no board (no `goals`, no `files`, and none of their routes). */
  noGoals = false;
  /** One that has a board and does not take names of files yet, as MyPi Cloud before the day it named. */
  noFiles = false;
  /** A team's board (0.36). */
  goals = new FakeGoals({
    people: () => this.people,
    projects: () => this.projects,
    epoch: () => this.epoch,
    role: (project, user) => this.role(project, user),
    now: () => this.now(),
    filesFrom: () => (this.noFiles ? '13 January 2027' : null),
    send: (project, event, data) => this.send(project, event, data),
    tell: (user, event, data) => {
      for (const s of this.streams)
        if (s.user === user) s.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
  });
  /**
   * Play a server that goes away in the middle of a call: `before` it did anything, or `after`, so that
   * what it did stands and the caller never hears of it. `hold`: it takes the call and never answers.
   */
  cut: ((method: string, path: string) => 'before' | 'after' | 'hold' | null) | null = null;
  /** More sign-ins of the same person: each is another computer, with a token of its own. */
  private computers = new Map<string, string>();
  addComputer(user: string): string {
    const token = `mpt_fake_${randomBytes(12).toString('hex')}`;
    this.computers.set(token, user);
    return token;
  }
  /**
   * Each signed-in computer's counts for shared notes (0.34): `${token}` → note uid → counts.
   * Only sums ever leave the server.
   */
  noteUse = new Map<string, Map<string, { reached: number; cited: number }>>();
  /** How often a reviewer said each note again (by uid), as a review's `/mypi again` would. */
  saidAgain = new Map<string, number>();
  /** The live note with this uid in a project that is not private, if the caller can read it. */
  private sharedNote(uid: string, user: string): TeamRecord | undefined {
    const record = [...this.records.values()].find(
      (r) => r.kind === 'note' && r.uid === uid && !r.deleted,
    );
    const project = record && this.projects.get(record.project);
    return project && !project.personal && this.role(project.id, user) ? record : undefined;
  }
  /** The sums for the notes of these projects that have any: never one computer's counts. */
  private useSums(projects: Set<string>): NoteUseSum[] {
    const sums = new Map<string, NoteUseSum>();
    const add = (uid: string, part: Partial<NoteUseSum>) => {
      const record = [...this.records.values()].find(
        (r) => r.kind === 'note' && r.uid === uid && !r.deleted,
      );
      if (!record || !projects.has(record.project)) return;
      const sum = sums.get(uid) ?? { uid, reached: 0, cited: 0, again: 0 };
      sum.reached += part.reached ?? 0;
      sum.cited += part.cited ?? 0;
      sum.again += part.again ?? 0;
      sums.set(uid, sum);
    };
    for (const counts of this.noteUse.values())
      for (const [uid, c] of counts) add(uid, { reached: c.reached, cited: c.cited });
    for (const [uid, again] of this.saidAgain) add(uid, { again });
    return [...sums.values()];
  }
  /** Open pull requests, by `${project} ${branch}` (the server project's id). */
  pulls = new Map<string, Pull>();
  /** The evidence cards the server holds, by `${project} ${author} ${branch}`. */
  cards = new Map<string, HeldCard>();
  /** Refuse the next post of evidence with this status, sentence and code. */
  refuseEvidence: { status: number; message: string; code?: string } | null = null;
  /** A server that lies about where it posted (0.33): the address it gives for a pull request. */
  pullAddress: ((remote: string, pr: number) => string) | null = null;
  /** Repeats the server took at `POST /v1/projects/:id/evidence/repeat` (0.33, STEP1 E7). */
  repeats: Record<string, unknown>[] = [];
  /** Cards and repeats one person, and one pull request, may send in an hour (shared). */
  cardLimits = { person: 30, pull: 20 };
  private spent = new Map<string, number>();
  /** Play a server that does not post on this repository (no App, or not covered). */
  notServed = false;
  /** Count one more card or repeat against a limit; true once it is passed. */
  private over(key: string, max: number) {
    const n = (this.spent.get(key) ?? 0) + 1;
    this.spent.set(key, n);
    return n > max;
  }
  /** A pull request opens for a branch: the cards waiting for it are posted. */
  openPull(project: string, branch: string, number: number, head: string, commits = [head]) {
    this.pulls.set(`${project} ${branch}`, { number, head, commits });
    for (const card of this.cards.values())
      if (card.project === project && card.branch === branch) {
        this.judge(card);
        this.tell(card);
      }
  }
  /** A push to a pull request after its card's commit: the server marks the card partial itself. */
  markPartial(project: string, branch: string, head: string) {
    const pull = this.pulls.get(`${project} ${branch}`);
    if (!pull) return;
    Object.assign(pull, { head, commits: [...pull.commits, head] });
    for (const card of this.cards.values())
      if (card.project === project && card.branch === branch && card.state === 'posted') {
        this.judge(card);
        card.marked = card.status === 'partial';
        this.tell(card);
      }
  }
  /** Judge a card against its pull request, if it has one: the computer's reasons and the server's. */
  private judge(card: HeldCard) {
    const pull = this.pulls.get(`${card.project} ${card.branch}`);
    if (!pull) return Object.assign(card, { state: 'waiting', status: null, why: [], pr: null });
    const here = cardStatus(card.evidence, { by: 'computer', ...card.now });
    const there = cardStatus(card.evidence, { by: 'server', head: pull.head, after: null });
    const why = [...new Set([...here.why, ...there.why])];
    const status: CardStatus =
      here.status === 'none' || there.status === 'none'
        ? 'none'
        : why.length
          ? 'partial'
          : 'complete';
    const remote = this.projects.get(card.project)?.remote ?? '';
    return Object.assign(card, {
      state: 'posted',
      status,
      why,
      pr: pull.number,
      url: this.pullAddress?.(remote, pull.number) ?? `https://${remote}/pull/${pull.number}`,
      head: pull.head,
    });
  }
  private tell(card: HeldCard) {
    const { project: _project, evidence: _evidence, now: _now, why: _why, ...event } = card;
    this.send(card.project, 'evidence', event);
  }
  /** Each signed-in computer's topics: `${token} ${project}` → note uid → name (0.22). */
  topics = new Map<string, Map<string, { name: string; position?: number }>>();
  /** The topics one person's computer (by token) sent for a project. */
  topicsOf(token: string, project: string): Record<string, string> {
    return Object.fromEntries(
      [...(this.topics.get(`${token} ${project}`) ?? new Map()).entries()].map(([uid, t]) => [
        uid,
        t.name,
      ]),
    );
  }
  /** The client releases this server knows of (servers from 0.16 on). */
  client: { latest: string; minimum: string; download: string } | undefined = undefined;
  /** What a backup would hold now. */
  copy() {
    return {
      records: structuredClone([...this.records.entries()]),
      threads: this.threads.copy(),
      goals: this.goals.copy(),
      seq: this.seq,
    };
  }
  /** Put a copy back, as `mypi-cloud restore` does: numbers jump ahead and the epoch changes. */
  restore(copy: ReturnType<FakeTeamServer['copy']>) {
    this.records = new Map(copy.records);
    this.lastSaid.clear();
    this.threads.restore(copy.threads);
    this.goals.restore(copy.goals);
    this.seq = Math.max(this.seq, copy.seq) + 1_000_000_000;
    this.applied.clear();
    this.epoch = `restored-${this.seq}`;
  }
  base = '';
  private seq = 0;
  private applied = new Map<string, PushResult>();
  private liveCards = new Map<string, LiveCard>();
  private grants = new Map<string, string>();
  private streams = new Set<{ user: string; res: ServerResponse }>();
  private server = createServer((req, res) => void this.handle(req, res));
  constructor(
    readonly name = 'Acme',
    /** `privateWorkspaces`: every account gets one, and a new project lands there. */
    readonly options: {
      privateWorkspaces?: boolean | undefined;
      noRemote?: boolean | undefined;
    } = {},
  ) {}

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    this.base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    return this;
  }
  async close() {
    for (const s of this.streams) s.res.end();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  /** A new account; returns its sign-in token. */
  addPerson(name: string, email: string) {
    const problem = personProblem(name);
    if (problem) throw new Error(problem);
    const person = {
      id: id('u'),
      name,
      email,
      token: `mpt_fake_${randomBytes(12).toString('hex')}`,
    };
    this.people.set(person.id, person);
    if (this.options.privateWorkspaces) this.addTeam(person.id, 'Private', true);
    return person;
  }
  addMember(project: string, user: string, role: 'owner' | 'member' = 'member') {
    this.projects.get(project)?.members.set(user, { role, joined: Date.now() });
    this.send(project, 'member');
  }
  addTeam(owner: string, name: string, personal = false) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const team: Workspace = {
      id: id('t'),
      slug: personal ? `${slug}-${owner.slice(-4)}` : slug,
      name,
      personal,
      members: new Map([[owner, 'owner']]),
    };
    this.teams.set(team.id, team);
    return team;
  }
  /** Put someone in a team: they become a member of each of its projects. */
  joinTeam(team: string, user: string) {
    this.teams.get(team)?.members.set(user, 'member');
    for (const p of this.projects.values())
      if (p.team === team && !p.members.has(user)) this.addMember(p.id, user);
  }

  /** Someone leaves a team: its projects, their threads there and their MyPi's switch go. */
  leaveTeam(team: string, user: string) {
    this.teams.get(team)?.members.delete(user);
    for (const p of this.projects.values())
      if (p.team === team && p.members.delete(user)) {
        this.goals.left(p.id, user);
        this.send(p.id, 'member');
      }
    this.threads.left(team, user);
  }

  private findTeam(key: unknown) {
    return [...this.teams.values()].find((t) => t.id === key || t.slug === key);
  }
  private teamsOf(user: string) {
    return [...this.teams.values()]
      .filter((t) => t.members.has(user))
      .sort((a, b) => Number(b.personal) - Number(a.personal))
      .map((t) => ({
        id: t.id,
        slug: t.slug,
        name: t.name,
        personal: t.personal,
        role: t.members.get(user)!,
      }));
  }
  private role(project: string, user: string): 'owner' | 'member' | null {
    const p = this.projects.get(project);
    if (!p) return null;
    // A team's handbook is for everyone in the team, and for guests of one of its projects; the
    // team's owners act as the handbook's owners.
    if (keyKind(p.remote) === 'handbook') {
      const role = this.teams.get(p.team ?? '')?.members.get(user);
      if (role) return role === 'owner' ? 'owner' : 'member';
      const guest = [...this.projects.values()].some(
        (q) => q.team === p.team && q.id !== p.id && q.members.has(user),
      );
      return guest ? 'member' : null;
    }
    return p.members.get(user)?.role ?? null;
  }
  private mine(user: string, api = TEAM_API, merged = false) {
    return [...this.projects.values()]
      .filter((p) => this.role(p.id, user))
      .filter((p) => merged || !p.mergedInto)
      .filter((p) => api >= 3 || keyKind(p.remote) === 'address')
      .map((p) => p.id);
  }
  private personalTeam(user: string) {
    return [...this.teams.values()].find((t) => t.personal && t.members.has(user));
  }
  /** Your own project, in your private workspace (made on first use, as `me` does). */
  ensureMe(user: string) {
    const home = this.personalTeam(user);
    if (!home) return null;
    const found = [...this.projects.values()].find((p) => p.team === home.id && p.remote === 'me:');
    if (found) return found;
    const project: Project = {
      id: id('p'),
      name: 'Me',
      remote: 'me:',
      members: new Map([[user, { role: 'owner' as const, joined: Date.now() }]]),
      team: home.id,
      personal: true,
    };
    this.projects.set(project.id, project);
    return project;
  }
  /** A team's handbook (made on first use). */
  ensureHandbook(team: Workspace) {
    const key = `handbook:${team.id}`;
    const found = [...this.projects.values()].find((p) => p.team === team.id && p.remote === key);
    if (found) return found;
    const project: Project = {
      id: id('p'),
      name: `${team.name} handbook`,
      remote: key,
      members: new Map(),
      team: team.id,
      personal: false,
    };
    this.projects.set(project.id, project);
    return project;
  }
  private info(project: string, user: string) {
    const p = this.projects.get(project);
    return p
      ? {
          id: p.id,
          name: p.name,
          remote: p.remote,
          role: this.role(project, user),
          members:
            keyKind(p.remote) === 'handbook'
              ? (this.teams.get(p.team ?? '')?.members.size ?? 0)
              : p.members.size,
          ...(p.team ? { team: p.team, personal: !!p.personal } : {}),
          ...(p.mergedInto ? { mergedInto: p.mergedInto } : {}),
        }
      : null;
  }
  private isOff(user: string, key: string) {
    return !this.noSwitches && !!this.switches.get(user)?.get(projectMark(user, key))?.off;
  }
  private switchesOf(user: string) {
    const all = [...(this.switches.get(user)?.values() ?? [])];
    const words = all.map(({ mark, off, at }) => ({ mark, off, at }));
    return { words, now: this.now(), epoch: this.epoch ?? 'first' };
  }
  /** A project that a team of theirs has is that team's: their notes and summaries of it go to `me:` as ever. */
  private isOffInMe(user: string, key: string) {
    return this.isOff(user, key) && !this.aTeamHas(user, projectMark(user, key));
  }
  private aTeamHas(user: string, mark: string) {
    return [...this.projects.values()].some(
      (p) => !p.personal && !!this.role(p.id, user) && projectMark(user, p.remote) === mark,
    );
  }
  /** Off: those projects leave the private workspace, and what `me:` has of them, with nothing left to hear of. */
  /** Null: it would delete what that computer has not read (`seen`). Then nothing is done. */
  private setSwitches(user: string, { words, records = [], seen = {} }: SwitchesBody) {
    const before = this.switches.get(user);
    const mine = new Map(before);
    this.switches.set(user, mine);
    const home = this.personalTeam(user);
    const own = () =>
      [...this.projects.values()].filter((p) => p.team === home?.id && !p.mergedInto);
    const there = own().filter((p) => p.remote !== 'me:');
    const live = new Set(there.map((p) => projectMark(user, p.remote)));
    const going = new Set<string>();
    const say = ({ mark, off, ago, hold }: Said): boolean => {
      if (off && hold && live.has(mark)) return false;
      const t = this.now();
      const row = mine.get(mark) ?? null;
      const had = row && row.at <= t ? row : null;
      const at = ago === null ? LONG_AGO : ago < 1 ? Math.max(t, (had?.at ?? 0) + 1) : t - ago;
      const word = { mark, off, at };
      if (newerWord<SwitchWord>(had, word) !== word) return had!.off === off;
      mine.set(mark, { ...word, ...(row?.floor ? { floor: row.floor } : {}) });
      if (off) going.add(mark);
      return true;
    };
    for (const word of words) {
      const is = say(word) && word.off && there.find((p) => p.id === word.project);
      if (is) say({ mark: projectMark(user, is.remote), off: true, ago: word.ago });
    }
    const goes = there.filter((one) => going.has(projectMark(user, one.remote)));
    const me = going.size || records.length ? own().find((p) => p.remote === 'me:') : undefined;
    const inMe = [...this.records].filter(([, r]) => {
      // Your experts of it go too (0.39), as the server's `inMe` takes them.
      if (r.project !== me?.id || !['note', 'summary', 'expert'].includes(r.kind) || r.deleted)
        return false;
      const mark = r.data.scope ? projectMark(user, String(r.data.scope)) : null;
      if (mark && this.aTeamHas(user, mark)) return false;
      return (
        (records.includes(r.uid) && (!mark || !!mine.get(mark)?.off)) || (!!mark && going.has(mark))
      );
    });
    const unread = [
      ...[...this.records.values()].filter((r) => goes.some((p) => p.id === r.project)),
      ...inMe.map(([, r]) => r),
    ].some((r) => !(r.seq <= (seen[r.project] ?? -1)));
    if (unread) {
      if (before) this.switches.set(user, before);
      else this.switches.delete(user);
      return null;
    }
    const deleted: string[] = [];
    for (const p of goes) {
      this.send(p.id, 'member');
      for (const [key, r] of this.records) if (r.project === p.id) this.records.delete(key);
      this.projects.delete(p.id);
      deleted.push(p.id);
    }
    const most = Math.max(0, ...inMe.map(([, r]) => r.version));
    for (const [key] of inMe) this.records.delete(key);
    for (const mark of going)
      mine.set(mark, { ...mine.get(mark)!, floor: Math.max(mine.get(mark)!.floor ?? 0, most) });
    return { switches: this.switchesOf(user), deleted };
  }
  /** The API of the request being handled. */
  private api = TEAM_API;
  private ensureMeIfAny(user: string) {
    const home = this.personalTeam(user);
    return [...this.projects.values()].some((p) => p.team === home?.id && p.remote === 'me:');
  }
  private send(project: string, event: string, data: object = {}) {
    for (const s of this.streams)
      if (this.role(project, s.user))
        s.res.write(`event: ${event}\ndata: ${JSON.stringify({ project, ...data })}\n\n`);
  }
  private push(user: string, ops: PushOp[]): PushResult[] {
    return ops.map((op) => {
      const opId = String(op?.opId ?? '');
      if (!OP_ID.test(opId)) return { opId, ok: false, error: 'Missing op id.' };
      const seen = this.applied.get(`${user} ${opId}`);
      if (seen) return seen;
      const key = `${op.project}/${op.kind}/${op.uid}`;
      const old = this.records.get(key) ?? null;
      const target = this.projects.get(op.project);
      if (target?.mergedInto) {
        const refused: PushResult = {
          opId,
          ok: false,
          error: 'This project was merged into another one.',
          code: 'moved',
        };
        return refused;
      }
      if (this.noRunTried && op.kind === 'run' && op.patch && 'tried' in op.patch)
        return { opId, ok: false, error: 'A run has no field "tried".' };
      if (this.noRunEvidence && op.kind === 'run' && op.patch && 'evidence' in op.patch)
        return { opId, ok: false, error: 'A run has no field "evidence".' };
      if (this.noEvidence2 && op.kind === 'run' && isVersion2(op.patch?.evidence))
        return { opId, ok: false, error: 'The run field "evidence" is not valid.' };
      if (this.noNotePaths && op.kind === 'note' && op.patch && 'paths' in op.patch)
        return { opId, ok: false, error: 'A note has no field "paths".' };
      if (this.noAgentPage && op.kind === 'agent')
        return { opId, ok: false, error: 'Unknown record kind.' };
      if (this.noExperts && op.kind === 'expert')
        return { opId, ok: false, error: 'Unknown record kind.' };
      // The newest rule wins, so none is from the future.
      if (op.kind === 'agent' && isAhead(op.patch?.at, this.now()))
        return { opId, ok: false, error: AHEAD_SAID, code: CLOCK_AHEAD };
      if (
        op.kind === 'agent' &&
        !Object.values(op.patch ?? {})
          .map(String)
          .every(isWhole)
      )
        return { opId, ok: false, error: 'The text holds half of a character. Write it again.' };
      // Forgotten by its person, or there again: what it said when it stayed behind is of no use.
      if (old?.author === user) this.lastSaid.delete(key);
      const merged = mergeOp(old, op, {
        user,
        role: this.role(op.project, user),
        now: this.now(),
        personal: !!target?.personal,
        ...(target ? { key: target.remote } : {}),
        ...(target?.team ? { workspace: target.team } : {}),
        off: (scope) => this.isOffInMe(user, scope),
        cameBack: (key) => this.switches.get(user)?.get(projectMark(user, key))?.off === false,
        times: old?.times ?? null,
      });
      /** When its parts were changed goes only to a computer that says so too (0.35.8). */
      const told = ({ times, ...record }: TeamRecord): TeamRecord =>
        op.ages && times ? { ...record, times } : record;
      // Its project was off for a while (0.35.8): the versions in `me:` go on from there.
      if (
        merged.ok &&
        merged.action === 'create' &&
        target?.remote === 'me:' &&
        merged.next.data.scope
      )
        merged.next.version +=
          this.switches.get(user)?.get(projectMark(user, String(merged.next.data.scope)))?.floor ??
          0;
      let result: PushResult;
      if (!merged.ok)
        result = {
          opId,
          ok: false,
          error: merged.error,
          ...(merged.code ? { code: merged.code } : {}),
          ...(op.ages && old && merged.code === 'exists' ? { record: told(old) } : {}),
        };
      else if (
        merged.action === 'create' &&
        op.kind === 'agent' &&
        [...this.records.values()].filter((r) => r.kind === 'agent' && r.project === op.project)
          .length >= LIMITS.agentRecords
      )
        result = {
          opId,
          ok: false,
          error: `Your MyPi has ${LIMITS.agentRecords} rules, which is the most. Change one of them.`,
        };
      else if (merged.action === 'none') {
        const same = old && merged.times ? { ...old, times: merged.times } : old;
        if (same) this.records.set(key, same);
        result = { opId, ok: true, ...(same ? { record: told(same) } : {}) };
      } else {
        const record: TeamRecord = {
          kind: op.kind,
          uid: op.uid,
          project: op.project,
          ...merged.next,
          updatedBy: user,
          seq: ++this.seq,
          updated: this.now(),
          ...(merged.times && !merged.next.deleted ? { times: merged.times } : {}),
        };
        this.records.set(key, record);
        this.send(op.project, 'nudge');
        result = { opId, ok: true, record: told(record) };
      }
      this.applied.set(`${user} ${opId}`, result);
      return result;
    });
  }
  private pull(
    user: string,
    since: Record<string, number>,
    limit: number,
    api: number,
    dated = false,
    /** Also your experts (0.39, `experts=1`): an app before 0.39 gets none. */
    experts = false,
  ) {
    const projects = this.mine(user, api, true);
    const removed = Object.keys(since).filter((p) => !projects.includes(p));
    const at = Object.fromEntries(projects.map((p) => [p, Math.max(0, since[p] ?? 0)]));
    const size = Math.min(limit || LIMITS.pullPage, LIMITS.pullPage);
    const rows = [...this.records.values()]
      .filter((r) => r.project in at && r.seq > at[r.project]!)
      .filter((r) => api >= 3 || LEGACY_KINDS.includes(r.kind))
      .filter((r) => experts || r.kind !== 'expert')
      .sort((a, b) => a.seq - b.seq);
    const page = rows.slice(0, size);
    const more = rows.length > size;
    const top = more ? page.at(-1)!.seq : this.seq;
    for (const p of projects) at[p] = Math.max(at[p]!, top);
    const users = Object.fromEntries(
      [...new Set(page.flatMap((r) => [r.author, r.updatedBy]))].map((u) => [
        u,
        this.people.get(u)?.name ?? 'Former member',
      ]),
    );
    return {
      records: page
        .flatMap((r) => [...this.lastState(user, r), r])
        .map(({ times, ...r }) => (dated && times && r.author === user ? { ...r, times } : r)),
      cursors: at,
      more,
      removed,
      users,
      projects: projects.map((p) => this.info(p, user)),
      ...(this.epoch ? { epoch: this.epoch } : {}),
    };
  }
  /** What is out of use does not go along into a team, nor do votes and comments on it (0.35.7). */
  private leaveBehind(project: string) {
    if (this.takesAll) return;
    const all = [...this.records.values()].filter((r) => r.project === project && !r.deleted);
    const out = new Map(
      all
        .filter((r) => r.kind === 'note' && !['active', 'pinned'].includes(String(r.data.status)))
        .map((r) => [r.uid, r.author]),
    );
    for (const r of all) {
      const about = r.kind === 'vote' ? r.data.note : String(r.data.on ?? '').replace(/^note:/, '');
      const said = ['vote', 'comment'].includes(r.kind) && out.get(String(about)) === r.author;
      if (!said && !(r.kind === 'note' && out.has(r.uid))) continue;
      const { version, data } = r;
      Object.assign(r, { deleted: true, data: {}, version: version + 1, seq: ++this.seq });
      if (r.kind === 'note') this.lastSaid.set(`${project}/note/${r.uid}`, { version, data });
    }
  }
  /** What a note of theirs said last comes before the word that it is gone. */
  private lastState(user: string, r: TeamRecord): TeamRecord[] {
    const last = this.lastSaid.get(`${r.project}/${r.kind}/${r.uid}`);
    if (!r.deleted || r.author !== user || last?.version !== r.version - 1) return [];
    return [{ ...r, ...last, deleted: false }];
  }
  private createProject(
    me: string,
    body: Record<string, unknown>,
  ): { project: Project } | { status: number; message: string; code?: string } {
    const remote = String(body.remote ?? '').toLowerCase();
    const kind = keyKind(remote);
    if (!kind || !OWN_KEYS.includes(kind) || (this.legacy && kind !== 'address'))
      return { status: 400, message: 'That is not a project key this server knows.' };
    const wanted = body.team ? this.findTeam(body.team) : undefined;
    if (body.team && !wanted?.members.has(me))
      return { status: 404, message: 'No such team, or you are not in it.' };
    if (PERSONAL_KEYS.includes(kind) && (wanted ? !wanted.personal : !this.personalTeam(me)))
      return { status: 409, message: 'This project stays in your private workspace.' };
    // A repository syncs to one place: a project you already have for it is used.
    const mine = [...this.projects.values()].filter(
      (p) => p.remote === remote && p.members.has(me),
    );
    const existing = wanted ? mine.find((p) => p.team === wanted.id) : mine[0];
    if (existing) return { project: existing };
    const home = wanted ?? [...this.teams.values()].find((t) => t.personal && t.members.has(me));
    if (home?.personal && this.isOff(me, remote))
      return {
        status: 409,
        message:
          'You switched this project off. To sync it again: `mypi upgrade`, then `mypi cloud on`.',
        code: SWITCHED_OFF,
      };
    if ([...this.projects.values()].some((p) => p.remote === remote && p.team === home?.id))
      return {
        status: 409,
        message: 'This repository is already a team project. Ask one of its owners for an invite.',
      };
    const project: Project = {
      id: id('p'),
      name: projectName(String(body.name ?? '')),
      remote,
      members: new Map([[me, { role: 'owner' as const, joined: Date.now() }]]),
      ...(home ? { team: home.id, personal: home.personal } : {}),
    };
    this.projects.set(project.id, project);
    if (home && !home.personal)
      for (const user of home.members.keys()) if (user !== me) this.addMember(project.id, user);
    // As servers do: their other computers look at once.
    this.send(project.id, 'member');
    return { project };
  }
  /** Signing a computer in: the stand-in approves at once, as `nextSignIn`. */
  private signIn(path: string, url: URL, body: Record<string, unknown>, res: ServerResponse) {
    if (url.pathname === '/cli') {
      const code = id('g');
      if (this.nextSignIn) this.grants.set(code, this.nextSignIn);
      const back = new URL(url.searchParams.get('cb') ?? 'http://127.0.0.1:9/');
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(303, { location: back.toString() });
      res.end();
      return true;
    }
    const answer = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
      return true;
    };
    if (path === 'auth/device')
      return answer(200, {
        deviceCode: 'device-code',
        userCode: 'BCDF-GHJK',
        expiresIn: 600,
        interval: 0,
        verificationUri: `${this.base}/device`,
        verificationUriComplete: `${this.base}/device?code=BCDF-GHJK`,
      });
    if (path !== 'auth/token') return false;
    const who = this.people.get(
      (body.grant === 'code' ? this.grants.get(String(body.code)) : this.nextSignIn) ?? '',
    );
    if (!who) return answer(400, { error: 'authorization_pending' });
    return answer(200, {
      token: who.token,
      user: { id: who.id, name: who.name, email: who.email },
      team: this.name,
    });
  }
  /** /v1/projects/ID…: read, delete, move to a team, invite, remove a member. */
  private project(
    me: string,
    method: string,
    parts: string[],
    body: Record<string, unknown>,
    url?: URL,
    device = '',
  ): [number, unknown] {
    const fail = (status: number, message: string, code?: string): [number, unknown] => [
      status,
      { error: { message, ...(code ? { code } : {}) } },
    ];
    const project = this.projects.get(parts[1] ?? '');
    if (!project || !this.role(project.id, me))
      return fail(404, 'No such project, or you are not a member.');
    const owner = this.role(project.id, me) === 'owner';
    if (method === 'GET' && parts.length === 2)
      return [
        200,
        {
          project: this.info(project.id, me),
          members: [...project.members].map(([u, m]) => ({
            id: u,
            name: this.people.get(u)?.name ?? '',
            email: this.people.get(u)?.email ?? '',
            ...m,
          })),
          invites: [],
        },
      ];
    if (method === 'DELETE' && parts.length === 2) {
      if (!owner) return fail(403, 'Only a project owner can do this.');
      this.send(project.id, 'member');
      for (const [key, r] of this.records) if (r.project === project.id) this.records.delete(key);
      this.projects.delete(project.id);
      return [200, { ok: true }];
    }
    if (method === 'POST' && parts[2] === 'key') {
      const key = String(body.key ?? '').toLowerCase();
      if (!project.personal || !owner)
        return fail(409, 'Only a project in your private workspace changes its key.');
      if (keyKind(key) !== 'address') return fail(400, 'A new key is a git address.');
      if (this.isOff(me, key)) return fail(409, 'You switched that project off.', SWITCHED_OFF);
      if ([...this.projects.values()].some((p) => p.team === project.team && p.remote === key))
        return fail(409, 'Your private workspace already has a project for that address.');
      project.remote = key;
      this.send(project.id, 'member');
      return [200, this.info(project.id, me)];
    }
    if (method === 'POST' && parts[2] === 'move') {
      const to = this.findTeam(body.team);
      if (!to?.members.has(me)) return fail(404, 'No such team, or you are not in it.');
      if (!project.personal) return fail(409, 'Only a project in your private workspace can move.');
      const kind = keyKind(project.remote);
      if (!kind || PERSONAL_KEYS.includes(kind) || to.personal)
        return fail(409, 'This project stays in your private workspace.');
      if (this.api < 3 && this.ensureMeIfAny(me))
        return fail(409, 'Update MyPi on this computer, then share again.');
      if ([...this.projects.values()].some((p) => p.team === to.id && p.remote === project.remote))
        return fail(409, 'That team already has a project for this repository.');
      // Changed since the client last looked: it pulls, checks what goes, and asks again.
      if (typeof body.seen === 'number') {
        const top = Math.max(
          0,
          ...[...this.records.values()].filter((r) => r.project === project.id).map((r) => r.seq),
        );
        if (top > body.seen)
          return fail(409, 'This project changed on another computer. Try again.');
      }
      Object.assign(project, { team: to.id, personal: false });
      this.leaveBehind(project.id);
      for (const r of this.records.values())
        if (r.project === project.id && heldAfterMove(r))
          Object.assign(r, {
            data: { ...r.data, held: true },
            version: r.version + 1,
            seq: ++this.seq,
          });
      for (const member of to.members.keys()) if (member !== me) this.addMember(project.id, member);
      this.send(project.id, 'nudge');
      return [200, this.info(project.id, me)];
    }
    if (method === 'POST' && parts[2] === 'merge' && !this.noMerge) {
      const into = this.projects.get(String(body.into ?? ''));
      if (!owner || !project.personal)
        return fail(409, 'Only a project in your private workspace can be merged into another.');
      if (!into || into.id === project.id || !this.role(into.id, me))
        return fail(404, 'No such project to merge into, or you are not a member.');
      for (const p of [project, into]) {
        const kind = keyKind(p.remote);
        if (!kind || PERSONAL_KEYS.includes(kind) || kind === 'handbook')
          return fail(409, 'Your own project and handbooks cannot be merged.');
        if (p.mergedInto) return fail(409, 'One of these projects was merged already. Try again.');
      }
      if (typeof body.seen === 'number') {
        const top = Math.max(
          0,
          ...[...this.records.values()].filter((r) => r.project === project.id).map((r) => r.seq),
        );
        if (top > body.seen)
          return fail(409, 'This project changed on another computer. Try again.');
      }
      if (!into.personal) this.leaveBehind(project.id);
      for (const [key, r] of [...this.records]) {
        if (r.project !== project.id) continue;
        const next = `${into.id}/${r.kind}/${r.uid}`;
        const there = this.records.get(next);
        this.records.delete(key);
        const behind = this.lastSaid.get(key);
        this.lastSaid.delete(key);
        if (there && (there.version >= r.version || (behind && !there.deleted))) continue;
        if (behind) this.lastSaid.set(next, behind);
        const moved: TeamRecord = { ...r, project: into.id, seq: ++this.seq };
        if (!into.personal && heldAfterMove(moved))
          Object.assign(moved, { data: { ...moved.data, held: true }, version: moved.version + 1 });
        this.records.set(next, moved);
      }
      project.mergedInto = into.id;
      this.send(project.id, 'member');
      this.send(into.id, 'nudge');
      return [200, this.info(into.id, me)];
    }
    if (parts[2] === 'evidence' && !this.noEvidencePost)
      return this.evidence(me, project, method, parts, body, url, device);
    // The team's sums for one project's notes (0.34): it takes nothing from the computer.
    if (method === 'GET' && parts[2] === 'notes' && parts[3] === 'use' && !this.noNoteUse)
      return project.personal
        ? [200, { sums: [] }]
        : [200, { sums: this.useSums(new Set([project.id])) }];
    if (method === 'POST' && parts[2] === 'invites')
      return project.personal
        ? fail(409, 'This project is private to you. Move it to a team to work on it with others.')
        : [200, { id: id('i'), link: `${this.base}/i/stand-in`, expires: Date.now() + 86_400_000 }];
    if (method === 'DELETE' && parts[2] === 'members') {
      const target = parts[3] === 'me' ? me : String(parts[3]);
      if (target !== me && !owner) return fail(403, 'Only a project owner can do this.');
      if (body.notes === 'delete')
        for (const r of this.records.values())
          if (r.project === project.id && r.author === target && !r.deleted)
            Object.assign(r, { deleted: true, data: {}, version: r.version + 1, seq: ++this.seq });
      this.send(project.id, 'member');
      project.members.delete(target);
      this.goals.left(project.id, target);
      // Nobody asks for what stayed behind here any more.
      for (const [key, r] of this.records)
        if (r.project === project.id && r.author === target) this.lastSaid.delete(key);
      this.send(project.id, 'nudge');
      if (!project.members.size) this.projects.delete(project.id);
      return [200, { ok: true }];
    }
    return fail(404, 'Not found.');
  }

  /** The card posted on pull request `number` of a project, whoever sent it. */
  private cardOfPull(project: string, number: number) {
    return (
      [...this.cards.values()].find(
        (c) => c.project === project && c.state === 'posted' && c.pr === number,
      ) ?? null
    );
  }
  /** Evidence cards (0.33, `evidence-post`): post one, read one, send a repeat. */
  private evidence(
    me: string,
    project: Project,
    method: string,
    parts: string[],
    body: Record<string, unknown>,
    url?: URL,
    device = '',
  ): [number, unknown] {
    const fail = (status: number, message: string, code?: string): [number, unknown] => [
      status,
      { error: { message, ...(code ? { code } : {}) } },
    ];
    if (method === 'POST' && parts[3] === 'repeat' && parts.length === 4)
      return this.repeat(me, device, project, body);
    const asked = url?.searchParams.get('pr') ?? null;
    if (method === 'GET' && parts.length === 3 && asked !== null) {
      if (url?.searchParams.has('branch'))
        return fail(400, 'Ask for one branch or one pull request.');
      if (!/^[1-9]\d{0,9}$/.test(asked) || Number(asked) > 2_000_000_000)
        return fail(400, 'Give the pull request as a whole number.');
      // The card on that pull request, whoever sent it, with its record (for a repeat).
      const card = this.cardOfPull(project.id, Number(asked));
      if (!card)
        return [
          200,
          {
            state: 'none',
            status: null,
            why: [],
            pr: null,
            url: null,
            head: null,
            marked: false,
            evidence: null,
            mine: false,
          },
        ];
      const { state, status, why, pr, url: link, head, marked, evidence } = card;
      return [
        200,
        { state, status, why, pr, url: link, head, marked, evidence, mine: card.device === device },
      ];
    }
    if (method === 'GET' && parts.length === 3) {
      const card = this.cards.get(`${project.id} ${me} ${url?.searchParams.get('branch') ?? ''}`);
      if (!card)
        return [
          200,
          { state: 'none', status: null, why: [], pr: null, url: null, head: null, marked: false },
        ];
      const { state, status, why, pr, url: link, head, marked } = card;
      return [200, { state, status, why, pr, url: link, head, marked }];
    }
    if (method !== 'POST' || parts.length !== 3) return fail(404, 'Not found.');
    const { evidence, now, pr } = body as Partial<EvidencePostBody>;
    if (this.noEvidence2 && isVersion2(evidence))
      return fail(400, 'The evidence field "v" is not valid.');
    const problem = evidenceProblem(evidence);
    if (problem) return fail(400, problem);
    const e = evidence!;
    if (!e.branch) return fail(400, 'The evidence names no branch, so it has no pull request.');
    if (
      !now ||
      !Array.isArray(now.files) ||
      typeof now.total !== 'number' ||
      (now.head !== null && typeof now.head !== 'string')
    )
      return fail(400, 'Say which code the card was judged against.');
    if (this.refuseEvidence) {
      const refusal = this.refuseEvidence;
      this.refuseEvidence = null;
      return fail(refusal.status, refusal.message, refusal.code);
    }
    const pull = this.pulls.get(`${project.id} ${e.branch}`);
    if (pull && pr !== undefined && pr !== pull.number)
      return fail(409, `Pull request ${pr} is not open for the branch ${e.branch}.`);
    if (pull && e.covers.commit && !pull.commits.includes(e.covers.commit))
      return fail(
        409,
        `The checked commit is not in pull request ${pull.number} yet. Push the branch, and MyPi tries again.`,
        EVIDENCE_NOT_PUSHED,
      );
    if (this.over(`person:${me}`, this.cardLimits.person))
      return fail(
        429,
        `You sent ${this.cardLimits.person} cards in the last hour. MyPi tries again later.`,
      );
    if (pull && this.over(`pull:${project.id}#${pull.number}`, this.cardLimits.pull))
      return fail(
        429,
        `Pull request ${pull.number} got ${this.cardLimits.pull} cards in the last hour. MyPi tries again later.`,
      );
    const card: HeldCard = {
      project: project.id,
      author: me,
      branch: e.branch,
      evidence: e,
      now: now,
      state: 'waiting',
      status: null,
      why: [],
      pr: null,
      url: null,
      head: null,
      marked: false,
      device,
    };
    this.cards.set(`${project.id} ${me} ${e.branch}`, this.judge(card));
    return card.state === 'posted'
      ? [200, { state: 'posted', status: card.status, pr: card.pr, url: card.url }]
      : [200, { state: 'waiting' }];
  }

  /**
   * A repeat of a card's check from a teammate's computer (0.33, STEP1 E7), checked in the order
   * the server checks it: the project, the body, the place, the card, another sign-in than the
   * card's, the hourly limits (shared with posts), the pull request, and its commit.
   */
  private repeat(
    me: string,
    device: string,
    project: Project,
    body: Record<string, unknown>,
  ): [number, unknown] {
    const fail = (status: number, message: string): [number, unknown] => [
      status,
      { error: { message } },
    ];
    if (project.mergedInto) return fail(409, 'This project was merged into another one.');
    const problem = repeatProblem(body);
    if (problem) return fail(400, problem);
    if (this.notServed)
      return fail(
        409,
        'MyPi does not post on this repository yet. A team owner can see why in Settings.',
      );
    const number = body.pr as number;
    const card = this.cardOfPull(project.id, number);
    if (!card) return fail(409, `Pull request ${number} has no MyPi card here yet.`);
    if (card.device === device)
      return fail(409, 'This computer sent the card’s evidence. Repeat it on another computer.');
    if (this.over(`person:${me}`, this.cardLimits.person))
      return fail(
        429,
        `You sent ${this.cardLimits.person} cards in the last hour. MyPi tries again later.`,
      );
    if (this.over(`pull:${project.id}#${number}`, this.cardLimits.pull))
      return fail(
        429,
        `Pull request ${number} got ${this.cardLimits.pull} cards in the last hour. MyPi tries again later.`,
      );
    const pull = this.pulls.get(`${project.id} ${card.branch}`);
    if (!pull || pull.number !== number)
      return fail(409, `Pull request ${number} has no MyPi card here yet.`);
    if (pull.fork) return fail(409, FORK);
    const head = String(body.head).toLowerCase();
    if (!pull.commits.includes(head))
      return fail(409, `That commit is not in pull request ${number}.`);
    const named = this.people.get(me)?.name.trim() ?? '';
    const r = body.repeat as Omit<Evidence['repeats'][number], 'by'>;
    const evidence: Evidence = {
      ...card.evidence,
      repeats: [
        ...card.evidence.repeats,
        {
          by: named && named.length <= 120 ? named : 'A teammate',
          // The server's time, not the computer's.
          at: Date.now(),
          base: r.base,
          head: r.head,
          noise: r.noise,
          verdict: r.verdict,
        },
      ]
        .sort((a, b) => b.at - a.at)
        .slice(0, 5),
      gaps: card.evidence.gaps.filter((gap) => gap.kind !== 'not-repeated'),
    };
    const wrong = evidenceProblem(evidence);
    if (wrong) return fail(400, wrong);
    card.evidence = evidence;
    this.judge(card);
    this.repeats.push(body);
    return [200, { state: 'posted', status: card.status, pr: card.pr, url: card.url }];
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';
    const path = url.pathname.replace(/^\/v1\//, '');
    let gone = false;
    const answer = (status: number, value: unknown) => {
      if (gone) return void req.socket.destroy();
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const fail = (status: number, message: string, code?: string) =>
      answer(status, { error: { message, ...(code ? { code } : {}) } });
    let text = '';
    for await (const chunk of req) text += String(chunk);
    // As servers do: a call carries at most 1 MiB.
    if (Buffer.byteLength(text) > 1024 * 1024) return fail(413, 'Request too large.');
    const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    const cut = this.cut?.(method, path) ?? null;
    if (cut === 'before') return void req.socket.destroy();
    gone = cut === 'after';
    if (cut === 'hold') return;
    this.seen.push({ method, path, body });
    if (path === 'info')
      return answer(200, {
        name: this.name,
        version: 'stand-in',
        api: TEAM_API,
        oldestApi: TEAM_API_OLDEST,
        mode: this.options.privateWorkspaces ? 'cloud' : 'team',
        personal: !!this.options.privateWorkspaces,
        ...(this.client ? { client: this.client } : {}),
        features: [
          ...(this.options.noRemote ? [] : ['remote']),
          ...(this.legacy
            ? []
            : [
                'keys',
                'handbook',
                ...(this.options.privateWorkspaces ? ['me'] : []),
                ...(this.noTopics ? [] : ['topics']),
                ...(this.noRunAgent ? [] : ['run-agent']),
                ...(this.options.privateWorkspaces && !this.noMerge ? ['merge'] : []),
                ...(this.noHandoff ? [] : ['handoff']),
                ...(this.noRunKind ? [] : ['run-kind']),
                ...(this.noRunTried ? [] : ['run-tried']),
                ...(this.noRunEvidence ? [] : ['run-evidence']),
                ...(this.noEvidencePost ? [] : ['evidence-post']),
                ...(this.noNotePaths ? [] : ['note-paths']),
                ...(this.noNoteUse ? [] : ['note-use']),
                ...(this.noEvidence2 ? [] : ['evidence-2']),
                ...(this.noAgentPage ? [] : ['agent-page']),
                ...(this.noThreads ? [] : ['threads']),
                ...(this.takesAll ? [] : ['left-behind']),
                ...(this.options.privateWorkspaces && !this.noSwitches ? ['switches'] : []),
                ...(this.noGoals ? [] : ['goals']),
                ...(this.noGoals || this.noFiles ? [] : ['files']),
                ...(this.noGoals ? [] : ['results']),
                ...(this.options.privateWorkspaces && !this.noExperts ? ['experts'] : []),
              ]),
        ],
        ...(this.legacy ? { api: 2 } : {}),
      });
    if (this.signIn(path, url, body, res)) return;
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    // A sign-in that ends (signing out, or a new sign-in in its place): noted, as servers revoke it.
    if (method === 'POST' && path === 'auth/revoke') {
      this.revoked.push(token ?? '');
      return answer(200, { ok: true });
    }
    const person =
      [...this.people.values()].find((p) => p.token === token) ??
      this.people.get(this.computers.get(token ?? '') ?? '');
    if (!person || !token) return fail(401, 'Sign in again: mypi login');
    if (this.tooOld) return fail(426, 'This server needs a newer MyPi.');
    const me = person.id;
    this.api = Math.min(Number(req.headers[API_HEADER] ?? 1) || 1, this.legacy ? 2 : TEAM_API);
    const user = { id: me, name: person.name, email: person.email, admin: false };
    const parts = path.split('/');
    const route = `${method} ${parts[0]}`;
    const linked = this.options.noRemote
      ? null
      : await this.links.handle(me, token, method, parts, body, url, res);
    if (linked) return linked[0] ? answer(linked[0], linked[1]) : undefined;
    if (route === 'GET me') {
      if (this.api >= 3 && this.options.privateWorkspaces) this.ensureMe(me);
      return answer(200, {
        user,
        team: this.name,
        projects: this.mine(me, this.api, url.searchParams.get('merged') === '1').map((p) =>
          this.info(p, me),
        ),
        version: 'stand-in',
        ...(this.teams.size ? { teams: this.teamsOf(me) } : {}),
        ...(this.noSwitches ? {} : { switches: this.switchesOf(me) }),
      });
    }
    if (route === 'POST switches' && !this.noSwitches) {
      const problem = switchesProblem(body);
      if (problem) return fail(400, problem);
      if (this.fullSwitches) return fail(409, 'You can switch off up to 2000 projects.');
      const done = this.setSwitches(me, body as unknown as SwitchesBody);
      return done
        ? answer(200, done)
        : fail(409, 'Something new came in. Read it first.', NOT_READ);
    }
    if (!this.noThreads && !this.legacy) {
      const threads = this.threads.handle(me, token, method, parts, body, url);
      if (threads) return answer(...threads);
    }
    if (!this.noGoals && !this.legacy) {
      const goals = this.goals.handle(me, method, parts, body, url);
      if (goals) return answer(...goals);
    }
    // A team and its people, for anyone in it.
    if (route === 'GET teams' && parts.length === 2) {
      const team = this.findTeam(parts[1]);
      if (!team?.members.has(me)) return fail(404, 'No such team, or you are not in it.');
      return answer(200, {
        team: this.teamsOf(me).find((t) => t.id === team.id),
        members: [...team.members].map(([u, role]) => ({
          id: u,
          name: this.people.get(u)?.name ?? '',
          role,
          joined: 0,
        })),
        invites: [],
        projects: [],
      });
    }
    // A link into the whole team, from someone who may invite.
    if (method === 'POST' && parts[0] === 'teams' && parts[2] === 'invites') {
      const team = this.findTeam(parts[1]);
      const role = team?.members.get(me);
      if (!team || !role) return fail(404, 'No such team, or you are not in it.');
      if (role === 'member') return fail(403, 'Only an owner or admin can do this.');
      return answer(200, {
        id: id('i'),
        link: `${this.base}/i/stand-in-${team.slug}`,
        expires: Date.now() + Number(body.days ?? 7) * 86_400_000,
      });
    }
    if (method === 'POST' && parts[0] === 'teams' && parts[2] === 'handbook') {
      const team = this.findTeam(parts[1]);
      if (!team?.members.has(me) || team.personal || this.legacy || this.api < 3)
        return fail(404, 'No such team, or you are not in it.');
      return answer(200, this.info(this.ensureHandbook(team).id, me));
    }
    if (route === 'POST auth') return answer(200, { ok: true });
    if (route === 'POST teams') {
      const problem = teamProblem(String(body.name ?? ''));
      if (problem) return fail(400, problem);
      const team = this.addTeam(me, String(body.name ?? '').trim());
      return answer(
        200,
        this.teamsOf(me).find((t) => t.id === team.id),
      );
    }
    if (route === 'POST projects' && parts.length === 1) {
      const made = this.createProject(me, body);
      return 'project' in made
        ? answer(200, this.info(made.project.id, me))
        : fail(made.status, made.message, made.code);
    }
    if (parts[0] === 'projects')
      return answer(...this.project(me, method, parts, body, url, token));
    if (route === 'POST push') return answer(200, { results: this.push(me, body.ops as PushOp[]) });
    if (route === 'GET pull')
      return answer(
        200,
        this.pull(
          me,
          cursors(url.searchParams.get('since') ?? ''),
          Number(url.searchParams.get('limit') ?? 500),
          this.api,
          url.searchParams.get('times') === '1',
          url.searchParams.get('experts') === '1',
        ),
      );
    // Your experts, all at once (0.39): those of your own `me:` project, taken back ones too.
    if (route === 'GET experts')
      return answer(200, {
        records: [...this.records.values()]
          .filter((r) => r.kind === 'expert' && r.author === me)
          .map(({ times: _times, ...r }) => r),
      });
    if (route === 'GET events') {
      if (this.holdEvents) return void req.on('close', () => res.end());
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': hello\n\n');
      const stream = { user: me, res };
      this.streams.add(stream);
      res.on('close', () => this.streams.delete(stream));
      return;
    }
    if (route === 'GET live')
      return answer(
        200,
        [...this.liveCards.values()].filter((c) => this.role(c.project, me)),
      );
    if (route === 'PUT live' || route === 'DELETE live') {
      const project = String(body.project ?? '');
      if (!this.role(project, me)) return fail(404, 'You are not a member of this project.');
      const key = `${project}/${String(body.uid)}`;
      const card = method === 'PUT' ? ((body.card ?? {}) as Record<string, unknown>) : null;
      if (card)
        this.liveCards.set(key, {
          project,
          uid: String(body.uid),
          author: me,
          card,
          at: Date.now(),
        });
      else this.liveCards.delete(key);
      this.send(project, 'live', { uid: body.uid, author: me, card });
      return answer(200, { ok: true });
    }
    if (route === 'GET activity') return answer(200, []);
    // One computer's counts of use for shared notes (0.34): kept per sign-in, answered with sums.
    if (method === 'POST' && path === 'notes/use' && !this.noNoteUse && !this.legacy) {
      const problem = noteUseProblem(body);
      if (problem) return fail(400, problem);
      const held = this.noteUse.get(token) ?? new Map<string, { reached: number; cited: number }>();
      const projects = new Set<string>();
      for (const c of body.counts as NoteUseCount[]) {
        const note = this.sharedNote(c.uid, me);
        if (!note) continue;
        held.set(c.uid, { reached: c.reached, cited: c.cited });
        projects.add(note.project);
      }
      this.noteUse.set(token, held);
      return answer(200, { sums: this.useSums(projects) });
    }
    // One computer's topic names for notes in one project (0.22): stored per sign-in, never pulled.
    if (route === 'PUT topics' && !this.noTopics && !this.legacy) {
      const project = parts[1] ?? '';
      if (!this.role(project, me)) return fail(404, 'You are not a member of this project.');
      const list = (body.topics ?? []) as { uid: string; name: string | null; position?: number }[];
      if (!Array.isArray(list) || list.length > LIMITS.topicsPerCall)
        return fail(400, 'Too many topics in one call.');
      const key = `${token} ${project}`;
      const held = this.topics.get(key) ?? new Map<string, { name: string; position?: number }>();
      for (const t of list) {
        const live = this.records.get(`${project}/note/${t.uid}`);
        if (t.name === null || !live || live.deleted) held.delete(t.uid);
        else
          held.set(t.uid, {
            name: String(t.name).slice(0, LIMITS.topicName),
            ...(t.position !== undefined ? { position: t.position } : {}),
          });
      }
      this.topics.set(key, held);
      return answer(200, { stored: held.size });
    }
    return fail(404, 'Not found.');
  }
}
