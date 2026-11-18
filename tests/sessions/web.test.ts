import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { mypi, piDir, PiRpc, testEnv, type Env } from '../helpers/cli.js';
import { configureAgent, fakeOpenAI, type FakeOpenAI } from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.18 on the page at the computer (`mypi ui`): the sessions routes and a session's feed, behind
// the page's own sign-in and CSRF header like everything else there.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let fake: FakeOpenAI;
let pi: PiRpc | undefined;
let base = '';
let cookie = '';
let csrf = '';
function http(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
      const req = request(
        url,
        {
          method: options.method ?? 'GET',
          headers: {
            ...(payload ? { 'content-type': 'application/json' } : {}),
            host: new URL(url).host,
            origin: new URL(url).origin,
            ...options.headers,
          },
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
        },
      );
      req.on('error', reject);
      req.end(payload);
    },
  );
}
const post = async <T = Record<string, unknown>>(route: string, body: unknown = {}) => {
  const res = await http(`${base}/api/${route}`, {
    method: 'POST',
    headers: { cookie, 'x-mypi-csrf': csrf },
    body,
  });
  return { status: res.status, body: JSON.parse(res.body || 'null') as T };
};
/** Read a feed's server-sent events for a moment. */
function feed(query: string, headers: Record<string, string>, ms = 1500) {
  return new Promise<{ status: number; events: Record<string, unknown>[] }>((resolve, reject) => {
    let data = '';
    const req = request(`${base}/api/feed?${query}`, { headers }, (res) => {
      res.on('data', (chunk) => (data += chunk));
      setTimeout(() => {
        req.destroy();
        resolve({
          status: res.statusCode ?? 0,
          events: data
            .split('\n')
            .filter((l) => l.startsWith('data: '))
            .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>),
        });
      }, ms);
    });
    req.on('error', (e) => (data ? undefined : reject(e)));
    req.end();
  });
}
beforeAll(async () => {
  dir = await tempDir('mypi-web-sessions-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  fake = await fakeOpenAI(() => ({ text: 'Hello there.' }));
  await mypi(env, repo, 'setup', '--local');
  await configureAgent(piDir(env), fake.url);
  pi = new PiRpc(env, repo);
  await pi.prompt('Say hello');
  const output = await mypi(env, repo, 'ui', '--print');
  const url = /http:\/\/127\.0\.0\.1:\d+\/#ticket=[\w-]+/.exec(output)![0];
  base = url.split('/#')[0]!;
  const session = await http(`${base}/session`, {
    method: 'POST',
    body: { ticket: url.split('ticket=')[1]! },
  });
  cookie = String(session.headers['set-cookie']).split(';')[0]!;
  csrf = (JSON.parse(session.body) as { csrf: string }).csrf;
}, 120_000);
afterAll(async () => {
  await pi?.close();
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await fake?.close();
  await dir?.cleanup();
});

describe('sessions on the local page', () => {
  it('lists the session and gives its history', async () => {
    let id = '';
    for (let i = 0; i < 50 && !id; i++) {
      const list = await post<{ live: { id: string }[] }>('sessions/list');
      id = list.body.live[0]?.id ?? '';
      if (!id) await sleep(100);
    }
    expect(id).not.toBe('');
    // Remote use is off on this computer: the list says so (read only, from its own settings).
    expect((await post<{ remote: unknown }>('sessions/list')).body.remote).toEqual({
      mode: 'off',
      typing: false,
    });
    const page = await post<{ items: { kind: string; text?: string }[] }>('sessions/get', {
      session: id,
    });
    expect(page.status).toBe(200);
    expect(page.body.items.map((i) => i.kind)).toEqual(['user', 'assistant']);
    // The feed: what it missed, then a snapshot of what is in progress.
    const watched = await feed(`topic=session&session=${id}`, { cookie });
    expect(watched.status).toBe(200);
    expect(watched.events.map((e) => e.type)).toEqual(['s.items', 's.snapshot']);
    // Without the page's sign-in, no feed.
    expect((await feed(`topic=session&session=${id}`, {}, 300)).status).toBe(401);
  }, 60_000);
});
