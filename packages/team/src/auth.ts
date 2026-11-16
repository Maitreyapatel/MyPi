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
/** Join with an invite in the browser (create an account or sign in there). */
export const joinWithBrowser = (link: string, open: (url: string) => void, timeout?: number) =>
  browserHandoff(parseInvite(link).server, link, open, timeout);
/** Sign in to a server in the browser, at its "sign in this computer?" page. */
export const loginWithBrowser = (server: string, open: (url: string) => void, timeout?: number) =>
  browserHandoff(server, `${server}/cli`, open, timeout);
/**
 * The browser hand-off: the page at `start` sends a one-minute code back to this computer, which
 * swaps it (with a PKCE verifier) for a token.
 */
async function browserHandoff(
  server: string,
  start: string,
  open: (url: string) => void,
  timeout = 600_000,
): Promise<SignedIn> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = pkceChallenge(verifier);
  const state = randomBytes(16).toString('base64url');
  const code = await new Promise<string>((resolve, reject) => {
    const callback = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE('Signed in. You can close this tab and go back to the terminal.'));
      finish(null, url.searchParams.get('code') ?? '');
    });
    const timer = setTimeout(
      () => finish(new UserError('Nobody finished the sign-in in the browser in time.')),
      timeout,
    );
    const finish = (error: Error | null, value = '') => {
      clearTimeout(timer);
      callback.close();
      callback.closeAllConnections();
      if (error) reject(error);
      else resolve(value);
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
  const result = await new TeamApi(server, null).post<SignedIn & { error?: string }>('auth/token', {
    grant: 'code',
    code,
    verifier,
  });
  if (!result.token) throw new UserError('The sign-in code was refused. Run the command again.');
  return result;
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
