// Threads (0.35, STEP3 A5) in the stand-in server: in memory, and with the rules of the real one
// (MyPi-cloud, threads.ts and thread-store.ts), in the order it checks them. A test that passes here
// and fails there found a difference to mend here.
import {
  agentUid,
  CLOCK_AHEAD,
  EVERYONE,
  firstMessageId,
  isAgentTime,
  isAhead,
  keyKind,
  mayMove,
  messageProblem,
  rulesPrint,
  seenProblem,
  THREAD_CODES,
  THREAD_LIMITS,
  THREAD_STATES,
  threadBodyProblem,
  threadTitle,
  type AgentAllow,
  type AgentDraft,
  type MessageBody,
  type StateBody,
  type TeamAgentBody,
  type TeamRecord,
  type Thread,
  type ThreadActor,
  type ThreadBody,
  type ThreadDetail,
  type ThreadMessage,
  type ThreadSource,
  type ThreadState,
} from '@mypi/protocol';
import { isWhole } from './fake-names.js';

/** What the threads need of the rest of the stand-in server. */
export interface ThreadHost {
  people(): Map<string, { name: string }>;
  projects(): Map<string, { id: string; name: string; remote: string; team?: string }>;
  records(): Map<string, TeamRecord>;
  epoch(): string | undefined;
  team(key: string): { id: string; personal: boolean; members: Map<string, unknown> } | undefined;
  role(project: string, user: string): string | null;
  /** What time it is there. */
  now(): number;
  /** A live event to one person's own computers. */
  tell(user: string, event: string, data: object): void;
}
type Kept = Omit<Thread, 'askerName' | 'ownerName' | 'seen' | 'seq'> & {
  messages: ThreadMessage[];
  /** The number of its last change for each of the two, among that person's own. */
  numbers: Map<string, number>;
  /** The asker's number of the asked person's last change that was news to them. */
  told: number;
  /** What each of the two has looked at. */
  looked: Map<string, number>;
  /** Its owner had another thread by this id, so they never see this one. */
  hidden: boolean;
  /** The ids of messages that were taken back, with whose they were. */
  taken: Map<string, string>;
};
type Claim = { token: string; stamp: number; rules: string; reads: string[]; until: number };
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
const hasOnly = (body: object, names: string[]) =>
  names.every((name) => name in body) && Object.keys(body).every((key) => names.includes(key));
/** What a computer reads when it sent a time from the future. */
export const AHEAD_SAID = 'The clock of this computer is ahead. Set it right, then sync again.';
const areRules = (stamp: unknown, rules: unknown, now: number) => {
  if (isAhead(stamp, now)) fail(400, AHEAD_SAID, CLOCK_AHEAD);
  return (
    (stamp === 0 || isAgentTime(stamp)) && typeof rules === 'string' && /^[0-9a-f]{64}$/.test(rules)
  );
};
const whole = (...texts: string[]) => {
  if (!texts.every(isWhole)) fail(400, 'The text holds half of a character. Write it again.');
};
/** The states in which there is news for the person who asked. */
const NEWS: readonly ThreadState[] = ['answered', 'proposed', 'declined', 'failed'];

/** The one thing a MyPi says about work, before the address of its pull request. */
const SENTENCE = 'The pull request is open: ';
const PULL =
  /^https:\/\/(\S+?)\/(?:pull|pulls|pull-requests|(?:-\/)?merge_requests)\/[1-9]\d{0,9}$/;
/** The address in a message that is an address and nothing else, or that sentence with it. */
function pullAddress(text: string) {
  const said = text.startsWith(SENTENCE) ? text.slice(SENTENCE.length) : text;
  const address = said.toLowerCase();
  const place = PULL.exec(address)?.[1];
  if (said.length > THREAD_LIMITS.path || !place) return null;
  return URL.canParse(address) && new URL(address).href === address ? { address, place } : null;
}
/** A key without git's own port: the web has none there. */
const plainKey = (key: string) => key.toLowerCase().replace(/^([^/:]+):\d+(?=\/)/, '$1');

