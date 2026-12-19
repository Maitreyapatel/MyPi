// The page on this computer (`mypi ui`): the background service on 127.0.0.1, a session from the
// one-time link, a CSRF header on every call, and one EventSource for events.
import type { DaemonEvent } from '@mypi/shared';
import { ApiError } from './api.js';
import type { WebHost } from './host.js';

let csrf = '';
/**
 * The one-time ticket in a URL fragment, and the fragment without it: `#ticket=T` opens Today,
 * `#/research/ID?ticket=T` that page (0.32, the link `mypi try` prints).
 */
export function splitTicket(hash: string): { ticket: string | null; hash: string } {
  const text = hash.replace(/^#/, '');
  const at = text.indexOf('?');
  const page = at >= 0 ? text.slice(0, at) : '';
  const query = new URLSearchParams(at >= 0 ? text.slice(at + 1) : text);
  const ticket = query.get('ticket');
  if (!ticket) return { ticket: null, hash };
  query.delete('ticket');
  const rest = query.toString();
  return { ticket, hash: page ? `#${page}${rest ? `?${rest}` : ''}` : '' };
}
export const localHost: WebHost = {
  kind: 'local',
  /** Exchange the one-time ticket from the URL fragment for a session cookie. */
  async start() {
    const { ticket, hash } = splitTicket(location.hash);
    if (ticket) history.replaceState(null, '', `${location.pathname}${hash}`);
    const response = await fetch('/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ticket ? { ticket } : {}),
    });
    if (!response.ok) return false;
    csrf = ((await response.json()) as { csrf: string }).csrf;
    return true;
  },
  async call(route, body, signal) {
    const response = await fetch(`/api/${route}`, {
      method: 'POST',
      ...(signal && { signal }),
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-mypi-csrf': csrf },
      body: JSON.stringify(body),
    });
    const value = (await response.json().catch(() => null)) as {
      error?: { message: string; fix?: string };
    } | null;
    if (!response.ok)
      throw new ApiError(
        value?.error?.message ?? `Request failed (${response.status}).`,
        value?.error?.fix,
      );
    return value;
  },
  events(since, onEvent, onState) {
    const source = new EventSource(since ? `/api/events?since=${since}` : '/api/events', {
      withCredentials: true,
    });
    source.onopen = () => onState(true);
    source.onerror = () => onState(false);
    source.onmessage = (message) => {
      try {
        onEvent(JSON.parse(message.data as string) as DaemonEvent);
      } catch {
        /* ignore malformed */
      }
    };
    return () => source.close();
  },
  feed(topic, args, onEvent, onState) {
    let source: EventSource | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      const query = new URLSearchParams({ topic });
      for (const [key, value] of Object.entries(args()))
        if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
      source = new EventSource(`/api/feed?${query}`, { withCredentials: true });
      source.onopen = () => onState(true);
      // Closed or failed: subscribe again with what the page has now (a new `since`).
      source.onerror = () => {
        onState(false);
        source?.close();
        if (!stopped) retry = setTimeout(open, 1000);
      };
      source.onmessage = (message) => {
        try {
          onEvent(JSON.parse(message.data as string) as Record<string, unknown>);
        } catch {
          /* ignore malformed */
        }
      };
    };
    open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source?.close();
    };
  },
  can: () => true,
  canSet: () => true,
  storageKey: (name) => `mypi.${name}`,
};
