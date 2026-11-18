import { host } from './host.js';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
  ) {
    super(message);
  }
}
/** Call a daemon route, e.g. api('memory/list', { all: true }), through the page's host. */
export async function api<T = unknown>(route: string, body: unknown = {}): Promise<T> {
  return (await host().call(route, body)) as T;
}
