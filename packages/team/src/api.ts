import { API_HEADER, CLIENT_HEADER, serverText, TEAM_API, UserError } from '@mypi/shared';

export class TeamError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** What the server says a client may do about it (0.33: `not-pushed`). */
    readonly code?: string,
  ) {
    super(message);
  }
}
/** Refusals that pass by themselves: no answer, signed out, too old, too many calls, a failure there. */
export const passesByItself = (status: number) =>
  status === 0 || [401, 408, 425, 426, 429].includes(status) || status >= 500;
/** Private addresses where plain http is acceptable: this computer and Tailscale. */
function privateHost(host: string) {
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) || host.endsWith('.ts.net'))
    return true;
  const m = /^100\.(\d+)\./.exec(host);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}
/** A server address as `https://host[:port]`; plain http only on private addresses. */
export function serverUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new UserError(`"${input}" is not a server address.`, 'Use the link you were sent.');
  }
  if (
    url.protocol === 'http:' &&
    !privateHost(url.hostname) &&
    process.env.MYPI_TEAM_ALLOW_HTTP !== '1'
  )
    throw new UserError(
      `${url.origin} uses plain http, so your sign-in and notes could be read on the way.`,
      'Ask for an https address (or a Tailscale one). To try it anyway: MYPI_TEAM_ALLOW_HTTP=1.',
    );
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new UserError(`"${input}" is not a server address.`);
  return url.origin;
}
/** The team server's /v1 API with a bearer token. */
export class TeamApi {
  /** What this client calls itself to servers (set once by the app: `mypi/0.15.2`). */
  static client = 'mypi';
  constructor(
    readonly server: string,
    private token: string | null,
  ) {}
  async request<T>(method: string, path: string, body?: unknown, timeout = 20_000): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.server}/v1/${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          [API_HEADER]: String(TEAM_API),
          [CLIENT_HEADER]: TeamApi.client,
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      throw new TeamError(
        0,
        `Can't reach the team server ${this.server} (${(error as Error).message}).`,
      );
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok || (res.status === 400 && path === 'auth/token')) return data as T;
    const error = data.error as { message?: string; code?: unknown } | undefined;
    const code = typeof error?.code === 'string' ? error.code : undefined;
    // The server's own words, never a control character that steers the terminal (0.33).
    throw new TeamError(res.status, serverText(error?.message) || res.statusText, code);
  }
  get = <T>(path: string) => this.request<T>('GET', path);
  post = <T>(path: string, body: unknown = {}) => this.request<T>('POST', path, body);
  /** Read the team's server-sent events until the signal aborts or the stream ends. */
  events(
    onEvent: (event: string, data: Record<string, unknown>) => void,
    signal: AbortSignal,
    /** Called whenever anything arrives, also the server's pings. */
    onData: () => void = () => {},
  ) {
    return this.stream('events', onEvent, signal, onData);
  }
  /** Read server-sent events from `path` (under /v1) until the signal aborts or the stream ends. */
  async stream(
    path: string,
    onEvent: (event: string, data: Record<string, unknown>) => void,
    signal: AbortSignal,
    onData: () => void = () => {},
    headers: Record<string, string> = {},
  ) {
    const res = await fetch(`${this.server}/v1/${path}`, {
      headers: {
        authorization: `Bearer ${this.token}`,
        [API_HEADER]: String(TEAM_API),
        [CLIENT_HEADER]: TeamApi.client,
        ...headers,
      },
      signal,
    });
    if (!res.ok || !res.body) {
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new TeamError(
        res.status,
        serverText(data.error?.message) || 'The live channel was refused.',
      );
    }
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      onData();
      buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (event && data) onEvent(event, JSON.parse(data) as Record<string, unknown>);
      }
    }
  }
}
