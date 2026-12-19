// The page on this computer (`mypi ui`): the background service on 127.0.0.1, a session from the
// one-time link, a CSRF header on every call, and one EventSource for events.
import type { DaemonEvent } from '@mypi/shared';
import { ApiError } from './api.js';
import type { WebHost } from './host.js';

let csrf = '';
export const localHost: WebHost = {
  kind: 'local',
  /** Exchange the one-time ticket from the URL fragment for a session cookie. */
  async start() {
    const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket');
    if (ticket) history.replaceState(null, '', location.pathname);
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
