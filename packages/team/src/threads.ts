// Threads with teammates on this computer (0.35, STEP3 A5, A6): pulled from the server, and what a
// person or their MyPi writes, sent through an outbox. The server's copy is the truth. The tables are
// `threads`, `thread_messages` and `thread_outbox` (migration 24).
//
// Three rules hold everything here:
// - What is written here is kept before it is sent, with an id made here. The server takes an id
//   once, so a send may be repeated until its answer arrives.
// - A refusal that will not pass is told to the person and never tried again.
// - Nothing here logs a word of a thread, whether it was a draft, or why a question was passed on.
import { randomBytes } from 'node:crypto';
import { getMeta, setMeta, transaction, type Row } from '@mypi/memory';
import {
  cleanLines,
  CLOCK_AHEAD,
  errorMessage,
  firstMessageId,
  isPlainId,
  MESSAGE_ID,
  messageProblem,
  serverText,
  sourceProblem,
  THREAD_ID,
  threadBodyProblem,
  threadTitle,
  UserError,
  type ClaimAnswer,
  type MessageBody,
  type SeenAnswer,
  type StateBody,
  type TeamAgentAnswer,
  type TeamAgentBody,
  type ThreadBody,
  type ThreadDetail,
  type ThreadKind,
  type ThreadMessage,
  type ThreadsAnswer,
  type ThreadSource,
  type ThreadState,
} from '@mypi/shared';
import { chosenTeams, knownTeams, printOf, rulesFor, stamp } from './agent.js';
import { passesByItself, TeamError, type TeamApi } from './api.js';
import { draftNotSent, forgetDraft, forgetLook, settleDraft } from './drafts.js';
import type { TeamSync } from './sync.js';

const AT = 'threads.at';
const OFFERED = 'threads.offered';
const PUBLISHED = 'threads.published';
const NOT_SENT = 'threads.notSent';
/** Texts that were not sent and that nobody has looked at yet, at most. */
const KEPT_REFUSALS = 20;
/** Threads read again one by one after a reconnect, at most. */
const LOOK_AGAIN = 20;
/** How long a page or a command waits for the server before it hears "on its way". */
const PATIENCE_MS = 8000;
/** An alert is for news: not for what a computer that was off for days catches up with. */
const NEWS_MS = 86_400_000;

/**
 * Where this computer is in the server's list of threads, for one account. The cursor, and each thread's
 * `seq` and `seen`, are numbers of that person's own: those of somebody else say nothing beside them.
 */
interface Place {
  account: string;
  epoch: string | null;
  cursor: number;
}
export type ThreadOp = 'start' | 'message' | 'state' | 'takeback' | 'delete' | 'seen' | 'agent';
/** What waits to go out, with who wrote it: another account on this memory never sends it. */
type OutBody = {
  by: string;
  team?: string;
  start?: ThreadBody;
  message?: MessageBody;
  state?: StateBody;
  takeback?: string;
  seq?: number;
};
interface OutRow {
  id: number;
  thread: string | null;
  op: ThreadOp;
  body: OutBody;
  attempts: number;
  next: number;
}
/** A text the server refused after its writer had left (`threads.notSent`). */
export interface NotSent {
  by: string;
  thread: string;
  text: string;
  why: string;
  at: number;
}
/** What became of a row of the outbox: sent, still on its way, or refused for good. */
export type Went = 'sent' | 'waits' | TeamError;

/**
 * Runs `work` one at a time. A call while it runs makes it run once more after that, and ends with it:
 * nothing asked for in the middle is missed.
 */
export function oneAtATime(work: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await work();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}
/** Long and random: the server hides a thread from a person who already has its id. */
const newId = (prefix: 'th' | 'tm') => `${prefix}_${randomBytes(18).toString('base64url')}`;
/** Whether a server's answer is a thread (a proxy may answer 200 with a page of its own). */
const isThread = (value: unknown): value is ThreadDetail => {
  const t = value as Partial<ThreadDetail> | null;
  return (
    !!t &&
    THREAD_ID.test(String(t.id)) &&
    [t.team, t.asker, t.owner].every(isPlainId) &&
    [t.kind, t.state].every((v) => typeof v === 'string') &&
    typeof t.seq === 'number' &&
    Array.isArray(t.messages) &&
    t.messages.every((m) => MESSAGE_ID.test(String(m?.id)) && typeof m.text === 'string')
  );
};
/** The message a thread waits on: the asker's last. */
export const lastAsked = (t: Pick<ThreadDetail, 'asker' | 'messages'>): ThreadMessage | undefined =>
  t.messages.filter((m) => m.author === t.asker).at(-1);

