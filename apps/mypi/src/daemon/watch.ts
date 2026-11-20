// Watching a session (0.18): the `session` feed topic, for the local page and paired browsers.
// A watcher first gets the entries after the last one it has, from the session file; then what
// the live session sends while watched (its reply as it is written, the tools running, its state).
// Each saved message comes from the file again, replacing what was live. Text is held back until a
// line is whole (or long), so a secret split across two pieces is masked whole downstream.
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import {
  SESSION_LIMITS,
  type FeedEmit,
  type FeedProvider,
  type Frame,
  type SessionItem,
} from '@mypi/shared';
import type { LiveRegistry, LiveSession } from './live.js';
import type { SessionFiles } from './session-files.js';

interface Watcher {
  emit: FeedEmit;
  /** The last entry this watcher has. */
  leaf: string | null;
}
/** Text held per session: what came after the last whole line. */
interface Held {
  text: string;
  thinking: string;
}
/** Watching starts and stops on the session at most this often (a page reconnects quickly). */
const QUIET = 5_000;
const WATCHED_SESSIONS = 8;
/** Release held text without a line end once it is this long (keeping the last word whole). */
const HOLD = 512;
const KEEP = 256;
function release(held: string): { out: string; rest: string } {
  let cut = held.lastIndexOf('\n') + 1;
  if (!cut && held.length > HOLD) cut = held.lastIndexOf(' ', held.length - KEEP) + 1;
  return cut > 0 ? { out: held.slice(0, cut), rest: held.slice(cut) } : { out: '', rest: held };
}
export class SessionWatch {
  private watchers = new Map<string, Set<Watcher>>();
  private held = new Map<string, Held>();
  private offAt = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    private registry: LiveRegistry,
    private files: SessionFiles,
    /** The session file of a session that is not live, from the memory's index (null: none). */
    private fileOf: (id: string) => string | null,
    /**
     * The only folder a session's file is read from: the memory's for Pi's sessions, the
     * agent's own for Claude Code's and Codex's (0.23).
     */
    private folderOf: (id: string) => string,
    /** Labels items before they go out (who typed a message from a browser). */
    private label: (id: string, items: SessionItem[]) => SessionItem[] = (_id, items) => items,
    /** A session started from a browser whose Pi has not said hello yet. */
    private starting: (id: string) => boolean = () => false,
  ) {
    registry.onFrame((session, frame) => this.frame(session, frame));
    // A session that starts or connects again begins unwatched: watch it again if anyone does
    // (it sends a snapshot), and give them what its file has that they do not.
    registry.onHello((session) => {
      const set = this.watchers.get(session.id);
      if (!set?.size) return;
      const file = this.file(session.id);
      if (file) for (const w of set) this.catchUp(file, w, session.id);
      this.registry.send(session.id, { type: 'watch', on: true, again: true });
    });
    registry.onChange((session, ended) => {
      const set = this.watchers.get(session.id);
      if (!set) return;
      for (const w of set)
        w.emit(
          ended
            ? { type: 's.ended', reason: 'The session ended.' }
            : {
                type: 's.state',
                state: session.state,
                ...(session.tool ? { tool: session.tool } : {}),
                ...(session.waiting ? { waiting: session.waiting } : {}),
                queued: session.queued,
              },
        );
      if (ended) this.held.delete(session.id);
    });
  }
  /** Hand watchers of a session an event from elsewhere (a host's dialog). */
  forward(id: string, event: Record<string, unknown>) {
    for (const w of this.watchers.get(id) ?? []) w.emit(event);
  }
  /** Browsers (and local pages) watching a session now. */
  watching(id: string) {
    return this.watchers.get(id)?.size ?? 0;
  }
  /** A session's file, if it is one of this memory's (after following links). */
  file(id: string): string | null {
    const file = this.registry.get(id)?.file ?? this.fileOf(id);
    if (!file) return null;
    try {
      const real = realpathSync(file);
      const folder = realpathSync(this.folderOf(id));
      return real.startsWith(folder + sep) ? real : null;
    } catch {
      return null;
    }
  }
  provider(): FeedProvider {
    return {
      start: (args, emit, end) => {
        const id = String(args.session ?? '');
        const live = this.registry.get(id);
        const file = this.file(id);
        // Started from a browser a moment ago: watched once its Pi says hello.
        const early = !live && this.starting(id);
        if (!live && !file && !early) {
          end('No such session on this computer.');
          return () => {};
        }
        const set = this.watchers.get(id) ?? new Set<Watcher>();
        if (set.size >= SESSION_LIMITS.watchers) {
          end('Too many pages watch this session. Close one and try again.');
          return () => {};
        }
        if (!set.size && this.watchers.size >= WATCHED_SESSIONS) {
          end('Too many sessions are watched on this computer. Close one and try again.');
          return () => {};
        }
        const since = typeof args.since === 'string' && args.since ? args.since : null;
        const watcher: Watcher = { emit, leaf: since };
        // What it missed, from the file.
        if (file) this.catchUp(file, watcher, id);
        if (!live && !early) {
          emit({ type: 's.ended', reason: 'This session is not running.' });
          return () => {};
        }
        set.add(watcher);
        this.watchers.set(id, set);
        // The session sends a snapshot of what is in progress, then live detail.
        clearTimeout(this.offAt.get(id));
        this.offAt.delete(id);
        if (early) emit({ type: 's.state', state: 'starting', queued: 0 });
        else if (set.size === 1) this.registry.send(id, { type: 'watch', on: true });
        else this.registry.send(id, { type: 'watch', on: true, again: true });
        return () => {
          set.delete(watcher);
          if (set.size) return;
          this.watchers.delete(id);
          // Off after a quiet moment: a page that reconnects keeps the session watched.
          clearTimeout(this.offAt.get(id));
          this.offAt.set(
            id,
            setTimeout(() => {
              this.offAt.delete(id);
              if (!this.watchers.has(id)) this.registry.send(id, { type: 'watch', on: false });
            }, QUIET),
          );
        };
      },
    };
  }
  /** Send a watcher the entries after its last one (or say its branch is gone). */
  private catchUp(file: string, w: Watcher, id: string) {
    const found = this.files.after(file, w.leaf);
    const next = { ...found, items: this.label(id, found.items) };
    if (next.reset) {
      w.emit({ type: 's.reset', reason: 'The session moved to another branch.' });
      w.leaf = next.leaf;
      return;
    }
    if (next.items.length || next.leaf !== w.leaf) {
      // Large catch-ups go in parts, so no event is too big to send.
      for (let i = 0; i < next.items.length || i === 0; i += 40)
        w.emit({ type: 's.items', items: next.items.slice(i, i + 40), leaf: next.leaf });
      w.leaf = next.leaf;
    }
  }
  private frame(session: LiveSession, frame: Frame) {
    const set = this.watchers.get(session.id);
    if (!set?.size) return;
    if (frame.type === 'snapshot') {
      this.held.set(session.id, { text: '', thinking: '' });
      for (const w of set) w.emit({ ...frame, type: 's.snapshot' });
      return;
    }
    if (frame.type === 'live') {
      const held = this.held.get(session.id) ?? { text: '', thinking: '' };
      const event: Record<string, unknown> = { type: 's.live' };
      for (const key of ['text', 'thinking'] as const) {
        if (typeof frame[key] !== 'string') continue;
        const { out, rest } = release(held[key] + String(frame[key]));
        held[key] = rest;
        if (out) event[key] = out;
      }
      this.held.set(session.id, held);
      if (Array.isArray(frame.tools)) event.tools = frame.tools;
      if (Object.keys(event).length > 1) for (const w of set) w.emit(event);
      return;
    }
    // An approval asked for (or settled), and notices: straight to the page.
    if (frame.type === 'approval' || frame.type === 'approval-done' || frame.type === 'notice') {
      const event = { ...frame, type: `s.${frame.type}` };
      for (const w of set) w.emit(event);
      return;
    }
    if (frame.type === 'commit') {
      // Saved: the page swaps what was live for the message from the file.
      this.held.set(session.id, { text: '', thinking: '' });
      const file = this.file(session.id);
      for (const w of set) {
        if (file) this.catchUp(file, w, session.id);
        w.emit({ type: 's.live', clear: true });
      }
    }
  }
  stop() {
    for (const timer of this.offAt.values()) clearTimeout(timer);
    this.offAt.clear();
  }
}