export class FakeThreads {
  /** Every thread, by its asker and its id: an id is unique for one asker. */
  threads = new Map<string, Kept>();
  agents = new Map<string, TeamAgentBody>();
  claims = new Map<Kept, Claim>();
  /** `started`: when that person began it; null when they were asked. */
  gone = new Map<string, { user: string; id: string; seq: number; started: number | null }>();
  /** Every claim asked for, with what came of it: what the server can know of who is answering. */
  asked: { thread: string; token: string; answer: string }[] = [];
  /** Threads in one answer to `GET threads`. */
  page = 50;
  /** How many changes of each person's threads there were: a number of the whole server tells of others. */
  private numbers = new Map<string, number>();
  private readonly next = (user: string) => {
    const n = (this.numbers.get(user) ?? this.base) + 1;
    this.numbers.set(user, n);
    return n;
  };
  /** What the numbers of someone new begin at: a copy that is put back raises them all. */
  private base = 0;
  constructor(private host: ThreadHost) {}

  /** What a backup would hold now. */
  copy() {
    return structuredClone({ threads: [...this.threads.values()] });
  }
  /**
   * Put it back, as the real server does: the newest switches and deletions stay, no claim does, and
   * what was taken back since the copy stays away.
   */
  restore(copy: ReturnType<FakeThreads['copy']>) {
    this.claims.clear();
    const jump = 1_000_000_000;
    this.base += jump;
    for (const [user, n] of this.numbers) this.numbers.set(user, n + jump);
    for (const t of copy.threads) {
      const since = this.threads.get(`${t.asker} ${t.id}`)?.taken ?? new Map<string, string>();
      if (!since.size) continue;
      t.taken = new Map([...t.taken, ...since]);
      t.messages = t.messages.filter((m) => !since.has(m.id));
      t.state = this.afterTakeBack(t);
    }
    this.threads = new Map(
      copy.threads
        .filter((t) => !this.gone.has(`${t.asker} ${t.id}`))
        .map((t) => [`${t.asker} ${t.id}`, t]),
    );
  }

