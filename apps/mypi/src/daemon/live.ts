// Live Pi sessions (0.18): each one's MyPi extension opens a channel here (`Upgrade: mypi-live`),
// says who it is, and keeps its state up to date. A session is live while its channel is open;
// after it closes, a short grace covers a reload or a hand-over to a new background service.
import { randomUUID } from 'node:crypto';
import {
  LIVE_CHANNEL,
  plainText,
  UserError,
  type Channel,
  type Frame,
  type SessionAgent,
  type SessionState,
  type SessionVia,
  type SessionWaiting,
  SESSION_ID,
} from '@mypi/shared';

export interface LiveSession {
  id: string;
  file: string | null;
  cwd: string;
  mode: string;
  pid: number;
  model: string | null;
  reason: string;
  via: SessionVia;
  host: string | null;
  trusted: boolean;
  version: string;
  agent: SessionAgent;
  /** The agent's own id when it differs from MyPi's (a Codex thread). */
  agentSession?: string;
  started: number;
  activity: number;
  state: SessionState;
  tool?: string;
  waiting?: SessionWaiting;
  queued: number;
  /** The newest channel for this session (input goes here) and any older ones still open. */
  channel: Channel;
  others: Set<Channel>;
}
/** How long a closed session stays listed as live, in case it comes back (a reload). */
const GRACE = 10_000;
/** State changes reach the page at most this often per session. */
const CHANGED_EVERY = 500;
const STATES: readonly SessionState[] = [
  'idle',
  'thinking',
  'tool',
  'waiting',
  'compacting',
  'failed',
  'starting',
];
const text = (value: unknown, max: number) =>
  typeof value === 'string' ? plainText(value).slice(0, max) : '';
