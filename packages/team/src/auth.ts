import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { pkceChallenge, UserError, type TeamUser } from '@mypi/shared';
import { serverUrl, TeamApi } from './api.js';

export interface SignedIn {
  token: string;
  user: TeamUser;
  team: string;
}
export const deviceLabel = () => `${hostname()} (mypi)`;
/** `https://host/i/mpi_…` → the server and the invite. */
export function parseInvite(link: string) {
  const match = /^(.+?)\/i\/(mpi_[\w-]+)\/?$/.exec(link.trim());
  if (!match)
    throw new UserError(
      'That is not an invite link.',
      'An invite link looks like https://mypi.example.com/i/mpi_… — ask for a new one.',
    );
  return { server: serverUrl(match[1]!), invite: match[2]! };
}
const PAGE = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>MyPi</title><body style="font:16px system-ui;margin:3rem">${text}</body>`;
/**
 * What to do once the token exists, while the browser waits: save it, start syncing. It may return
 * an address for the browser to go to next (pairing it, for example); null shows "Signed in".
 */
export type AfterSignIn = (result: SignedIn) => Promise<string | null>;
/** Join with an invite in the browser (create an account or sign in there). */
export const joinWithBrowser = (
  link: string,
  open: (url: string) => void,
  timeout?: number,
  after?: AfterSignIn,
) => browserHandoff(parseInvite(link).server, link, open, timeout, after);
/** Sign in to a server in the browser, at its "sign in this computer?" page. */
export const loginWithBrowser = (
  server: string,
  open: (url: string) => void,
  timeout?: number,
  after?: AfterSignIn,
) => browserHandoff(server, `${server}/cli`, open, timeout, after);
/**
 * The browser hand-off: the page at `start` sends a one-minute code back to this computer, which
 * swaps it (with a PKCE verifier) for a token. The browser is answered only after that worked,
 * so it never says "Signed in" for a sign-in that failed.
 */
async function browserHandoff(
  server: string,
  start: string,
  open: (url: string) => void,
  timeout = 600_000,
  after?: AfterSignIn,
): Promise<SignedIn> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = pkceChallenge(verifier);
  const state = randomBytes(16).toString('base64url');
  return new Promise<SignedIn>((resolve, reject) => {
    let answered = false;
    const callback = createServer((req, res) => {
      // What no browser sends as an address (`//`) is not one: nothing here may throw (0.35.5).
      const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
      if (
        !url ||
        answered ||
        url.pathname !== '/callback' ||
        url.searchParams.get('state') !== state
      ) {
        res.writeHead(404).end();
        return;
      }
      answered = true;
      clearTimeout(timer);
      void exchange(url.searchParams.get('code') ?? '').then(
        async (result) => {
          const next = after ? await after(result).catch(() => null) : null;
          if (next) res.writeHead(303, { location: next }).end();
          else {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(PAGE('Signed in. You can close this tab and go back to the terminal.'));
          }
          finish(null, result);
        },
        (error: Error) => {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(PAGE('The sign-in did not finish. Go back to the terminal to see why.'));
          finish(error);
        },
      );
    });
    const timer = setTimeout(
      () => finish(new UserError('Nobody finished the sign-in in the browser in time.')),
      timeout,
    );
    const finish = (error: Error | null, value?: SignedIn) => {
      clearTimeout(timer);
      // Let the answer reach the browser before closing.
      callback.close();
      setTimeout(() => callback.closeAllConnections(), 1000).unref();
      if (error) reject(error);
      else resolve(value!);
    };
    callback.listen(0, '127.0.0.1', () => {
      const port = (callback.address() as { port: number }).port;
      const url = new URL(start);
      url.searchParams.set('cb', `http://127.0.0.1:${port}/callback`);
      url.searchParams.set('state', state);
      url.searchParams.set('challenge', challenge);
      url.searchParams.set('label', deviceLabel());
      open(url.toString());
    });
  });
  async function exchange(code: string): Promise<SignedIn> {
    const result = await new TeamApi(server, null).post<SignedIn & { error?: string }>(
      'auth/token',
      { grant: 'code', code, verifier },
    );
    if (!result.token) throw new UserError('The sign-in code was refused. Run the command again.');
    return result;
  }
}
/** Sign in with a short code approved in any browser (RFC 8628). */
export async function loginWithCode(
  server: string,
  say: (text: string) => void,
): Promise<SignedIn> {
  const api = new TeamApi(server, null);
  const start = await api.post<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete: string;
    interval: number;
    expiresIn: number;
  }>('auth/device', { label: deviceLabel() });
  say(
    `Open ${start.verificationUriComplete}\n(or ${start.verificationUri} and type ${start.userCode}), sign in and approve this computer.`,
  );
  let wait = start.interval * 1000;
  const until = Date.now() + start.expiresIn * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, wait));
    const result = await api.post<SignedIn & { error?: string }>('auth/token', {
      grant: 'device',
      deviceCode: start.deviceCode,
    });
    if (result.token) return result;
    if (result.error === 'slow_down') wait += 1000;
    else if (result.error === 'access_denied') throw new UserError('The sign-in was turned down.');
    else if (result.error !== 'authorization_pending')
      throw new UserError('The code expired. Run the command again.');
  }
  throw new UserError('The code expired. Run the command again.');
}
