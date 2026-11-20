// Claude Code and Codex sessions in a terminal, live on the Sessions page (0.23). Their hooks tell
// the background service when a session starts, gets a prompt, finishes a turn and ends; nothing
// runs inside them that could speak for them. So the service registers each one on the live
// registry itself, through an in-process channel: its state comes from the hooks, and while
// someone watches, a follower notices the transcript growing and says so (commit), so the page
// shows each step as the agent saves it. They can be watched, never typed into: that happens in
// their terminal, or in a copy continued from a browser.
import { statSync } from 'node:fs';
import {
  agentSessionId,
  LIVE_CHANNEL_VERSION,
  type Channel,
  type Frame,
  type OtherAgent,
  type SessionState,
} from '@mypi/shared';
import type { LiveRegistry } from './live.js';

/** Two ends of a channel inside this process. */
function channelPair(): [Channel, Channel] {
  const make = () => {
    const listeners: ((f: Frame) => void)[] = [];
    const early: Frame[] = [];
    const closers: (() => void)[] = [];
    return { listeners, early, closers, closed: false };
  };
  const a = make();
  const b = make();
  const side = (me: ReturnType<typeof make>, other: ReturnType<typeof make>): Channel => ({
    send(frame) {
      if (me.closed) return false;
      if (other.listeners.length) for (const l of other.listeners) l(frame);
      else other.early.push(frame);
      return true;
    },
    close() {
      if (me.closed) return;
      me.closed = other.closed = true;
      for (const c of [...me.closers, ...other.closers]) c();
    },
    get closed() {
      return me.closed;
    },
    onFrame(listener) {
      me.listeners.push(listener);
      for (const f of me.early.splice(0)) listener(f);
    },
    onClose(listener) {
      if (me.closed) listener();
      else me.closers.push(listener);
    },
  });
  return [side(a, b), side(b, a)];
}
interface Tracked {
  agent: OtherAgent;
  channel: Channel;
  file: string | null;
  cwd: string;
  state: SessionState;
  size: number;
  changed: number;
  watching: boolean;
}
/** A turn that sent no Stop (an older hook setup): idle once its transcript is quiet this long. */
const QUIET = 90_000;
/** Ends a session whose end was never heard of (a terminal closed hard). */
const FORGOTTEN = 6 * 3_600_000;

export class TerminalAgents {
  private sessions = new Map<string, Tracked>();
  private timer: ReturnType<typeof setInterval>;
  constructor(private registry: LiveRegistry) {
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
  }
  /** A hook said something about a session: `start`, `prompt`, `stop` or `end`. */
  event(input: {
    event: string;
    agent: OtherAgent;
    session: string;
    cwd: string;
    transcript?: string | null;
  }) {
    const id = agentSessionId(input.agent, input.session);
    if (input.event === 'end') return this.end(id);
    const s = this.sessions.get(id) ?? this.open(id, input);
    if (input.transcript && !s.file) s.file = input.transcript;
    if (input.event === 'prompt') this.set(s, 'thinking');
    if (input.event === 'stop') this.set(s, 'idle');
    return { id };
  }
  private open(id: string, input: { agent: OtherAgent; cwd: string; transcript?: string | null }) {
    const [ours, theirs] = channelPair();
    const s: Tracked = {
      agent: input.agent,
      channel: ours,
      file: input.transcript ?? null,
      cwd: input.cwd,
      state: 'idle',
      size: this.sizeOf(input.transcript ?? null),
      changed: Date.now(),
      watching: false,
    };
    this.sessions.set(id, s);
    this.registry.attach(theirs);
    ours.onFrame((frame) => this.frame(id, s, frame));
    ours.send({
      type: 'hello',
      v: LIVE_CHANNEL_VERSION,
      session: id,
      file: s.file,
      cwd: s.cwd,
      mode: 'terminal',
      pid: 0,
      model: null,
      reason: 'startup',
      via: 'terminal',
      host: null,
      trusted: true,
      version: '',
      agent: input.agent,
    });
    ours.send({ type: 'state', state: 'idle', queued: 0 });
    return s;
  }
  private frame(id: string, s: Tracked, frame: Frame) {
    const reply = (fields: Record<string, unknown>) =>
      s.channel.send({ type: 'reply', id: frame.id, ...fields });
    if (frame.type === 'watch') {
      s.watching = frame.on === true;
      if (s.watching)
        s.channel.send({
          type: 'snapshot',
          state: s.state,
          queued: 0,
          text: '',
          thinking: '',
          tools: [],
        });
      return;
    }
    if (['input', 'abort', 'approvals', 'approve'].includes(frame.type))
      reply({
        ok: false,
        error: 'This session runs in a terminal. Type there, or continue it here as a copy.',
      });
    void id;
  }
  private set(s: Tracked, state: SessionState) {
    if (s.state === state) return;
    s.state = state;
    s.changed = Date.now();
    s.channel.send({ type: 'state', state, queued: 0 });
  }
  private sizeOf(file: string | null) {
    try {
      return file ? statSync(file).size : 0;
    } catch {
      return 0;
    }
  }
  private tick() {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      const size = this.sizeOf(s.file);
      if (size !== s.size) {
        s.size = size;
        s.changed = now;
        // Saved: the page reads the new entries from the file.
        if (s.watching && s.file) s.channel.send({ type: 'commit', file: s.file });
      } else if (s.state === 'thinking' && now - s.changed > QUIET) this.set(s, 'idle');
      if (now - s.changed > FORGOTTEN) this.end(id);
    }
  }
  end(id: string) {
    const s = this.sessions.get(id);
    if (!s) return { id };
    this.sessions.delete(id);
    s.channel.close();
    return { id };
  }
  stop() {
    clearInterval(this.timer);
    for (const id of [...this.sessions.keys()]) this.end(id);
  }
}