  private agentOf(team: string, user: string) {
    if (!this.host.team(team)?.members.has(user)) return null;
    const agent = this.agents.get(`${team} ${user}`);
    return {
      name: this.host.people().get(user)?.name ?? 'Former member',
      on: !!agent?.on,
      answers: !!agent?.on && agent.answers,
      work: !!agent?.on && agent.work,
      stamp: agent?.stamp ?? 0,
      rules: agent?.rules ?? '',
    };
  }
  private ownRules(user: string) {
    const rows = [...this.host.records().values()].filter(
      (r) =>
        r.kind === 'agent' &&
        r.author === user &&
        this.host.projects().get(r.project)?.remote === 'me:',
    );
    return rows.length
      ? new Map(
          rows.map((r) => [r.uid, { deleted: r.deleted, at: Number(r.data.at), data: r.data }]),
        )
      : null;
  }
  private areNewest(team: string, user: string, stamp: number, rules: string) {
    const agent = this.agentOf(team, user)!;
    if (stamp < agent.stamp) return false;
    const own = this.ownRules(user);
    if (!own) return rules === agent.rules;
    return rules === rulesPrint([...own].map(([uid, record]) => ({ uid, ...record })));
  }
  private mine(me: string) {
    return [...this.threads.values()].filter((t) => {
      const members = this.host.team(t.team)?.members;
      if (!members?.has(t.asker) || !members.has(t.owner)) return false;
      return t.asker === me || (t.owner === me && !t.hidden);
    });
  }
  private threadOf(id: string, me: string): Kept {
    const thread = this.mine(me).find((t) => t.id === id);
    return thread ?? fail(404, 'No such thread, or it is not one of yours.');
  }
  private projectIn(team: string, key: string, user: string) {
    return [...this.host.projects().values()].find(
      (p) => p.team === team && p.remote === key && this.host.role(p.id, user),
    );
  }
  detail(t: Kept, me: string): ThreadDetail {
    const { looked, numbers, hidden: _h, taken: _t, told: _told, messages, project, ...head } = t;
    const name = (user: string) => this.host.people().get(user)?.name ?? 'Former member';
    return {
      ...head,
      askerName: name(t.asker),
      ownerName: name(t.owner),
      project: project && (t.asker === me || this.projectIn(t.team, project, me)) ? project : null,
      seq: numbers.get(me) ?? 0,
      seen: looked.get(me) ?? 0,
      messages: structuredClone(messages),
    };
  }
  private people = (t: Kept) => [t.asker, ...(t.hidden ? [] : [t.owner])];
  private tell(t: Kept) {
    for (const user of this.people(t)) this.host.tell(user, 'thread', { id: t.id });
  }
  private changed(t: Kept, by: string, to: ThreadState = t.state) {
    Object.assign(t, { state: to, updated: this.host.now() });
    // Someone who never sees the thread gets no number: a gap would tell them of it.
    for (const user of this.people(t)) t.numbers.set(user, this.next(user));
    if (by === t.owner && NEWS.includes(to)) t.told = t.numbers.get(t.asker)!;
    if (to !== 'waiting' && to !== 'passed') this.claims.delete(t);
    this.tell(t);
  }
  private claimOf(t: Kept) {
    const claim = this.claims.get(t);
    return claim && claim.until > this.host.now() ? claim : null;
  }
  /** The state after either person took a message back: what the last of those left makes of it. */
  private afterTakeBack(t: Kept): ThreadState {
    if (!['waiting', 'passed', 'answered'].includes(t.state)) return t.state;
    const last = t.messages.at(-1)!;
    if (last.author === t.asker) return t.state === 'answered' ? 'passed' : t.state;
    return t.kind === 'work' && last.via === 'mypi' ? 'proposed' : 'answered';
  }
  private look(t: Kept, me: string, seq: number) {
    const seen = Math.max(t.looked.get(me) ?? 0, Math.min(seq, t.numbers.get(me) ?? 0));
    t.looked.set(me, seen);
    return seen;
  }
  /** The projects of the thread's team that both people are in, as the asker reads them now. */
  private readsOf = (t: Kept) =>
    [...this.host.projects().values()]
      .filter((p) => p.team === t.team && this.host.role(p.id, t.owner))
      .filter((p) => this.host.role(p.id, t.asker))
      .map((p) => p.id)
      .sort();
  private add(t: Kept, message: Omit<ThreadMessage, 'at'>) {
    t.messages.push({
      ...message,
      at: Math.max(this.host.now(), (t.messages.at(-1)?.at ?? 0) + 1),
    });
  }
  forget(t: Kept) {
    this.threads.delete(`${t.asker} ${t.id}`);
    this.claims.delete(t);
    for (const user of this.people(t)) {
      const started = user === t.asker ? t.created : null;
      this.gone.set(`${user} ${t.id}`, { user, id: t.id, seq: this.next(user), started });
    }
    this.tell(t);
  }
  /** Someone left a team: their threads there go for both. */
  left(team: string, user: string) {
    this.agents.delete(`${team} ${user}`);
    for (const t of [...this.threads.values()])
      if (t.team === team && (t.asker === user || t.owner === user)) this.forget(t);
  }