export class Threads {
  private readonly listeners = new Set<() => void>();
  /** Rows whose writer waits for what becomes of them. */
  private readonly watched = new Map<number, (refusal: TeamError) => void>();
  private inFlight: number | null = null;
  /** The threads the last pull listed, also those that were here already as they are. */
  private brought = new Set<string>();
  /** Set by requests.ts: the server did not take the message with a pull request's address. */
  onUnheard: ((thread: string, refusal: TeamError) => void) | undefined;
  /** Threads someone waits on right now, in a terminal or an agent: they get no alert of the answer. */
  readonly waitedOn = new Map<string, number>();
  readonly pull = oneAtATime(() => this.pullOnce());
  /** Send what is due, in the order it was written. */
  readonly flush = oneAtATime(() => this.flushOnce());

  constructor(
    readonly sync: TeamSync,
    private readonly emit: (event: string, data: Record<string, unknown>) => void = () => {},
  ) {
    sync.onThread = (data) => void this.heard(String(data.id ?? ''));
    sync.synced.push(() => this.afterSync());
    sync.pulled.push(() => void this.publish());
    sync.reconnected.push(() => void this.lookAgain());
    setInterval(() => {
      if (sync.api && this.mine().some((row) => row.next <= Date.now())) void this.flush();
    }, 2000).unref();
  }
  private get db() {
    return this.sync.db;
  }
  /** Who is signed in where: what one account wrote, another never sends. */
  private get account() {
    return `${this.sync.link?.server ?? ''}|${this.sync.me}`;
  }
  private log(line: string) {
    this.sync.options.log(`threads: ${line}`);
  }
  /** Hear of every change here: a thread, or what waits to go out. Returns how to stop. */
  on(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  /** Tell the pages and whoever listens here. */
  tell(thread?: string) {
    this.emit('team.thread', thread ? { thread } : {});
    this.wake();
  }
  /** Tell only who listens here: there is something to do. */
  wake() {
    for (const listener of this.listeners) listener();
  }

  /**
   * Tell the page on this computer alone, of something only its person may know (a second look). No
   * paired browser hears it: an event at that moment would tell the server, which passes it on. Nor does
   * anything here that calls the server.
   */
  tellHere(thread: string) {
    this.emit('team.thread', { thread, here: true });
  }

  // ─── What the server offers ─────────────────────────────────────────────────────────────────────

  /** Whether the server has threads, or had them when it last answered and cannot be asked now. */
  offered(): boolean {
    const { sync } = this;
    if (sync.features.has('threads')) return true;
    return !!sync.link && sync.state !== 'ok' && getMeta(this.db, OFFERED) === sync.link.server;
  }
  /** Say plainly why there are no threads here, or nothing when there are. */
  require() {
    const { sync } = this;
    if (!sync.link)
      throw new UserError(
        'You are not signed in, so there are no teammates yet.',
        'Sign in with `mypi login`, or join a team with `mypi team join LINK`.',
      );
    if (this.offered()) return;
    if (sync.state === 'ok')
      throw new UserError(
        'This server does not have threads yet.',
        'Ask the people who run it to update it. Then teammates can ask each other’s MyPi.',
      );
    throw new UserError(
      sync.state === 'signed-out' ? 'You are signed out.' : 'Your server cannot be reached now.',
      sync.state === 'signed-out' ? 'Run `mypi login`.' : 'Check your connection, then try again.',
    );
  }
  /** The API, while the server can be asked for threads now. */
  private api(): TeamApi | null {
    return this.sync.features.has('threads') ? this.sync.api : null;
  }

  // ─── What this computer has ─────────────────────────────────────────────────────────────────────

  /** A thread of the person signed in now, in a team they are in; else null. */
  get(id: string): ThreadDetail | null {
    const row = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id) as Row | undefined;
    return row && this.isMine(row) ? this.detail(row) : null;
  }
  /** Every such thread, or those in one state, the last changed first. */
  all(state?: ThreadState): ThreadDetail[] {
    const { me } = this.sync;
    return (
      this.db
        .prepare(
          `SELECT * FROM threads WHERE (asker = ?1 OR owner = ?1) AND (?2 IS NULL OR state = ?2)
           ORDER BY updated DESC, id`,
        )
        .all(me, state ?? null) as Row[]
    )
      .filter((row) => this.isMine(row))
      .map((row) => this.detail(row));
  }
  private isMine(row: Row) {
    const { me } = this.sync;
    return (
      !!me &&
      (row.asker === me || row.owner === me) &&
      knownTeams(this.sync).some((team) => team.id === row.team)
    );
  }
  private detail(row: Row): ThreadDetail {
    const messages = this.db
      .prepare('SELECT * FROM thread_messages WHERE thread = ? ORDER BY at')
      .all(String(row.id)) as Row[];
    return {
      id: String(row.id),
      team: String(row.team),
      asker: String(row.asker),
      owner: String(row.owner),
      askerName: String(row.asker_name),
      ownerName: String(row.owner_name),
      kind: String(row.kind) as ThreadKind,
      project: row.project == null ? null : String(row.project),
      title: String(row.title),
      state: String(row.state) as ThreadState,
      created: Number(row.created),
      updated: Number(row.updated),
      seq: Number(row.seq),
      seen: Number(row.seen),
      messages: messages.map((m) => ({
        id: String(m.id),
        author: String(m.author),
        via: m.via === 'mypi' ? 'mypi' : 'person',
        text: String(m.body),
        sources: JSON.parse(String(m.sources)) as ThreadSource[],
        at: Number(m.at),
      })),
    };
  }
  /** Keep a thread as the server gave it. One this computer has as new or newer changes nothing. */
  private keep(t: ThreadDetail, news = false): boolean {
    const { me } = this.sync;
    if (t.asker !== me && t.owner !== me) return false;
    // Deleted here, and the server does not know it yet.
    if (this.mine().some((row) => row.op === 'delete' && row.thread === t.id)) return false;
    const found = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(t.id) as
      | Row
      | undefined;
    const before =
      found && found.asker === t.asker && found.owner === t.owner ? this.detail(found) : null;
    const seen = Math.max(before?.seen ?? 0, Number(t.seen) || 0);
    if (before && before.seq >= t.seq) {
      if (seen === before.seen) return false;
      this.db.prepare('UPDATE threads SET seen = ? WHERE id = ?').run(seen, t.id);
      return true;
    }
    // A thread by this id between two other people (two accounts on one memory) gives way.
    if (found && !before) this.forget(t.id);
    this.db
      .prepare(
        `INSERT INTO threads(id, team, asker, owner, asker_name, owner_name, kind, project, title,
           state, created, updated, seq, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET team = excluded.team, asker_name = excluded.asker_name,
           owner_name = excluded.owner_name, kind = excluded.kind, project = excluded.project,
           title = excluded.title, state = excluded.state, created = excluded.created,
           updated = excluded.updated, seq = excluded.seq, seen = excluded.seen`,
      )
      .run(
        t.id,
        t.team,
        t.asker,
        t.owner,
        serverText(t.askerName) || 'A teammate',
        serverText(t.ownerName) || 'A teammate',
        t.kind,
        typeof t.project === 'string' ? serverText(t.project) : null,
        serverText(t.title),
        t.state,
        Number(t.created) || 0,
        Number(t.updated) || 0,
        t.seq,
        seen,
      );
    this.db.prepare('DELETE FROM thread_messages WHERE thread = ?').run(t.id);
    for (const m of t.messages) this.addMessage(t.id, m);
    settleDraft(this.sync, t);
    if (news) this.alert(before, t);
    return true;
  }
  private addMessage(thread: string, m: ThreadMessage) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO thread_messages(id, thread, author, via, body, sources, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(m.id),
        thread,
        String(m.author),
        m.via === 'mypi' ? 'mypi' : 'person',
        cleanLines(String(m.text ?? '')),
        JSON.stringify(Array.isArray(m.sources) ? m.sources.filter((s) => !sourceProblem(s)) : []),
        Number(m.at) || 0,
      );
  }
  /** Remove a thread from this computer, with its draft. The day's counts of answers stay. */
  private forget(id: string) {
    this.db.prepare('DELETE FROM threads WHERE id = ?').run(id);
    forgetDraft(this.sync, id);
  }
  /**
   * News for the person: a question their MyPi passed to them, or an answer they got. It names the
   * teammate, and says nothing of why a question was passed on or of a draft.
   */
  private alert(before: ThreadDetail | null, t: ThreadDetail) {
    if (Date.now() - t.updated > NEWS_MS) return;
    const last = t.messages.at(-1);
    const isNew = (m?: ThreadMessage) => !!m && !before?.messages.some((old) => old.id === m.id);
    if (t.owner === this.sync.me && t.state === 'passed') {
      if (before && before.state !== 'waiting' && !isNew(lastAsked(t))) return;
      const asker = serverText(t.askerName) || 'A teammate';
      this.emit('team.ask', {
        thread: t.id,
        message:
          t.kind === 'work'
            ? `${asker} asks you to get something done.`
            : `${asker} asks your MyPi a question it passed to you.`,
        detail: serverText(t.title),
      });
    }
    if (t.asker === this.sync.me && t.state === 'proposed' && before?.state !== 'proposed') {
      this.emit('team.answer', {
        thread: t.id,
        message: `${serverText(t.ownerName) || 'A teammate'}'s MyPi opened a pull request for you.`,
        detail: serverText(t.title),
      });
    }
    if (t.asker === this.sync.me && t.state === 'answered' && last?.author === t.owner) {
      if (!isNew(last) || this.waitedOn.get(t.id)) return;
      this.emit('team.answer', {
        thread: t.id,
        message: `${serverText(t.ownerName) || 'A teammate'} answered.`,
        detail: serverText(t.title),
      });
    }
  }

  // ─── From the server ────────────────────────────────────────────────────────────────────────────

  private place(): Place {
    const at = getMeta<Place>(this.db, AT);
    return at?.account === this.account ? at : { account: this.account, epoch: null, cursor: 0 };
  }
  private async pullOnce() {
    const api = this.api();
    if (!api) return;
    this.brought = new Set();
    const changed = new Set<string>();
    let left = false;
    try {
      const place = this.place();
      const last = getMeta<Place>(this.db, AT);
      // Somebody else was signed in here, and the threads the two share have that person's numbers.
      if (last && last.account !== this.account)
        this.db
          .prepare('UPDATE threads SET seq = 0, seen = 0 WHERE asker = ?1 OR owner = ?1')
          .run(this.sync.me);
      // From the start, the list is whole: what is not on it is not there any more.
      let whole = place.cursor === 0;
      // The first list of all is what was there before this computer: it brings no news.
      let news = place.epoch !== null;
      const listed = new Set<string>();
      for (let page = 0; page < 1000; page++) {
        const answer = await api.get<ThreadsAnswer>(`threads?since=${place.cursor}`);
        if (this.sync.api !== api) return;
        if (!Array.isArray(answer.threads) || typeof answer.cursor !== 'number')
          throw new Error('the server gave no list');
        const epoch = answer.epoch ?? '';
        if (place.epoch !== null && place.epoch !== epoch) {
          // The server came back from a copy. Its numbers say nothing about those here.
          Object.assign(place, { epoch, cursor: 0 });
          news = false;
          this.db
            .prepare('UPDATE threads SET seq = 0 WHERE asker = ?1 OR owner = ?1')
            .run(this.sync.me);
          setMeta(this.db, PUBLISHED, null);
          whole = true;
          listed.clear();
          continue;
        }
        transaction(this.db, () => {
          for (const t of answer.threads.filter(isThread)) {
            listed.add(t.id);
            this.brought.add(t.id);
            if (this.keep(t, news)) changed.add(t.id);
          }
          for (const id of answer.gone ?? []) this.wentAway(String(id));
          Object.assign(place, { epoch, cursor: Math.max(place.cursor, answer.cursor) });
          if (!answer.more) this.keepOnly(whole ? listed : null, place.cursor);
          setMeta(this.db, AT, place);
        });
        left ||= whole || !!answer.gone?.length;
        if (!answer.more) break;
      }
    } catch (error) {
      if (this.sync.api === api) this.log(`not pulled: ${errorMessage(error)}`);
    }
    if (this.sync.api !== api) return;
    if (left || changed.size > 1) this.tell();
    else for (const id of changed) this.tell(id);
  }
  /** A thread was deleted, for both. Nothing more is sent to it, and its writer hears of that. */
  private wentAway(id: string) {
    const unsent = this.mine().some(
      (row) => row.thread === id && row.op === 'message' && row.body.message!.via === 'person',
    );
    if (unsent)
      this.emit('team.unsent', { message: 'Not sent: that thread was deleted meanwhile.' });
    this.db.prepare('DELETE FROM thread_outbox WHERE thread = ?').run(id);
    this.forget(id);
  }
  /**
   * At the end of a list: threads of yours the server does not have go, but not those it never got.
   * After a whole one (`listed`) that is every thread it did not name. After any other, what still has
   * no number since the server came back from a copy: that whole list was broken off.
   */
  private keepOnly(listed: Set<string> | null, cursor: number) {
    const rows = this.db
      .prepare('SELECT id FROM threads WHERE (asker = ?1 OR owner = ?1) AND seq <= ?2')
      .all(this.sync.me, listed ? cursor : 0) as Row[];
    if (!rows.length) return;
    const unsent = new Set([
      ...this.mine().flatMap((row) => (row.op === 'start' ? [row.thread] : [])),
      ...this.notSent().map((n) => n.thread),
    ]);
    for (const id of rows.map((row) => String(row.id)))
      if (!listed?.has(id) && !unsent.has(id)) this.wentAway(id);
  }
  /** Read one thread. Null when it cannot be read now, or is not there. */
  async read(id: string): Promise<ThreadDetail | null> {
    const api = this.api();
    if (!api) return null;
    const answer = await api.get<unknown>(`threads/${id}`).catch(() => null);
    if (this.sync.api !== api || !isThread(answer)) return null;
    if (transaction(this.db, () => this.keep(answer))) this.tell(id);
    return answer;
  }
  /**
   * The live event `thread`. That you looked at one elsewhere is no change of it, so the list does not
   * bring it: then the thread is read by itself, while it looks unread here.
   */
  private async heard(id: string) {
    await this.pull();
    const t = this.sync.api ? this.get(id) : null;
    if (t && t.seq > t.seen && !this.brought.has(id)) await this.read(id);
  }
  /** After a reconnect: what looks unread here may have been looked at elsewhere meanwhile. */
  private async lookAgain() {
    if (!this.api()) return;
    const unread = this.all('answered').filter((t) => t.asker === this.sync.me && t.seq > t.seen);
    for (const t of unread.slice(0, LOOK_AGAIN)) await this.read(t.id);
  }
  /** With each sync that went through: the server answers, so everything that waits goes now. */
  private async afterSync() {
    const { sync } = this;
    if (!sync.api || !sync.link) return;
    const server = sync.features.has('threads') ? sync.link.server : null;
    if ((getMeta(this.db, OFFERED) ?? null) !== server) setMeta(this.db, OFFERED, server);
    if (!server) return;
    await this.pull();
    if (!sync.api) return;
    void this.publish();
    this.db.prepare('UPDATE thread_outbox SET next = 0').run();
    await this.flush();
    if (sync.api) this.tell();
  }

  // ─── To the server ──────────────────────────────────────────────────────────────────────────────

  private toRow = (row: Row): OutRow => ({
    id: Number(row.id),
    thread: row.thread == null ? null : String(row.thread),
    op: String(row.op) as ThreadOp,
    body: JSON.parse(String(row.body)) as OutBody,
    attempts: Number(row.attempts),
    next: Number(row.next),
  });
  /** What this account has waiting, in the order it was written. */
  mine(): OutRow[] {
    if (!this.sync.me) return [];
    return (this.db.prepare('SELECT * FROM thread_outbox ORDER BY id').all() as Row[])
      .map(this.toRow)
      .filter((row) => row.body.by === this.account);
  }
  private row(id: number): OutRow | null {
    const row = this.db.prepare('SELECT * FROM thread_outbox WHERE id = ?').get(id) as
      | Row
      | undefined;
    return row ? this.toRow(row) : null;
  }
  private drop(id: number) {
    this.db.prepare('DELETE FROM thread_outbox WHERE id = ?').run(id);
  }
  private queue(op: ThreadOp, thread: string | null, body: Omit<OutBody, 'by'>): number {
    return Number(
      this.db
        .prepare('INSERT INTO thread_outbox(thread, op, body) VALUES (?, ?, ?)')
        .run(thread, op, JSON.stringify({ by: this.account, ...body })).lastInsertRowid,
    );
  }
  private async flushOnce() {
    const api = this.api();
    if (!api) return;
    // One that waits holds back what was written after it in the same thread, and nothing else.
    const held = new Set<string>();
    for (const { id } of this.mine()) {
      const row = this.row(id);
      const lane = row && (row.thread ?? `team:${row.body.team}`);
      if (!row || !lane || held.has(lane)) continue;
      if (row.next > Date.now()) {
        held.add(lane);
        continue;
      }
      const went = await this.sendRow(api, row);
      if (went === 'stop') return;
      if (went === 'waits') held.add(lane);
    }
  }
  /** Send one row. `stop`: the server cannot be asked now, or somebody else is signed in. */
  private async sendRow(api: TeamApi, row: OutRow): Promise<'went' | 'waits' | 'stop'> {
    this.inFlight = row.id;
    let kept: (() => void) | null = null;
    let refusal: TeamError | null = null;
    try {
      kept = await this.request(api, row);
    } catch (error) {
      refusal = error instanceof TeamError ? error : new TeamError(0, errorMessage(error));
    } finally {
      this.inFlight = null;
    }
    // The row stays, and is sent again: the server takes an id once.
    if (this.sync.api !== api) return 'stop';
    // What was to go is gone already: deleted, or taken back, from another page or by the other one.
    if (refusal?.status === 404 && ['delete', 'takeback', 'seen'].includes(row.op)) {
      refusal = null;
      kept = () => void this.pull();
    }
    // The switch, sent while this computer's clock is ahead: it goes again until that is set right.
    const ahead = refusal?.code === CLOCK_AHEAD;
    if (refusal && (ahead || passesByItself(refusal.status))) {
      this.db
        .prepare(
          'UPDATE thread_outbox SET attempts = attempts + 1, next = ?, error = ? WHERE id = ?',
        )
        .run(
          Date.now() + Math.min(3_600_000, 2000 * 2 ** Math.min(row.attempts, 10)),
          ahead ? CLOCK_AHEAD : String(refusal.status),
          row.id,
        );
      // Your MyPi's page says so.
      if (ahead) this.emit('team.changed', {});
      return [0, 401, 426].includes(refusal.status) ? 'stop' : 'waits';
    }
    transaction(this.db, () => {
      this.drop(row.id);
      if (refusal) this.refused(row, refusal);
      else kept!();
    });
    this.tell(row.thread ?? undefined);
    if (refusal) {
      this.log(`${row.op} refused (${refusal.status}${refusal.code ? `, ${refusal.code}` : ''})`);
      this.watched.get(row.id)?.(refusal);
      // The thread is not as it was here.
      if (row.thread) void this.pull();
    }
    return 'went';
  }
  /** Ask the server, and say how its answer is kept. */
  private async request(api: TeamApi, { op, thread, body }: OutRow): Promise<() => void> {
    const path = `threads/${thread}`;
    const detail = async (method: string, where: string, sent?: unknown) => {
      const answer = await api.request<unknown>(method, where, sent);
      if (!isThread(answer)) throw new TeamError(0, 'The server gave no thread.');
      return () => void this.keepOwn(answer);
    };
    switch (op) {
      case 'start':
        return detail('POST', `teams/${body.team}/threads`, body.start);
      case 'message':
        return detail('POST', `${path}/messages`, body.message).catch((error: unknown) => {
          // A quote that is not the team's any more does not hold back a person's own words.
          const { sources, ...plain } = body.message!;
          const refused = error instanceof TeamError && error.status === 400;
          if (!refused || !sources?.length || plain.via === 'mypi') throw error;
          return detail('POST', `${path}/messages`, plain);
        });
      case 'state':
        return detail('POST', `${path}/state`, body.state);
      case 'takeback':
        return detail('DELETE', `${path}/messages/${body.takeback}`);
      case 'delete': {
        const { ok } = await api.request<{ ok?: unknown }>('DELETE', path);
        if (ok !== true) throw new TeamError(0, 'The server did not say that it is deleted.');
        return () => {};
      }
      case 'seen': {
        const { seen } = await api.post<SeenAnswer>(`${path}/seen`, { seq: body.seq });
        return () =>
          void this.db
            .prepare('UPDATE threads SET seen = max(seen, ?) WHERE id = ?')
            .run(Number(seen) || 0, thread);
      }
      case 'agent': {
        const now = this.agentBody(body.team!);
        const answer = await api.request<TeamAgentAnswer>('PUT', `teams/${body.team}/agent`, now);
        if (typeof answer.stamp !== 'number') throw new TeamError(0, 'The server gave no stamp.');
        return () => this.markPublished(body.team!, now);
      }
    }
  }
  /** Keep the thread as it is after a change of your own, which is no news to you. */
  private keepOwn(t: ThreadDetail) {
    const before = this.get(t.id);
    this.keep(t);
    const news = before && before.seq > before.seen && before.seq > 0;
    if (!news) this.db.prepare('UPDATE threads SET seen = max(seen, seq) WHERE id = ?').run(t.id);
  }
  /** An answer your MyPi queued did not go: it counts for no limit, and gets no second look. */
  private forgetAnswer(message: string) {
    this.db.prepare('DELETE FROM agent_answers WHERE message = ?').run(message);
    forgetLook(this.sync, message);
  }
  /** What a refusal undoes, and what is kept for the person when nobody waited for it. */
  private refused(row: OutRow, refusal: TeamError) {
    const { op, thread, body } = row;
    const waited = this.watched.has(row.id);
    if (!thread) {
      // The switch: not sent again until something changes.
      if (body.team) this.markPublished(body.team, this.agentBody(body.team));
      return;
    }
    if (op === 'message' && body.message!.via === 'mypi') {
      // Of a request: where its pull request is. That goes again once what was in the way is over.
      if (this.get(thread)?.kind === 'work') this.onUnheard?.(thread, refusal);
      else this.forgetAnswer(body.message!.id);
      return;
    }
    if (op !== 'start' && op !== 'message') return;
    const texts = [body.start?.text ?? body.message!.text];
    if (op === 'start') {
      // What was written after it has no thread to go to.
      for (const later of this.mine().filter((r) => r.thread === thread)) {
        if (later.body.message) texts.push(later.body.message.text);
        this.drop(later.id);
      }
      if (waited) this.forget(thread);
    } else draftNotSent(this.sync, thread);
    if (waited) return;
    const other = this.get(thread);
    const name = other ? (other.asker === this.sync.me ? other.ownerName : other.askerName) : null;
    const why = refusal.message;
    const entry = { by: this.account, thread, text: texts.join('\n\n'), why, at: Date.now() };
    const kept = getMeta<NotSent[]>(this.db, NOT_SENT) ?? [];
    setMeta(this.db, NOT_SENT, [...kept, entry].slice(-KEPT_REFUSALS));
    this.emit('team.unsent', {
      thread,
      message: `Not sent${name ? ` to ${name}` : ''}: ${why}`,
    });
  }
  /** What was refused and not looked at yet. */
  notSent(): NotSent[] {
    return (getMeta<NotSent[]>(this.db, NOT_SENT) ?? []).filter((n) => n.by === this.account);
  }
  private clearNotSent(thread: string) {
    const all = getMeta<NotSent[]>(this.db, NOT_SENT) ?? [];
    const left = all.filter((n) => n.by !== this.account || n.thread !== thread);
    if (left.length !== all.length) setMeta(this.db, NOT_SENT, left);
  }
  /** Send one row now, and say what became of it. */
  async send(id: number, patience = PATIENCE_MS): Promise<Went> {
    let refusal: TeamError | null = null as TeamError | null;
    this.watched.set(id, (error) => (refusal = error));
    let timer: NodeJS.Timeout | undefined;
    try {
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, patience);
      });
      await Promise.race([this.flush(), late]);
    } finally {
      clearTimeout(timer);
      this.watched.delete(id);
    }
    return refusal ?? (this.sync.api && !this.row(id) ? 'sent' : 'waits');
  }
  /** The same for a person: a refusal is theirs to read. True: the server has it. */
  private async submit(id: number): Promise<boolean> {
    const went = await this.send(id);
    if (went instanceof TeamError) throw new UserError(went.message, undefined, 'REFUSED');
    return went === 'sent';
  }
  /** Written here and on no server: it can still be taken away without a trace. */
  private unsent = (row: OutRow) => row.attempts === 0 && this.inFlight !== row.id;

  // ─── What a person does ─────────────────────────────────────────────────────────────────────────

  /** Start a thread. Its first message waits here when the server cannot be reached. */
  async start(
    team: string,
    to: { id: string; name: string },
    start: { kind: ThreadKind; text: string; project?: string },
  ): Promise<{ id: string; sent: boolean }> {
    this.require();
    const { sync } = this;
    const id = newId('th');
    const body: ThreadBody = { id, to: to.id, ...start };
    const problem = threadBodyProblem(body);
    if (problem) throw new UserError(problem, undefined, 'BAD_REQUEST');
    const at = Date.now();
    const row = transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO threads(id, team, asker, owner, asker_name, owner_name, kind, project, title,
             state, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
        )
        .run(
          id,
          team,
          sync.me,
          to.id,
          sync.link!.user.name,
          to.name,
          start.kind,
          start.project ?? null,
          threadTitle(start.text),
          at,
          at,
        );
      this.addMessage(id, {
        id: firstMessageId(id),
        author: sync.me,
        via: 'person',
        text: start.text,
        sources: [],
        at,
      });
      return this.queue('start', id, { team, start: body });
    });
    return { id, sent: await this.submit(row) };
  }
  /** Write in a thread, as the person. `also` is kept in the same step. */
  async say(
    t: ThreadDetail,
    text: string,
    sources: ThreadSource[] = [],
    also: () => void = () => {},
  ): Promise<boolean> {
    this.require();
    const message: MessageBody = {
      id: newId('tm'),
      text,
      via: 'person',
      ...(sources.length ? { sources } : {}),
    };
    const problem = messageProblem(message, t.asker === this.sync.me ? 'asker' : 'owner');
    if (problem) throw new UserError(problem, undefined, 'BAD_REQUEST');
    const row = transaction(this.db, () => {
      also();
      this.clearNotSent(t.id);
      return this.queue('message', t.id, { message });
    });
    return this.submit(row);
  }
  /** End a thread, or say "Not now" to a request. */
  async move(t: ThreadDetail, state: ThreadState): Promise<boolean> {
    this.require();
    return this.submit(this.queue('state', t.id, { state: { from: t.state, state } }));
  }
  /** Take back a message of your own, or one your MyPi sent for you. */
  async takeBack(t: ThreadDetail, message: string): Promise<boolean> {
    this.require();
    const waiting = this.mine().find((row) => row.body.message?.id === message);
    if (waiting && this.unsent(waiting)) {
      transaction(this.db, () => {
        this.drop(waiting.id);
        this.forgetAnswer(message);
        draftNotSent(this.sync, t.id);
      });
      this.tell(t.id);
      return true;
    }
    return this.submit(this.queue('takeback', t.id, { takeback: message }));
  }
  /** Delete a thread, for both. It is gone here at once. */
  async remove(t: ThreadDetail): Promise<boolean> {
    this.require();
    const start = this.mine().find((row) => row.op === 'start' && row.thread === t.id);
    const never = start ? this.unsent(start) : t.seq === 0;
    const row = transaction(this.db, () => {
      // What is being sent now, or may have arrived, goes first. Then it is deleted there too.
      for (const waiting of this.mine().filter((r) => r.thread === t.id))
        if (never || this.unsent(waiting)) this.drop(waiting.id);
      this.clearNotSent(t.id);
      this.forget(t.id);
      return never ? null : this.queue('delete', t.id, {});
    });
    this.tell(t.id);
    return row === null || this.submit(row);
  }
  /** You looked at a thread as it is here. The other person never learns it. */
  look(t: ThreadDetail) {
    // Until the first list of an account, the numbers here may be somebody else's.
    const news = t.seq > t.seen && this.place().epoch !== null;
    transaction(this.db, () => {
      // One that never reached the server stays until it is deleted, with why.
      if (t.seq > 0) this.clearNotSent(t.id);
      if (!news) return;
      this.db.prepare('UPDATE threads SET seen = max(seen, seq) WHERE id = ?').run(t.id);
      for (const row of this.mine())
        if (row.op === 'seen' && row.thread === t.id && this.inFlight !== row.id) this.drop(row.id);
      this.queue('seen', t.id, { seq: t.seq });
    });
    this.tell(t.id);
    if (news) void this.flush();
  }

  // ─── What this person's MyPi does ───────────────────────────────────────────────────────────────

  private agentBody(team: string): TeamAgentBody {
    const { on, answers, code, work } = rulesFor(this.sync, team);
    return { on, answers, code, work, stamp: stamp(this.sync), rules: printOf(this.sync) };
  }
  private published = () =>
    getMeta<{ account: string; teams: Record<string, string> } | null>(this.db, PUBLISHED);
  private markPublished(team: string, body: TeamAgentBody) {
    const known = this.published();
    const teams = known?.account === this.account ? known.teams : {};
    setMeta(this.db, PUBLISHED, {
      account: this.account,
      teams: { ...teams, [team]: JSON.stringify(body) },
    });
  }
  /**
   * Tell the server your switch, with the stamp and the print of your rules, in each team where you
   * ever set it and where that changed since the server last heard: after a change here, and after a
   * sync that brought one from another computer. It ends once the server has said something to that.
   */
  async publish(): Promise<void> {
    if (!this.sync.api || !this.offered()) return;
    const known = this.published();
    const teams = known?.account === this.account ? known.teams : {};
    const waiting = new Set(this.mine().flatMap((r) => (r.op === 'agent' ? [r.body.team] : [])));
    let queued = false;
    for (const team of chosenTeams(this.sync)) {
      if (waiting.has(team) || teams[team] === JSON.stringify(this.agentBody(team))) continue;
      this.queue('agent', null, { team });
      queued = true;
    }
    if (queued) await this.flush();
  }
  /** Whether your MyPi is on in any team you are in. */
  anyOn(): boolean {
    return knownTeams(this.sync).some((team) => rulesFor(this.sync, team.id).on);
  }
  /**
   * Hold a thread as the computer that answers it, by the rules as they are here now. A refusal is a
   * `TeamError` whose code says what to do (`THREAD_CODES`).
   */
  async claim(id: string): Promise<ClaimAnswer> {
    const api = this.api();
    if (!api) throw new TeamError(0, 'The server cannot be asked now.');
    const answer = await api.post<ClaimAnswer>(`threads/${id}/claim`, {
      stamp: stamp(this.sync),
      rules: printOf(this.sync),
    });
    if (!Array.isArray(answer.reads)) throw new TeamError(0, 'The server gave no claim.');
    return answer;
  }
  /** Move a thread to its person, as the computer that holds it. */
  async pass(id: string): Promise<void> {
    const api = this.api();
    if (!api) throw new TeamError(0, 'The server cannot be asked now.');
    const body: StateBody = { from: 'waiting', state: 'passed' };
    const answer = await api.post<unknown>(`threads/${id}/state`, body);
    if (!isThread(answer)) throw new TeamError(0, 'The server gave no thread.');
    if (this.sync.api !== api) return;
    if (transaction(this.db, () => this.keep(answer, true))) this.tell(id);
  }
  /**
   * Move a thread now, or not at all: nothing waits in the outbox. For a step the person's computer takes
   * only when the server has it, so that two of their computers never do the same work.
   */
  async moveNow(t: Pick<ThreadDetail, 'id' | 'state'>, state: ThreadState): Promise<void> {
    const api = this.api();
    if (!api) throw new TeamError(0, 'The server cannot be asked now.');
    const answer = await api.post<unknown>(`threads/${t.id}/state`, { from: t.state, state });
    if (!isThread(answer)) throw new TeamError(0, 'The server gave no thread.');
    if (this.sync.api !== api) throw new TeamError(0, 'Somebody else signed in meanwhile.');
    transaction(this.db, () => this.keepOwn(answer));
    this.tell(t.id);
  }
  /**
   * Queue an answer your MyPi gives by itself. `keep` counts it for the day's limits in the same step,
   * or says that a limit was reached meanwhile: then nothing is queued, and this is null.
   */
  queueAnswer(
    id: string,
    answer: { text: string; sources: ThreadSource[] },
    keep: (message: string) => boolean,
  ): number | null {
    const message: MessageBody = { id: newId('tm'), via: 'mypi', ...answer };
    return transaction(this.db, () =>
      keep(message.id) ? this.queue('message', id, { message }) : null,
    );
  }
  /**
   * Tell who asked for work where its pull request is, as the one thing your MyPi writes there. The server
   * moves the thread to `proposed` by it (STEP3 A9). `also` is kept in the same step, so it goes once.
   */
  propose(t: Pick<ThreadDetail, 'id'>, url: string, also: () => void) {
    const message: MessageBody = {
      id: newId('tm'),
      via: 'mypi',
      text: `The pull request is open: ${url}`,
    };
    transaction(this.db, () => {
      also();
      this.queue('message', t.id, { message });
    });
    void this.flush();
  }
  /** Threads that wait for this computer to answer, the longest waiting first. */
  toAnswer(): ThreadDetail[] {
    const busy = new Set(this.mine().map((row) => row.thread));
    return this.all('waiting')
      .filter((t) => t.owner === this.sync.me && !busy.has(t.id))
      .filter((t) => rulesFor(this.sync, t.team).on)
      .sort((a, b) => a.updated - b.updated);
  }
}
