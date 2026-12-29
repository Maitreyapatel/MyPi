// The sync server that client tests talk to. In this repository that is the stand-in server; a
// real server's own test suite runs the same client tests against itself.
import type { LinkView, RemoteResult, SignedCall, TeamRecord } from '@mypi/protocol';
import type { Feed } from './fake-links.js';
import { FakeTeamServer } from './fake-team-server.js';

/** A person's browser on the dashboard, for remote use (servers that offer it). */
export interface BackendBrowser {
  links(): Promise<LinkView[]>;
  /** Relay a signed call and wait for its answer. */
  call(link: string, signed: SignedCall): Promise<RemoteResult>;
  /** Start a signed feed; events collect as they come. */
  subscribe(link: string, signed: SignedCall): Promise<Feed>;
  /** File a code pairing request (the browser shows the code). */
  request(lookup: string, key: string, label: string, mac: string): Promise<void>;
  /** Whether the code was typed at a computer yet. */
  poll(lookup: string): Promise<{
    paired?: { link: string; computerKey: string; mac: string };
    waiting?: boolean;
  } | null>;
  /** Answer a one-click pairing the computer announced. */
  answer(lookup: string, key: string, label: string, mac: string): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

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
  /** The token of another computer that this person signs in with (servers that count the calls of each). */
  signIn?(person: string): string;
  /** Put a person into a team, as its invite would (servers with teams). */
  joinTeam?(team: string, person: string): Promise<void>;
  /** Mark a project as living in a private workspace (servers that have them). */
  personal?(project: string): void;
  /** The person's browser on the dashboard (servers that offer remote use). */
  browser?(person: string): Promise<BackendBrowser>;
  /** Everything the server stores, for assertions. */
  records(): TeamRecord[];
  /**
   * The topics one signed-in computer (by its token) sent for a project: note uid → name (servers
   * from 0.22). Teammates' and other computers' topics are never in it.
   */
  topics?(token: string, project: string): Record<string, string>;
  close(): Promise<void>;
}
/** Call the sync API as someone (`version`: the sync API the call says it speaks). */
export async function api<T = unknown>(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  version?: number,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(version ? { 'x-mypi-api': String(version) } : {}),
    },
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
    browser: (person) =>
      Promise.resolve({
        links: () => Promise.resolve(fake.links.views(person)),
        call: (link, signed) => fake.links.call(person, link, signed),
        subscribe: (link, signed) => Promise.resolve(fake.links.subscribe(person, link, signed)),
        request: (lookup, key, label, mac) =>
          Promise.resolve(fake.links.request(person, lookup, key, label, mac)),
        poll: (lookup) => Promise.resolve(fake.links.poll(person, lookup)),
        answer: (lookup, key, label, mac) => fake.links.answer(person, lookup, key, label, mac),
        close: () => Promise.resolve(),
      }),
    records: () => [...fake.records.values()],
    topics: (token, project) => fake.topicsOf(token, project),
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
