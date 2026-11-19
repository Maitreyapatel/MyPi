import { join } from 'node:path';
import { api } from './backend.js';

/** A person's memory with the team plugin running against a fake background service. */
export async function teamPerson(
  dir: string,
  base: string,
  name: string,
  token: string,
  repo: string,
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
  routes.set('/memory/feedback', (b) => memory.items.feedback(Number(b.id), b.helpful === true));
  // What the background service has before the team plugin wraps it: a session in a folder is
  // work there, which makes its project join your private workspace (0.20).
  routes.set('/session/start', (b) => {
    memory.workIn(b.cwd);
    return {};
  });
  const sync = await teamPlugin({
    memory,
    routes,
    state: join(root, 'state'),
    config: join(root, 'config'),
    log: () => {},
    emit: (type, data) => void emitted.push({ type, ...data }),
    addAlive: () => {},
    on: (listener) => void listeners.push(listener as never),
  });
  await sync.ready;
  const fire = (event: Record<string, unknown>) => {
    for (const l of listeners) (l as (e: unknown) => void)({ at: Date.now(), ...event });
  };
  const route = <T = unknown>(path: string, body: Record<string, unknown> = {}) =>
    Promise.resolve(routes.get(path)!(body) as T);
  void repo;
  return { memory, sync, routes, route, fire, emitted, id: me.body.user.id };
}
