import { request } from 'node:https';
import { lookup } from 'node:dns/promises';
import { UserError } from '@mypi/shared';

/** Only public IPv4 addresses (no loopback, private, link-local, CGNAT, multicast, test nets). */
export function publicAddress(address: string): boolean {
  if (!/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(address)) return false;
  const parts = address.split('.').map(Number);
  if (parts.some((value) => value > 255)) return false;
  const [a = 0, b = 0, c = 0] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|pre|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
export interface FetchResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
}
export interface WebFetchOptions {
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  /** For tests: resolve hostnames and allow non-public addresses. */
  resolve?: (host: string) => Promise<string>;
  allowPrivate?: boolean;
  rejectUnauthorized?: boolean;
}
/**
 * Fetch a public https page as text. Every hop's address is resolved, checked to be public and
 * pinned for the connection, so redirects can't reach local or private services.
 */
export async function webFetch(url: string, options: WebFetchOptions = {}): Promise<FetchResult> {
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  let current = new URL(url);
  for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop++) {
    if (current.protocol !== 'https:')
      throw new UserError(`Only https URLs can be fetched (${current.protocol}).`);
    if (current.username || current.password)
      throw new UserError('URLs with credentials are not allowed.');
    const address = options.resolve
      ? await options.resolve(current.hostname)
      : (await lookup(current.hostname, { family: 4 })).address;
    if (!options.allowPrivate && !publicAddress(address))
      throw new UserError(`${current.hostname} does not resolve to a public address.`);
    const response = await new Promise<{
      status: number;
      headers: Record<string, string | string[] | undefined>;
      body: Buffer;
      truncated: boolean;
    }>((resolve, reject) => {
      const req = request(
        current,
        {
          method: 'GET',
          agent: false,
          lookup: (_host, _opts, cb) => cb(null, address, 4),
          headers: {
            'user-agent': 'MyPi-research',
            accept: 'text/html,text/plain,application/json,*/*;q=0.5',
            'accept-encoding': 'identity',
          },
          timeout: options.timeoutMs ?? 20_000,
          rejectUnauthorized: options.rejectUnauthorized ?? true,
        },
        (res) => {
          const parts: Buffer[] = [];
          let size = 0;
          let truncated = false;
          res.on('data', (chunk: Buffer) => {
            if (size >= maxBytes) {
              truncated = true;
              res.destroy();
              return;
            }
            parts.push(chunk);
            size += chunk.length;
          });
          const done = () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(parts),
              truncated,
            });
          res.on('end', done);
          res.on('close', done);
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('The page took too long to respond.')));
      req.on('error', reject);
      req.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
      current = new URL(String(response.headers.location), current);
      continue;
    }
    const contentType = String(response.headers['content-type'] ?? '');
    if (!/text|json|xml|javascript/.test(contentType) && contentType)
      throw new UserError(`Unsupported content type ${contentType}.`);
    const raw = response.body.toString('utf8');
    const text = /html/.test(contentType) ? htmlToText(raw) : raw;
    return {
      url: current.toString(),
      status: response.status,
      contentType,
      text,
      truncated: response.truncated,
    };
  }
  throw new UserError('Too many redirects.');
}
