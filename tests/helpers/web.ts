// The page `mypi ui` serves, as a test reaches it: its one-time link, and a signed-in session.
import { request } from 'node:http';
import { mypi, type Env } from './cli.js';

/** Raw HTTP so we can set Host/Origin headers that fetch() would not allow. */
export function http(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }>((resolve, reject) => {
    const req = request(
      url,
      {
        method: options.method ?? 'GET',
        headers: { 'content-type': 'application/json', ...options.headers },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }),
        );
      },
    );
    req.on('error', reject);
    req.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}
/** A fresh one-time link from `mypi ui --print`: the link, the page's address, and the ticket. */
export async function uiLink(env: Env, cwd: string) {
  const output = await mypi(env, cwd, 'ui', '--print');
  const url = /http:\/\/127\.0\.0\.1:\d+\/#ticket=[\w-]+/.exec(output)![0];
  return { url, base: url.split('/#')[0]!, ticket: url.split('ticket=')[1]! };
}
/** Open a session and return a POST helper bound to it. */
export async function login(env: Env, cwd: string) {
  const { base, ticket } = await uiLink(env, cwd);
  const session = await http(`${base}/session`, { method: 'POST', body: { ticket } });
  const cookie = String(session.headers['set-cookie']).split(';')[0]!;
  const { csrf } = JSON.parse(session.body) as { csrf: string };
  const post = async (route: string, body: unknown = {}) => {
    const res = await http(`${base}/api/${route}`, {
      method: 'POST',
      headers: { cookie, 'x-mypi-csrf': csrf },
      body,
    });
    return { status: res.status, body: JSON.parse(res.body || 'null') as Record<string, unknown> };
  };
  return { base, cookie, post };
}
