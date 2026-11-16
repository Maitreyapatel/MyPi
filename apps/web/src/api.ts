let csrf = '';
/** Exchange the one-time ticket from the URL fragment for a session cookie. */
export async function startSession(): Promise<boolean> {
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
}
export class ApiError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
  ) {
    super(message);
  }
}
/** Call a daemon route, e.g. api('memory/list', { all: true }). */
export async function api<T = unknown>(route: string, body: unknown = {}): Promise<T> {
  const response = await fetch(`/api/${route}`, {
    method: 'POST',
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
  return value as T;
}
