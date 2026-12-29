import { join } from 'node:path';
import type { Memory } from '@mypi/memory';
import type { EvidenceOptions, TeamHost } from '@mypi/team';
import { api } from './backend.js';

type Route = (b: Record<string, unknown>) => unknown;
export interface TeamPersonOptions {
  /** Routes the background service has before the team plugin wraps them (`/evidence/get`). */
  setup?: (routes: Map<string, Route>, memory: Memory) => void;
  /** How the evidence refresh waits (0.33). */
  evidence?: EvidenceOptions;
  /** Hear of the checks the snapshot step records, as the background service tells them. */
  onChecks?: TeamHost['onChecks'];
  /** Told what to start once this service leads the memory. Without it, it leads from the beginning. */
  lead?: TeamHost['lead'];
}

/** A person's memory with the team plugin running against a fake background service. */
export async function teamPerson(
  dir: string,
  base: string,
  name: string,
  token: string,
  repo: string,
  options: TeamPersonOptions = {},
) {
  const { mkdirSync } = await import('node:fs');
  const { Memory } = await import('@mypi/memory');
  const { saveToken, teamPlugin, writeLink } = await import('@mypi/team');
  const root = join(dir, name);
  mkdirSync(join(root, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(root, 'vault'), sessions: join(root, 'sessions') });
  memory.updateSettings({ teamPublishDelay: 0 } as never);
  const me = await api<{ user: { id: string; name: string; email: string } }>(
    base,
    token,
    'GET',
    'me',
  );
  await writeLink(join(root, 'state'), {
    server: base,
    team: 'Acme',
    user: me.body.user,
    joined: 0,
  });
  process.env.MYPI_TEAM_KEYRING = 'off';
  await saveToken(join(root, 'config'), base, token);
  const routes = new Map<string, (b: Record<string, unknown>) => unknown>();
  const listeners: ((event: never) => void)[] = [];
  const emitted: { type: string; [key: string]: unknown }[] = [];
  /** What the background service would write in its log. */
  const logged: string[] = [];
  routes.set('/memory/feedback', (b) => memory.items.feedback(Number(b.id), b.helpful === true));
  // What the background service has before the team plugin wraps it: a session in a folder is
  // work there, which makes its project join your private workspace (0.20).
  routes.set('/session/start', (b) => {
    memory.workIn(b.cwd);
    return {};
  });
  options.setup?.(routes, memory);
  const sync = await teamPlugin({
    memory,
    routes,
    state: join(root, 'state'),
    config: join(root, 'config'),
    log: (line) => void logged.push(line),
    emit: (type, data) => void emitted.push({ type, ...data }),
    addAlive: () => {},
    copies: join(root, 'copies'),
    on: (listener) => void listeners.push(listener as never),
    ...(options.evidence ? { evidence: options.evidence } : {}),
    ...(options.onChecks ? { onChecks: options.onChecks } : {}),
    ...(options.lead ? { lead: options.lead } : {}),
  });
  await sync.ready;
  const fire = (event: Record<string, unknown>) => {
    for (const l of listeners) (l as (e: unknown) => void)({ at: Date.now(), ...event });
  };
  const route = <T = unknown>(path: string, body: Record<string, unknown> = {}) =>
    Promise.resolve(routes.get(path)!(body) as T);
  void repo;
  return { memory, sync, routes, route, fire, emitted, logged, root, id: me.body.user.id };
}
/** Merge two projects that sync as the page does: into one of a team with the list of what that gives away. */
export async function mergeAsShown(
  who: Pick<Awaited<ReturnType<typeof teamPerson>>, 'route'>,
  from: string | undefined,
  into: string | undefined,
) {
  const { print } = await who.route<{ print?: string }>('/team/merge/preview', { from, into });
  return who.route('/team/merge', { from, into, ...(print ? { print } : {}) });
}
