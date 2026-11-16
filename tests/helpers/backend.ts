// The sync server that client tests talk to. In this repository that is the stand-in server; a
// real server's own test suite runs the same client tests against itself.
import type { TeamRecord } from '@mypi/protocol';
import { FakeTeamServer } from './fake-team-server.js';

export interface Backend {
  base: string;
  /** A new account. With `join`, the person comes in through that project (as `by` invited them). */
  person(
    name: string,
    email: string,
    join?: { project: string; by: string },
  ): Promise<{ token: string; id: string }>;
  /** Mark a project as living in a private workspace (servers that have them). */
  personal?(project: string): void;
  /** Everything the server stores, for assertions. */
  records(): TeamRecord[];
  close(): Promise<void>;
}
/** Call the sync API as someone. */
export async function api<T = unknown>(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T };
}
export async function standInBackend(name = 'Acme'): Promise<Backend & { fake: FakeTeamServer }> {
  const fake = await new FakeTeamServer(name).start();
  return {
    fake,
    base: fake.base,
    person: (personName, email, join) => {
      const person = fake.addPerson(personName, email);
      if (join) fake.addMember(join.project, person.id);
      return Promise.resolve({ token: person.token, id: person.id });
    },
    personal: (project) => void Object.assign(fake.projects.get(project) ?? {}, { personal: true }),
    records: () => [...fake.records.values()],
    close: () => fake.close(),
  };
}
/**
 * The backend for this run: the stand-in, unless MYPI_TEST_BACKEND names a module that exports
 * `startBackend(dir, name)` (a real server's test suite sets it to run these tests against itself).
 */
export async function startBackend(dir: string, name = 'Acme'): Promise<Backend> {
  const custom = process.env.MYPI_TEST_BACKEND;
  if (!custom) return standInBackend(name);
  const module = (await import(custom)) as {
    startBackend(dir: string, name: string): Promise<Backend>;
  };
  return module.startBackend(dir, name);
}