  /** The person's rules open these to this asker, as far as this server can tell. */
  private openedBy(own: NonNullable<ReturnType<FakeThreads['ownRules']>>, t: Kept) {
    const live = <T>(draft: AgentDraft) => {
      const record = own.get(agentUid(t.owner, draft));
      return record && !record.deleted ? (record.data as T) : null;
    };
    const allows = [...own.values()]
      .filter((r) => !r.deleted && r.data.what === 'allow')
      .map((r) => r.data as unknown as AgentAllow)
      .filter((rule) => rule.team === t.team);
    const forThem = (rule: AgentAllow, reads: boolean) =>
      rule.person === t.asker || (rule.person === EVERYONE && reads);
    return {
      project: (key: string, reads: boolean) => {
        const use = live<{ use: string }>({ what: 'project', project: key, use: 'ask' })?.use;
        if (use === 'never') return false;
        const more = allows.some((r) => r.project === key && r.notes && forThem(r, reads));
        return more || use === 'team' || ((use ?? 'people') === 'people' && reads);
      },
      more: () =>
        allows.some(
          (r) => (r.notes || r.about) && forThem(r, !!this.projectIn(t.team, r.project, t.asker)),
        ),
      page: !!live<{ text: string }>({ what: 'page', text: '' })?.text,
    };
  }
  private sourcesOf(t: Kept, message: MessageBody): ThreadSource[] {
    const alone = message.via === 'mypi';
    const own = alone ? this.ownRules(t.owner) : null;
    const opened = own && this.openedBy(own, t);
    const closed = (what: string) =>
      fail(
        400,
        `Your rules do not open ${what} to this teammate, so you send this answer yourself.`,
      );
    return (message.sources ?? []).map((source): ThreadSource => {
      if (source.kind === 'file')
        return alone
          ? fail(400, 'An answer that used your code is a draft for you to send.')
          : source;
      if (source.kind === 'own')
        return !opened || opened.more() ? source : closed('your own notes');
      if (source.kind === 'page') return !opened || opened.page ? source : closed('your page');
      for (const r of this.host.records().values()) {
        const project = this.host.projects().get(r.project);
        if (r.kind !== 'note' || r.uid !== source.uid || r.author !== t.owner || r.deleted)
          continue;
        if (project?.team !== t.team || r.data.text !== source.text || r.data.held === true)
          continue;
        if (r.data.status !== 'active' && r.data.status !== 'pinned') continue;
        const reads = !!this.host.role(project.id, t.asker);
        if (opened && !opened.project(project.remote, reads)) closed('that project');
        const learned = Math.round(Number(r.data.learned));
        return {
          kind: 'note',
          uid: source.uid,
          project: project.name,
          text: source.text,
          at: isAgentTime(learned) ? learned : r.created,
        };
      }
      return fail(
        400,
        'A quoted note is not one you share with this team now. Sync, then try again.',
      );
    });
  }
  private mayAnswerAlone(t: Kept, me: string, token: string, message: MessageBody) {
    if (t.owner !== me)
      fail(403, 'Only the computer of the person who was asked can answer as their MyPi.');
    const movedOn = (text = 'This thread has moved on since. Look at it again.') =>
      fail(409, text, THREAD_CODES.movedOn);
    if (!mayMove(t.kind, t.state, 'answered', 'computer')) movedOn();
    if (!this.agentOf(t.team, me)!.answers)
      fail(409, 'Your MyPi does not answer by itself in this team.', THREAD_CODES.off);
    const claim = this.claimOf(t);
    if (!claim) return movedOn('This computer no longer holds the thread. Claim it again.');
    if (claim.token !== token)
      fail(409, 'Another of your computers is at this thread now.', THREAD_CODES.claimed);
    if (!this.areNewest(t.team, me, claim.stamp, claim.rules))
      fail(409, 'Your rules changed since this answer was begun.', THREAD_CODES.oldRules);
    if (claim.reads.join() !== this.readsOf(t).join())
      movedOn('What your teammate reads changed since this answer was begun. Claim it again.');
    if (!message.sources?.length)
      fail(400, 'An answer that goes by itself names at least one source.');
  }

  /** The one thing a MyPi writes about work: the address of a pull request in a project of the team. */
  private mayPropose(t: Kept, me: string, message: MessageBody) {
    if (t.owner !== me)
      fail(403, 'Only the computer of the person who was asked can answer as their MyPi.');
    if (!mayMove('work', t.state, 'proposed', 'computer'))
      fail(409, 'This thread has moved on since. Look at it again.', THREAD_CODES.movedOn);
    if (!this.agentOf(t.team, me)!.on)
      fail(409, 'Your MyPi is off in this team.', THREAD_CODES.off);
    if (message.sources?.length)
      fail(400, 'The message with a pull request names no source: the pull request says it all.');
    const place = pullAddress(message.text)?.place;
    const theirs = [...this.host.projects().values()].filter(
      (p) => p.team === t.team && keyKind(p.remote) === 'address' && this.host.role(p.id, me),
    );
    if (!place || !theirs.some((p) => [p.remote, plainKey(p.remote)].includes(place)))
      fail(400, 'Send the https address of a pull request in a project of this team, and no more.');
  }

