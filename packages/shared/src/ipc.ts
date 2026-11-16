import { request } from 'node:http';
import { UserError } from './errors.js';

export interface IpcOptions {
  timeout?: number;
  signal?: AbortSignal;
  maxBytes?: number;
}
/** POST (or GET without a body) JSON to the daemon over its unix socket. */
export function ipc<T = unknown>(
  socket: string,
  path: string,
  body?: unknown,
  options: IpcOptions = {},
): Promise<T> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        path,
        method: payload ? 'POST' : 'GET',
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': payload.length }
          : {},
        timeout: options.timeout ?? 10000,
        signal: options.signal,
      },
      (res) => {
        const parts: Buffer[] = [];
        let size = 0;
        res.on('data', (part: Buffer) => {
          size += part.length;
          if (size > maxBytes) req.destroy(new Error('Daemon response too large.'));
          else parts.push(part);
        });
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8');
          let value: unknown;
          try {
            value = text ? JSON.parse(text) : null;
          } catch {
            reject(new Error(`Daemon sent invalid JSON for ${path}.`));
            return;
          }
          if ((res.statusCode ?? 500) >= 400) {
            const error = (value as { error?: { message?: string; fix?: string; code?: string } })
              ?.error;
            reject(
              new UserError(error?.message ?? `Daemon error on ${path}.`, error?.fix, error?.code),
            );
          } else resolve(value as T);
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Daemon did not answer ${path} in time.`)));
    req.on('error', reject);
    req.end(payload);
  });
}
/** Follow an NDJSON stream (GET). Resolves when the stream ends or the signal aborts. */
export function ipcStream(
  socket: string,
  path: string,
  onEvent: (event: unknown) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, method: 'GET', signal }, (res) => {
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) continue;
          try {
            onEvent(JSON.parse(line));
          } catch {
            /* ignore malformed event */
          }
        }
      });
      res.on('end', () => resolve());
      res.on('error', reject);
    });
    req.on('error', (error) => (signal?.aborted ? resolve() : reject(error)));
    req.end();
  });
}
