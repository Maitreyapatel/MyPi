import { host } from './host.js';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
  ) {
    super(message);
  }
}
/**
 * Call a daemon route, e.g. api('memory/list', { all: true }), through the page's host. `signal`
 * stops waiting: the route itself goes on and cleans up after itself.
 */
export async function api<T = unknown>(
  route: string,
  body: unknown = {},
  signal?: AbortSignal,
): Promise<T> {
  return (await host().call(route, body, signal)) as T;
}
