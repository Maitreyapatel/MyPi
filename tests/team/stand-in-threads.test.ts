// What the stand-in server keeps to about threads because a real one does (0.35), and no client test
// would notice: an id that was taken back, how many threads one may start, and a copy put back.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { THREAD_LIMITS, type ThreadDetail } from '@mypi/protocol';
import { api, standInBackend } from '../helpers/backend.js';

let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: { token: string; id: string };
let ben: { token: string; id: string };
let team: string;
const thread = (n: number) => `th_${String(n).padStart(16, '0')}`;
const message = (n: number) => `tm_${String(n).padStart(16, '9')}`;
const call = <T = ThreadDetail>(who: typeof ann, method: string, path: string, body?: unknown) =>
  api<T>(server.base, who.token, method, path, body, 3);
const start = (n: number, text = 'Which port?') =>
  call(ann, 'POST', `teams/${team}/threads`, { id: thread(n), to: ben.id, kind: 'ask', text });
const say = (who: typeof ann, n: number, m: number, text: string) =>
  call(who, 'POST', `threads/${thread(n)}/messages`, { id: message(m), via: 'person', text });
const texts = async (n: number) =>
  (await call(ben, 'GET', `threads/${thread(n)}`)).body.messages.map((m) => m.text);

beforeEach(async () => {
  server = await standInBackend();
  ann = await server.person('Ann', 'ann@example.com');
  ben = await server.person('Ben', 'ben@example.com');
  team = (await call<{ id: string }>(ann, 'POST', 'teams', { name: 'Acme' })).body.id;
  await server.joinTeam!(team, ben.id);
  const agent = {
    on: true,
    answers: true,
    code: false,
    work: true,
    stamp: 1,
    rules: 'a'.repeat(64),
  };
  expect((await call(ben, 'PUT', `teams/${team}/agent`, agent)).status).toBe(200);
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
});

it('a message that was taken back does not come back when it is sent again', async () => {
  await start(1);
  await say(ann, 1, 1, 'In production.');
  await call(ann, 'DELETE', `threads/${thread(1)}/messages/${message(1)}`);
  const again = await say(ann, 1, 1, 'In production.');
  expect([again.status, await texts(1)]).toEqual([200, ['Which port?']]);
  // For anyone else the id is taken.
  expect((await say(ben, 1, 1, 'Mine')).status).toBe(409);
});

it('the threads one starts are counted by the hour and by the day, the deleted ones too', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  let n = 0;
  for (let hour = 0; hour < THREAD_LIMITS.perDay / THREAD_LIMITS.perHour; hour++) {
    for (let i = 0; i < THREAD_LIMITS.perHour; i++) {
      expect((await start(++n)).status).toBe(200);
      if (i % 2) await call(ann, 'DELETE', `threads/${thread(n)}`);
    }
    expect((await start(9999)).status, `hour ${hour}`).toBe(429);
    vi.setSystemTime(Date.now() + 3_600_001);
  }
  expect((await start(9999)).status, 'the day').toBe(429);
  vi.setSystemTime(Date.now() + 86_400_000);
  expect((await start(9999)).status).toBe(200);
});

it('a copy that is put back leaves out what was taken back or deleted since', async () => {
  await start(1);
  await start(2);
  await say(ben, 1, 1, 'It is 80.');
  const copy = server.fake.copy();
  await call(ben, 'DELETE', `threads/${thread(1)}/messages/${message(1)}`);
  await call(ann, 'DELETE', `threads/${thread(2)}`);
  server.fake.restore(copy);
  const back = (await call(ann, 'GET', `threads/${thread(1)}`)).body;
  expect([back.state, back.messages.map((m) => m.text)]).toEqual(['passed', ['Which port?']]);
  expect((await call(ann, 'GET', `threads/${thread(2)}`)).status).toBe(404);
});

it('a copy that is put back raises everybody’s numbers', async () => {
  const before = (await start(1)).body.seq;
  server.fake.restore(server.fake.copy());
  expect((await say(ann, 1, 1, 'Still there?')).body.seq).toBeGreaterThan(before + 1_000_000);
});

it('nobody is called as a MyPi is, or by a name with something hidden in it', () => {
  for (const name of ['Your MyPi', 'ben’s  mypi', "Ben's MyPi", 'Be\u200bn', 'B\u202een', ' '])
    expect(() => server.fake.addPerson(name, 'x@example.com'), name).toThrow();
});
