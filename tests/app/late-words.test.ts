import { createServer, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Events, writeOpen } from '../../apps/mypi/src/daemon/server.js';

// A tab the browser put to sleep takes nothing. A stream to it that MyPi has ended is still open then, and nobody
// catches the error of a late write to it: the background service would stop for everything else.
let server: Server;
let reader: Socket;
const errors = vi.fn();
/** An answer with more in it than the system takes, and nobody who reads. */
async function stalled(begin: (res: ServerResponse) => void): Promise<ServerResponse> {
  const answer = new Promise<ServerResponse>((resolve) => {
    server = createServer((_req, res) => (begin(res), resolve(res)));
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  reader = connect((server.address() as AddressInfo).port, '127.0.0.1');
  reader.on('error', () => {});
  reader.pause();
  reader.write('GET / HTTP/1.1\r\nhost: x\r\n\r\n');
  const res = await answer;
  res.on('error', errors);
  for (let i = 0; i < 400 && !res.writableLength; i++) {
    res.write('x'.repeat(60_000));
    await new Promise((next) => setImmediate(next));
  }
  expect(res.writableLength).toBeGreaterThan(0);
  return res;
}
const settled = () => new Promise((next) => setTimeout(next, 30));
afterEach(async () => {
  vi.useRealTimers();
  reader?.destroy();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  errors.mockClear();
});

describe('a stream that MyPi has ended while nobody reads it', () => {
  it('gets nothing more, and no error comes of it', async () => {
    const res = await stalled((open) => open.writeHead(200));
    writeOpen(res, 'before\n');
    res.end();
    expect(res.writableFinished).toBe(false);
    writeOpen(res, 'after\n');
    await settled();
    expect(errors).not.toHaveBeenCalled();
    // What it is spared from: this is what a plain write does.
    res.write('after\n');
    await vi.waitFor(() => expect(errors).toHaveBeenCalledOnce());
  });

  it('is not kept alive either', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const events = new Events();
    await stalled((res) => events.attach(res));
    events.close();
    vi.advanceTimersByTime(60_000);
    events.emit('nudge');
    await settled();
    expect(errors).not.toHaveBeenCalled();
  });
});
