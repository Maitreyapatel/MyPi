// A two-way channel to the daemon over its unix socket: one HTTP Upgrade, then one JSON object per
// line in both directions (0.18: each Pi session's live channel, and each session host's). The
// connection itself is the answer to "is it still there": it closes when either side goes away.
import { request } from 'node:http';
import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/** The longest line either side reads; a longer one is dropped (and logged by the reader). */
export const CHANNEL_LINE_MAX = 1024 * 1024;
export type Frame = Record<string, unknown> & { type: string };
export interface Channel {
  /** Send one frame; false when the channel is closed. */
  send(frame: Frame): boolean;
  close(): void;
  readonly closed: boolean;
  /** Frames that arrive before a listener is set are kept and handed to it. */
  onFrame(listener: (frame: Frame) => void): void;
  onClose(listener: () => void): void;
}
/** Put one event in a feed (the remote link masks and numbers it). */
export type FeedEmit = (event: Record<string, unknown>) => void;
/** A feed topic the daemon offers (0.18: `session`): start it for one subscriber; the function it
 *  returns stops it. Used by the local page's feed stream and by paired browsers alike. */
export interface FeedProvider {
  start(
    args: Record<string, unknown>,
    emit: FeedEmit,
    end: (message: string) => void,
  ): (() => void) | Promise<() => void>;
}
/** Wrap an upgraded socket. `head` is what arrived with the upgrade, after its headers. */
export function lineChannel(
  socket: Duplex,
  head?: Buffer,
  onDropped: (bytes: number) => void = () => {},
): Channel {
  let buffer = '';
  let dropping = false;
  let closed = false;
  let frameListener: ((frame: Frame) => void) | null = null;
  const early: Frame[] = [];
  const closeListeners: (() => void)[] = [];
  const deliver = (frame: Frame) => (frameListener ? frameListener(frame) : early.push(frame));
  const read = (chunk: string) => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf('\n')) >= 0; ) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (dropping) {
        dropping = false;
        continue;
      }
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line) as unknown;
        if (value && typeof value === 'object' && typeof (value as Frame).type === 'string')
          deliver(value as Frame);
      } catch {
        /* not a frame: ignored */
      }
    }
    // A line longer than the limit is dropped up to its end, never kept in memory.
    if (Buffer.byteLength(buffer) > CHANNEL_LINE_MAX) {
      onDropped(Buffer.byteLength(buffer));
      buffer = '';
      dropping = true;
    }
  };
  const finish = () => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners.splice(0)) listener();
  };
  // Bytes are decoded here (a server's upgraded socket may not change its encoding); the decoder
  // keeps a letter split across two chunks whole.
  const decoder = new StringDecoder('utf8');
  socket.on('data', (chunk: string | Buffer) =>
    read(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
  );
  socket.on('close', finish);
  socket.on('end', () => socket.end());
  socket.on('error', () => socket.destroy());
  if (head?.length) read(decoder.write(head));
  return {
    send(frame) {
      if (closed || socket.destroyed) return false;
      return socket.write(`${JSON.stringify(frame)}\n`);
    },
    close() {
      socket.end();
      setTimeout(() => socket.destroy(), 1000).unref?.();
    },
    get closed() {
      return closed;
    },
    onFrame(listener) {
      frameListener = listener;
      for (const frame of early.splice(0)) listener(frame);
    },
    onClose(listener) {
      if (closed) listener();
      else closeListeners.push(listener);
    },
  };
}
/**
 * Open a channel of this kind to the daemon. Null when the daemon has none (it answered the
 * upgrade as a plain request: a MyPi from before 0.18). Fails while it is stopping (try again:
 * the successor answers).
 */
export function ipcChannel(
  socketPath: string,
  kind: string,
  timeout = 5000,
): Promise<Channel | null> {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath,
      path: `/${kind}`,
      headers: { connection: 'Upgrade', upgrade: kind },
      timeout,
    });
    req.on('upgrade', (_res, socket, head) => {
      socket.setTimeout(0);
      resolve(lineChannel(socket, head));
    });
    req.on('response', (res) => {
      res.resume();
      if (res.statusCode === 404) resolve(null);
      else reject(new Error(`The background service answered ${res.statusCode}.`));
    });
    req.on('timeout', () => req.destroy(new Error('The background service did not answer.')));
    req.on('error', reject);
    req.end();
  });
}
