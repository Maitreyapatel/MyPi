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
  /** True when every account has a private workspace (cloud-style servers). */
  privateWorkspaces?: boolean;
  /** Approve the next sign-in from a computer as this person (they are "at the browser"). */
  approveSignIn?(person: string): void;
  /** Put a person into a team, as its invite would (servers with teams). */
  joinTeam?(team: string, person: string): Promise<void>;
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
export interface BackendOptions {
  /** A server that gives every account a private workspace, where a new project lands. */
  privateWorkspaces?: boolean | undefined;
}
export async function standInBackend(
  name = 'Acme',
  options: BackendOptions = {},
): Promise<Backend & { fake: FakeTeamServer }> {
  const fake = await new FakeTeamServer(name, options).start();
  return {
    fake,
    privateWorkspaces: !!options.privateWorkspaces,
    base: fake.base,
    person: (personName, email, join) => {
      const person = fake.addPerson(personName, email);
      if (join) fake.addMember(join.project, person.id);
      return Promise.resolve({ token: person.token, id: person.id });
    },
    approveSignIn: (person) => void (fake.nextSignIn = person),
    joinTeam: (team, person) => Promise.resolve(fake.joinTeam(team, person)),
    personal: (project) => void Object.assign(fake.projects.get(project) ?? {}, { personal: true }),
    records: () => [...fake.records.values()],
    close: () => fake.close(),
  };
}
/**
 * The backend for this run: the stand-in, unless MYPI_TEST_BACKEND names a module that exports
 * `startBackend(dir, name, options)` (a real server's test suite sets it to run these tests
 * against itself).
 */
export async function startBackend(
  dir: string,
  name = 'Acme',
  options: BackendOptions = {},
): Promise<Backend> {
  const custom = process.env.MYPI_TEST_BACKEND;
  if (!custom) return standInBackend(name, options);
  const module = (await import(custom)) as {
    startBackend(dir: string, name: string, options: BackendOptions): Promise<Backend>;
  };
  return module.startBackend(dir, name, options);
}