  /** `/v1/teams/:team/…` and `/v1/threads…`; null when the path is none of these. */
  handle(
    me: string,
    token: string,
    method: string,
    parts: string[],
    body: Record<string, unknown>,
    url: URL,
  ): [number, unknown] | null {
    const [first, id = '', third, fourth = ''] = parts;
    const route = `${method} ${parts.length} ${first} ${third ?? ''}`;
    try {
      const answer =
        first === 'teams'
          ? this.team(route, id, me, body)
          : first === 'threads'
            ? this.thread(route, id, fourth, me, token, body, url)
            : undefined;
      return answer === undefined ? null : [200, answer];
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const { message, code } = error;
      return [error.status, { error: { message, ...(code ? { code } : {}) } }];
    }
  }
  private team(route: string, key: string, me: string, body: Record<string, unknown>) {
    if (!['GET 3 teams agents', 'PUT 3 teams agent', 'POST 3 teams threads'].includes(route))
      return undefined;
    const team = this.host.team(key);
    if (!team?.members.has(me)) return fail(404, 'No such team, or you are not in it.');
    if (team.personal) fail(409, 'A private workspace has one person, so there is nobody to ask.');
    if (route.startsWith('GET'))
      return {
        people: [...team.members.keys()]
          .map((user) => {
            const { name, on, answers, work } = this.agentOf(team.id, user)!;
            return { id: user, name, on, answers, work };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    if (route.startsWith('PUT')) {
      const agent = body as unknown as TeamAgentBody;
      if (
        !hasOnly(body, ['on', 'answers', 'code', 'work', 'stamp', 'rules']) ||
        ![agent.on, agent.answers, agent.code, agent.work].every((f) => typeof f === 'boolean') ||
        !areRules(agent.stamp, agent.rules, this.host.now())
      )
        fail(400, 'Send { on, answers, code, work, stamp, rules }.');
      const now = this.agents.get(`${team.id} ${me}`);
      if (!now || agent.stamp >= now.stamp) this.agents.set(`${team.id} ${me}`, { ...agent });
      return { stamp: this.agentOf(team.id, me)!.stamp };
    }
    const problem = threadBodyProblem(body);
    if (problem) fail(400, problem);
    const { id, to, kind, text, project = null } = body as unknown as ThreadBody;
    whole(text);
    const mine = this.threads.get(`${me} ${id}`);
    if (mine) {
      const same =
        mine.team === team.id &&
        mine.owner === to &&
        mine.kind === kind &&
        mine.project === project &&
        mine.messages.find((m) => m.id === firstMessageId(id))?.text === text;
      if (!same) fail(409, 'You already started another thread with this id.');
      return this.detail(mine, me);
    }
    if (this.knows(id, me)) fail(409, 'This thread was deleted, or began with someone else.');
    if (to === me) fail(400, 'That is you. Choose a teammate.');
    const them = this.agentOf(team.id, to) ?? fail(404, 'That person is not in this team.');
    if (!them.on)
      fail(
        409,
        `${them.name}'s MyPi is not answering in this team yet. ${them.name} turns it on with \`mypi team agent on\`.`,
        THREAD_CODES.off,
      );
    if (kind === 'work' && !them.work)
      fail(409, `${them.name}'s MyPi does not take on work in this team.`, THREAD_CODES.off);
    if (project && this.projectIn(team.id, project, me) && !this.projectIn(team.id, project, to))
      fail(400, `${them.name} is not in that project. Choose another, or leave it out.`);
    // Those deleted since count too.
    const begun = [
      ...[...this.threads.values()].filter((t) => t.asker === me).map((t) => t.created),
      ...[...this.gone.values()].filter((g) => g.user === me).map((g) => g.started ?? 0),
    ];
    const since = (ms: number) => begun.filter((when) => when > this.host.now() - ms).length;
    if (since(3_600_000) >= THREAD_LIMITS.perHour || since(86_400_000) >= THREAD_LIMITS.perDay)
      fail(429, 'You started many threads in a short time. Wait a while, then try again.');
    const at = this.host.now();
    const hidden = this.knows(id, to);
    const thread: Kept = {
      id,
      team: team.id,
      asker: me,
      owner: to,
      kind,
      project,
      title: threadTitle(text),
      state: 'waiting',
      created: at,
      updated: at,
      numbers: new Map([me, ...(hidden ? [] : [to])].map((user) => [user, this.next(user)])),
      told: 0,
      messages: [],
      looked: new Map(),
      hidden,
      taken: new Map(),
    };
    this.threads.set(`${me} ${id}`, thread);
    this.add(thread, { id: firstMessageId(id), author: me, via: 'person', text, sources: [] });
    this.tell(thread);
    return this.detail(thread, me);
  }
  private knows = (id: string, user: string) =>
    this.gone.has(`${user} ${id}`) ||
    [...this.threads.values()].some(
      (t) => t.id === id && (t.asker === user || (t.owner === user && !t.hidden)),
    );
  private thread(
    route: string,
    id: string,
    messageId: string,
    me: string,
    token: string,
    body: Record<string, unknown>,
    url: URL,
  ) {
    if (route === 'GET 1 threads ') {
      const since = Math.max(0, Math.floor(Number(url.searchParams.get('since'))) || 0);
      const rows = [
        ...this.mine(me).map((thread) => ({ seq: thread.numbers.get(me)!, thread, gone: '' })),
        ...[...this.gone.values()]
          .filter((g) => g.user === me)
          .map((g) => ({ seq: g.seq, thread: null, gone: g.id })),
      ]
        .filter((row) => row.seq > since)
        .sort((a, b) => a.seq - b.seq);
      const page = rows.slice(0, this.page);
      return {
        threads: page.flatMap((row) => (row.thread ? [this.detail(row.thread, me)] : [])),
        gone: page.flatMap((row) => (row.gone ? [row.gone] : [])),
        cursor: page.at(-1)?.seq ?? since,
        more: rows.length > page.length,
        epoch: this.host.epoch() ?? '',
      };
    }
    const known = [
      'GET 2 threads ',
      'DELETE 2 threads ',
      'POST 3 threads messages',
      'POST 3 threads claim',
      'POST 3 threads state',
      'POST 3 threads seen',
      'DELETE 4 threads messages',
    ];
    if (!known.includes(route)) return undefined;
    const t = this.threadOf(id, me);
    const asked = t.owner === me;
    const movedOn = (text = 'This thread has moved on since. Look at it again.') =>
      fail(409, text, THREAD_CODES.movedOn);
    if (route === 'DELETE 2 threads ') {
      this.forget(t);
      return { ok: true };
    }
    if (route === 'POST 3 threads seen') {
      const problem = seenProblem(body);
      if (problem) fail(400, problem);
      const before = t.looked.get(me) ?? 0;
      const seen = this.look(t, me, Number(body.seq));
      if (seen > before) this.host.tell(me, 'thread', { id: t.id });
      return { seen };
    }
    if (route === 'POST 3 threads claim') return this.claim(t, me, token, body);
    if (route === 'POST 3 threads messages') {
      const problem = messageProblem(body, asked ? 'owner' : 'asker');
      if (problem) fail(400, problem);
      const message = body as unknown as MessageBody;
      whole(message.text, ...(message.sources ?? []).flatMap((s) => Object.values(s).map(String)));
      const pull = message.via === 'mypi' && t.kind === 'work';
      // Of a pull request only the address is taken: the sentence around it is this server's.
      const address = pull && pullAddress(message.text)?.address;
      const text = address ? `${SENTENCE}${address}` : message.text;
      const there = t.messages.find((m) => m.id === message.id);
      if (there) {
        if (there.author !== me || there.text !== text || there.via !== message.via)
          fail(409, 'Another message in this thread has this id.');
        return this.detail(t, me);
      }
      // Taken back since, and sent again by a computer that never heard that it had arrived: it is told
      // what the first send was, and nothing comes back.
      const taken = t.taken.get(message.id);
      if (taken === me) return this.detail(t, me);
      if (taken) fail(409, 'Another message in this thread has this id.');
      if (t.state === 'closed') movedOn('This thread is closed. Start a new one.');
      if (pull) this.mayPropose(t, me, message);
      else if (message.via === 'mypi') this.mayAnswerAlone(t, me, token, message);
      const them = this.agentOf(t.team, t.owner)!;
      if (!asked && !them.on)
        fail(409, `${them.name}'s MyPi is not answering in this team now.`, THREAD_CODES.off);
      if (t.messages.length >= THREAD_LIMITS.messages)
        fail(409, `A thread has at most ${THREAD_LIMITS.messages} messages. Start a new one.`);
      const sources = this.sourcesOf(t, message);
      this.add(t, { id: message.id, author: me, via: message.via, text, sources });
      if (!asked) this.claims.delete(t);
      const to: ThreadState = pull ? 'proposed' : asked ? 'answered' : 'waiting';
      const actor: ThreadActor = message.via === 'mypi' ? 'computer' : asked ? 'owner' : 'asker';
      this.changed(t, me, mayMove(t.kind, t.state, to, actor) ? to : undefined);
    }
    if (route === 'POST 3 threads state') {
      const { from, state } = body as unknown as StateBody;
      if (
        !hasOnly(body, ['from', 'state']) ||
        ![from, state].every((s) => THREAD_STATES.includes(s))
      )
        fail(400, 'Send { from, state }.');
      if (t.state !== from) movedOn();
      const person: ThreadActor = asked ? 'owner' : 'asker';
      if (!mayMove(t.kind, from, state, person)) {
        if (!asked || !mayMove(t.kind, from, state, 'computer'))
          fail(403, 'You cannot make this change to the thread.');
        const claim = this.claimOf(t);
        if (claim && claim.token !== token)
          fail(409, 'Another of your computers is at this thread now.', THREAD_CODES.claimed);
      }
      // Only a message makes these: alone, the asker would read of an answer and find none.
      if (state === 'answered') fail(400, 'Write the answer: that moves the thread.');
      if (state === 'proposed')
        fail(400, 'Send the message with the pull request’s address: that moves the thread.');
      this.changed(t, me, state);
    }
    if (route === 'DELETE 4 threads messages') {
      const message =
        t.messages.find((m) => m.id === messageId) ?? fail(404, 'No such message. It may be gone.');
      if (message.author !== me) fail(403, 'You can take back only what you wrote yourself.');
      if (messageId === firstMessageId(t.id))
        fail(409, 'The thread begins with this message. Delete the thread instead.');
      t.messages.splice(t.messages.indexOf(message), 1);
      t.taken.set(message.id, message.author);
      if (!asked) this.claims.delete(t);
      this.changed(t, me, this.afterTakeBack(t));
      // An answer that stands again is no news to an asker who had read it.
      if (!asked && (t.looked.get(me) ?? 0) >= t.told) this.look(t, me, Number.MAX_SAFE_INTEGER);
    }
    return this.detail(t, me);
  }
  private claim(t: Kept, me: string, token: string, body: Record<string, unknown>) {
    try {
      if (t.owner !== me) fail(403, 'Only the person who was asked can answer this thread.');
      const { stamp, rules } = body as { stamp: number; rules: string };
      if (!hasOnly(body, ['stamp', 'rules']) || !areRules(stamp, rules, this.host.now()))
        fail(400, 'Send { stamp, rules }.');
      const held = this.claimOf(t);
      if (t.state !== 'waiting' && !(t.state === 'passed' && held?.token === token))
        fail(409, 'This thread has moved on since. Look at it again.', THREAD_CODES.movedOn);
      if (!this.agentOf(t.team, me)!.on)
        fail(409, 'Your MyPi is off in this team.', THREAD_CODES.off);
      if (!this.areNewest(t.team, me, stamp, rules))
        fail(409, 'This computer does not have your newest rules yet.', THREAD_CODES.oldRules);
      if (held && held.token !== token)
        fail(409, 'Another of your computers is at this thread now.', THREAD_CODES.claimed);
      const until = this.host.now() + THREAD_LIMITS.claimMs;
      const reads = this.readsOf(t);
      this.claims.set(t, { token, stamp, rules, reads, until });
      this.asked.push({ thread: t.id, token, answer: 'held' });
      return { until, reads };
    } catch (error) {
      const answer = error instanceof Refused ? (error.code ?? String(error.status)) : 'error';
      this.asked.push({ thread: t.id, token, answer });
      throw error;
    }
  }
}
