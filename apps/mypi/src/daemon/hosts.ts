// Session hosts (0.18): the processes that run Pi sessions started from a browser. Each one opens
// a channel here (`Upgrade: mypi-host`) and takes Stop, End and dialog answers; it passes on the
// dialogs Pi asks. Started detached, so it outlives a hand-over to a new background service.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOST_CHANNEL,
  plainText,
  SESSION_ID,
  UserError,
  type Channel,
  type Frame,
} from '@mypi/shared';
import type { ResolvedContext } from '../context.js';

interface Host {
  channel: Channel;
  pid: number;
  piPid: number;
}
export interface HostStart {
  id: string;
  cwd: string;
  file?: string | undefined;
  model?: string | undefined;
  approvals?: boolean;
  /** Claude Code or Codex (0.23): the host runs that program instead of Pi. */
  agent?: 'claude-code' | 'codex' | undefined;
  /** The agent's own id of a session to continue, and whether as a copy. */
  resume?: string | undefined;
  fork?: boolean;
}
export class SessionHosts {
  static kind = HOST_CHANNEL;
  private hosts = new Map<string, Host>();
  private waiting = new Map<
    string,
    { channel: Channel; resolve: (frame: Frame) => void; reject: (error: Error) => void }
  >();
  private listeners = new Set<(session: string, frame: Frame) => void>();
  constructor(
    private context: ResolvedContext,
    private log: (line: string) => void,
  ) {}
  has(id: string) {
    return this.hosts.has(id);
  }
  pid(id: string) {
    return this.hosts.get(id)?.pid ?? 0;
  }
  get size() {
    return this.hosts.size;
  }
  /** Dialogs, their answers, notices and exits, from every host. */
  onFrame(listener: (session: string, frame: Frame) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  attach(channel: Channel) {
    let id: string | null = null;
    channel.onFrame((frame) => {
      if (frame.type === 'host-hello') {
        const session = plainText(String(frame.session ?? ''));
        if (!SESSION_ID.test(session)) return channel.close();
        id = session;
        this.hosts.set(session, {
          channel,
          pid: Number(frame.pid) || 0,
          piPid: Number(frame.piPid) || 0,
        });
        return;
      }
      if (!id) return;
      if (frame.type === 'reply') {
        const ask = this.waiting.get(String(frame.id ?? ''));
        if (ask?.channel === channel) {
          this.waiting.delete(String(frame.id));
          ask.resolve(frame);
        }
        return;
      }
      for (const listener of this.listeners) listener(id, frame);
    });
    channel.onClose(() => {
      for (const [ask, w] of this.waiting)
        if (w.channel === channel) {
          this.waiting.delete(ask);
          w.reject(new UserError('That session is restarting. Trying again.', undefined, 'RETRY'));
        }
      if (id && this.hosts.get(id)?.channel === channel) this.hosts.delete(id);
    });
  }
  /** Ask a session's host something (Stop, End, a dialog's answer) and wait for its reply. */
  request(id: string, frame: Frame, timeout = 10_000): Promise<Frame> {
    const host = this.hosts.get(id);
    if (!host)
      return Promise.reject(
        new UserError('That session is not reachable right now. Trying again.', undefined, 'RETRY'),
      );
    const ask = randomUUID();
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(ask);
        reject(new UserError('The session did not answer in time.', undefined, 'TIMEOUT'));
      }, timeout);
      this.waiting.set(ask, {
        channel: host.channel,
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      host.channel.send({ ...frame, id: ask });
    });
  }
  /** Start a host for a session, detached, in its project folder. */
  start(options: HostStart): number {
    const dir = join(this.context.dirs.state, 'session-hosts');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // What the host prints before its own log is open (a crash at start) goes there too.
    const out = openSync(join(dir, `${options.id.replace(':', '-')}.log`), 'a', 0o600);
    const child = spawn(
      process.execPath,
      [
        ...process.execArgv,
        process.argv[1]!,
        'session',
        'host',
        '--id',
        options.id,
        '--context',
        this.context.id,
        ...(options.file ? ['--file', options.file] : []),
        ...(options.model ? ['--model', options.model] : []),
        ...(options.approvals ? ['--approvals'] : []),
        ...(options.agent ? ['--agent', options.agent] : []),
        ...(options.resume ? ['--resume', options.resume] : []),
        ...(options.fork ? ['--fork'] : []),
      ],
      {
        cwd: options.cwd,
        detached: true,
        stdio: ['ignore', out, out],
        env: { ...process.env, MYPI_SOCKET: this.context.dirs.socket },
      },
    );
    child.unref();
    closeSync(out);
    this.log(`session host ${options.id} started (pid ${child.pid ?? '?'})`);
    return child.pid ?? 0;
  }
  stop() {
    for (const host of this.hosts.values()) host.channel.close();
    this.hosts.clear();
  }
}