export class LiveRegistry {
  private live = new Map<string, LiveSession>();
  private ending = new Map<string, ReturnType<typeof setTimeout>>();
  private changedAt = new Map<string, number>();
  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<(session: LiveSession, frame: Frame) => void>();
  private changes = new Set<(session: LiveSession, ended: boolean) => void>();
  private hellos = new Set<(session: LiveSession) => void>();
  /** Requests sent to sessions, waiting for their reply. */
  private waiting = new Map<
    string,
    { channel: Channel; resolve: (frame: Frame) => void; reject: (error: Error) => void }
  >();
  constructor(
    private emit: (type: string, data: Record<string, unknown>) => void,
    private log: (line: string) => void,
  ) {}
  get size() {
    return this.live.size;
  }
  list(): LiveSession[] {
    return [...this.live.values()];
  }
  get(id: string) {
    return this.live.get(id);
  }
  /** Send a frame to a live session's newest channel; false when it is not live. */
  send(id: string, frame: Frame): boolean {
    return this.live.get(id)?.channel.send(frame) ?? false;
  }
  /**
   * Ask a live session something (a message typed from a browser, Stop) and wait for its reply.
   * No channel, or a channel that closes first: RETRY (a reload or a hand-over; the page tries
   * again with the same id, and the session never delivers one twice).
   */
  request(id: string, frame: Frame, timeout = 12_000): Promise<Frame> {
    const session = this.live.get(id);
    if (!session || session.channel.closed)
      return Promise.reject(
        new UserError('That session is not reachable right now. Trying again.', undefined, 'RETRY'),
      );
    const ask = randomUUID();
    const channel = session.channel;
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(ask);
        reject(new UserError('The session did not answer in time.', undefined, 'TIMEOUT'));
      }, timeout);
      this.waiting.set(ask, {
        channel,
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      if (!channel.send({ ...frame, id: ask })) {
        this.waiting.delete(ask);
        clearTimeout(timer);
        reject(
          new UserError(
            'That session is not reachable right now. Trying again.',
            undefined,
            'RETRY',
          ),
        );
      }
    });
  }
  /** Frames from live sessions other than hello and state (the watchers and actions use them). */
  onFrame(listener: (session: LiveSession, frame: Frame) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** Every state change of a live session, and its end (the watchers follow these). */
  onChange(listener: (session: LiveSession, ended: boolean) => void) {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }
  /** Each hello: a session that starts, or one that connects again (a reload, a new service). */
  onHello(listener: (session: LiveSession) => void) {
    this.hellos.add(listener);
    return () => this.hellos.delete(listener);
  }
  /** A new channel: it says hello first, then keeps its state up to date. */
  attach(channel: Channel) {
    let id: string | null = null;
    channel.onFrame((frame) => {
      if (frame.type === 'hello') {
        const next = this.hello(channel, frame);
        if (!next) return channel.close();
        if (id && id !== next) this.closed(id, channel);
        id = next;
        return;
      }
      const session = id ? this.live.get(id) : undefined;
      if (!session) return;
      if (frame.type === 'ping') return void channel.send({ type: 'pong' });
      if (frame.type === 'reply') {
        const ask = this.waiting.get(String(frame.id ?? ''));
        if (ask?.channel === channel) {
          this.waiting.delete(String(frame.id));
          ask.resolve(frame);
        }
        return;
      }
      session.activity = Date.now();
      if (frame.type === 'state') return this.state(session, frame);
      // A commit can name the file Pi has just written.
      if (frame.type === 'commit' && typeof frame.file === 'string' && frame.file)
        session.file = frame.file;
      for (const listener of this.listeners) listener(session, frame);
    });
    channel.onClose(() => {
      // Requests it had not answered: the page tries again (with the same id).
      for (const [ask, waiting] of this.waiting)
        if (waiting.channel === channel) {
          this.waiting.delete(ask);
          waiting.reject(
            new UserError(
              'That session is not reachable right now. Trying again.',
              undefined,
              'RETRY',
            ),
          );
        }
      if (id) this.closed(id, channel);
    });
  }
  private hello(channel: Channel, frame: Frame): string | null {
    const id = text(frame.session, 80);
    if (!SESSION_ID.test(id)) return null;
    clearTimeout(this.ending.get(id));
    this.ending.delete(id);
    const was = this.live.get(id);
    const via = frame.via === 'dashboard' || frame.via === 'terminal' ? frame.via : 'other';
    const session: LiveSession = {
      id,
      file: typeof frame.file === 'string' && frame.file ? frame.file : (was?.file ?? null),
      cwd: text(frame.cwd, 4096),
      mode: text(frame.mode, 16) || 'tui',
      pid: Number(frame.pid) || 0,
      model: text(frame.model, 200) || null,
      reason: text(frame.reason, 20) || 'startup',
      via,
      host: text(frame.host, 80) || null,
      trusted: frame.trusted === true,
      version: text(frame.version, 40),
      agent: frame.agent === 'claude-code' || frame.agent === 'codex' ? frame.agent : 'pi',
      ...(typeof frame.agentSession === 'string' && SESSION_ID.test(frame.agentSession)
        ? { agentSession: frame.agentSession }
        : {}),
      started: was?.started ?? Date.now(),
      activity: Date.now(),
      state: was?.state ?? 'idle',
      queued: was?.queued ?? 0,
      channel,
      others: new Set(was ? [...was.others, ...(was.channel.closed ? [] : [was.channel])] : []),
    };
    for (const other of session.others) if (other.closed) session.others.delete(other);
    this.live.set(id, session);
    // The same session open twice: both would write to its file and mix up its history.
    if (session.others.size)
      channel.send({
        type: 'notice',
        text: 'This session is also open in another Pi. Close one: both writing would mix up its history.',
      });
    this.changed(session, true);
    for (const listener of this.changes) listener(session, false);
    for (const listener of this.hellos) listener(session);
    return id;
  }
  private state(session: LiveSession, frame: Frame) {
    const state = STATES.includes(frame.state as SessionState)
      ? (frame.state as SessionState)
      : 'idle';
    session.state = state;
    const tool = text(frame.tool, 120);
    if (tool) session.tool = tool;
    else delete session.tool;
    const waiting = frame.waiting as SessionWaiting | undefined;
    if (waiting && typeof waiting === 'object' && typeof waiting.kind === 'string')
      session.waiting = {
        kind: waiting.kind === 'approval' || waiting.kind === 'dialog' ? waiting.kind : 'terminal',
        title: text(waiting.title, 200),
      };
    else delete session.waiting;
    session.queued = Math.max(0, Math.min(1000, Number(frame.queued) || 0));
    this.changed(session);
    for (const listener of this.changes) listener(session, false);
  }
  private closed(id: string, channel: Channel) {
    const session = this.live.get(id);
    if (!session) return;
    session.others.delete(channel);
    if (session.channel !== channel) return;
    // Another channel for it is still open: that one carries on.
    const [next] = [...session.others].filter((other) => !other.closed);
    if (next) {
      session.others.delete(next);
      session.channel = next;
      return;
    }
    clearTimeout(this.ending.get(id));
    this.ending.set(
      id,
      setTimeout(() => {
        this.ending.delete(id);
        const ended = this.live.get(id);
        if (ended?.channel !== channel) return;
        this.live.delete(id);
        for (const listener of this.changes) listener(ended, true);
        this.changedAt.delete(id);
        clearTimeout(this.pending.get(id));
        this.pending.delete(id);
        this.emit('sessions.ended', { session: id });
      }, GRACE),
    );
  }
  /** Tell the pages (no content: the state only), at most every half second per session. */
  private changed(session: LiveSession, now = false) {
    const fire = () => {
      this.pending.delete(session.id);
      this.changedAt.set(session.id, Date.now());
      if (this.live.get(session.id) !== session) return;
      this.emit('sessions.changed', {
        session: session.id,
        state: session.state,
        ...(session.tool ? { tool: session.tool } : {}),
        live: true,
      });
    };
    const wait = CHANGED_EVERY - (Date.now() - (this.changedAt.get(session.id) ?? 0));
    if (now || wait <= 0) {
      clearTimeout(this.pending.get(session.id));
      return fire();
    }
    if (!this.pending.has(session.id)) this.pending.set(session.id, setTimeout(fire, wait));
  }
  /**
   * On stop: close every channel, so each session reconnects at once, to the successor when there
   * is one (it already holds the socket). Then forget everything.
   */
  stop() {
    for (const timer of [...this.ending.values(), ...this.pending.values()]) clearTimeout(timer);
    this.ending.clear();
    this.pending.clear();
    for (const session of this.live.values())
      for (const channel of [session.channel, ...session.others]) channel.close();
    this.live.clear();
  }
  static kind = LIVE_CHANNEL;
  /** For the log, when a frame could not be read. */
  warn(line: string) {
    this.log(`live: ${line}`);
  }
}
