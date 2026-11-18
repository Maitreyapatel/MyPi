// Signing in to a server (MyPi Cloud, or one your organisation runs) and choosing which
// repositories sync to your private workspace there.
import type { Memory } from '@mypi/memory';
import {
  cloudUrl,
  UserError,
  versionProblem,
  type InfoResponse,
  type TeamProjectInfo,
  type TeamWorkspace,
} from '@mypi/shared';
import { serverUrl, TeamApi } from './api.js';
import { loginWithBrowser, loginWithCode, type AfterSignIn, type SignedIn } from './auth.js';
import type { Cli } from './cli.js';
import { readLink } from './credentials.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';
import { adopt, forget, hasPrivate, setOff, switchedOff } from './workspaces.js';

type Body = Record<string, unknown>;
/** One line saying a newer MyPi is out, and how to get it. */
export function upgradeNotice(
  newer: { latest: string; minimum: string; behind: boolean },
  command = 'mypi',
): string {
  return newer.behind
    ? `MyPi ${newer.latest} is out, and this MyPi is older than ${newer.minimum}, the oldest the server keeps supporting. Run \`${command} upgrade\`.`
    : `MyPi ${newer.latest} is available: \`${command} upgrade\`.`;
}
export interface CloudStatus {
  server: string | null;
  name: string | null;
  user: { name: string; email: string } | null;
  state: string;
  error: string | null;
  /** A newer MyPi than this one, by the server's release list (null: none, or not known). */
  newer: { latest: string; minimum: string; behind: boolean; download: string } | null;
  /** The server gives you a private workspace. */
  private: boolean;
  /** Every repository you work in syncs on its own (the `cloud-sync` setting). */
  all: boolean;
  workspaces: TeamWorkspace[];
  projects: {
    id: string;
    name: string;
    remote: string;
    personal: boolean;
    workspace: string | null;
  }[];
  /** The repository you are in, when the call names a folder. */
  here?: {
    name: string;
    remote: string | null;
    synced: string | null;
    personal: boolean;
    off: boolean;
  };
}
/** What goes to a server, and what never does. One wording, used wherever a person is asked. */
export const WHAT_SYNCS = [
  'What is sent: repository names and addresses, project notes, research results, and the progress of running research.',
  'A research report can quote small pieces of code.',
  'Never stored on the server: notes about you, your conversations and your source files.',
  'Remote use (`mypi remote on`, off until you turn it on) shows them to browsers you pair, passing through.',
];
const workspaceName = (sync: TeamSync, id: string | null) =>
  sync.workspaces.find((w) => w.id === id)?.name ?? 'a team';

/** Routes on the background service for `mypi cloud`, and adding repositories as you use them. */
export function cloudRoutes(host: TeamHost, sync: TeamSync) {
  const { memory, routes } = host;
  const syncAll = () => (memory.settings() as { cloudSyncAll?: boolean }).cloudSyncAll !== false;
  const folder = (b: Body) => {
    if (typeof b.cwd !== 'string' || !b.cwd) throw new UserError('Missing "cwd".');
    return memory.project(b.cwd);
  };
  const signedIn = () => {
    if (!sync.api || sync.state === 'signed-out')
      throw new UserError('You are not signed in.', 'Run `mypi login` first.');
    if (!hasPrivate(sync))
      throw new UserError(
        'This server has no private workspaces.',
        'Share a repository with your team: `mypi team share`.',
      );
  };
  const here = (b: Body) => {
    const identity = folder(b);
    const row = sync.teamOf(identity.id);
    return {
      name: identity.name,
      remote: identity.remote,
      synced: row ? String(row.id) : null,
      personal: !!row?.personal,
      off: switchedOff(sync).includes(identity.id),
    };
  };
  routes.set(
    '/cloud/status',
    (b): CloudStatus => ({
      server: sync.link?.server ?? null,
      name: sync.link?.team ?? null,
      user: sync.link ? { name: sync.link.user.name, email: sync.link.user.email } : null,
      state: sync.state,
      error: sync.error,
      newer: sync.newerRelease(),
      private: hasPrivate(sync),
      all: syncAll(),
      workspaces: sync.workspaces,
      projects: sync.projects().map(({ id, name, remote, personal, workspace }) => ({
        id,
        name,
        remote,
        personal,
        workspace,
      })),
      ...(typeof b.cwd === 'string' && b.cwd ? { here: here(b) } : {}),
    }),
  );
  /** Sync this repository (or every repository MyPi knows) to your private workspace. */
  routes.set('/cloud/on', async (b) => {
    signedIn();
    const wanted = b.all
      ? knownRepositories(memory).filter((p) => !sync.teamOf(p.id))
      : [folder(b)].filter((p) => !sync.teamOf(p.id));
    if (!b.all && !folder(b).remote)
      throw new UserError(
        'Repositories are matched by their git remote, and this folder has none.',
        'Add one with `git remote add origin URL` first.',
      );
    const added: string[] = [];
    for (const identity of wanted) {
      if (!identity.remote) continue;
      const info = await adopt(sync, { ...identity, remote: identity.remote });
      added.push(info.name);
    }
    host.emit('team.changed', {});
    return { added, here: b.all ? undefined : here(b) };
  });
  /** Stop syncing this repository: its copy on the server is deleted, your notes stay here. */
  routes.set('/cloud/off', async (b) => {
    const identity = folder(b);
    const row = sync.teamOf(identity.id);
    if (row && !row.personal)
      throw new UserError(
        `${identity.name} is shared with ${workspaceName(sync, row.workspace == null ? null : String(row.workspace))}.`,
        'To stop syncing it on this computer, leave the project: `mypi team leave`.',
      );
    setOff(sync, identity.id, true);
    if (row) await forget(sync, String(row.id));
    host.emit('team.changed', {});
    return { name: identity.name, deleted: !!row };
  });
  routes.set('/team/create', async (b) => {
    signedIn();
    const team = await sync.api!.post<TeamWorkspace>('teams', { name: String(b.name ?? '') });
    await sync.sync().catch(() => {});
    return team;
  });
  // A repository you work in joins your private workspace the first time you use it there.
  const adopting = new Set<string>();
  const seen = (cwd: unknown) => {
    if (typeof cwd !== 'string' || sync.state !== 'ok' || !hasPrivate(sync) || !syncAll()) return;
    const identity = memory.project(cwd);
    if (!identity.remote || sync.teamOf(identity.id) || switchedOff(sync).includes(identity.id))
      return;
    if (adopting.has(identity.id)) return;
    adopting.add(identity.id);
    void adopt(sync, { ...identity, remote: identity.remote })
      .then((info) => {
        host.emit('notify', {
          message: `${info.name} now syncs to your private workspace on ${sync.link?.team ?? 'the server'}. To stop: mypi cloud off`,
        });
        host.emit('team.changed', {});
      })
      .catch((error: unknown) =>
        host.log(`cloud: could not add ${identity.name}: ${String(error)}`),
      )
      .finally(() => adopting.delete(identity.id));
  };
  const start = routes.get('/session/start');
  if (start)
    routes.set('/session/start', async (b) => {
      const reply = await start(b);
      seen(b.cwd);
      return reply;
    });
}
/** Every project MyPi has notes for that lives in a repository with a remote. */
function knownRepositories(memory: Memory) {
  return (
    memory.db
      .prepare(
        `SELECT id, name, remote FROM projects WHERE remote IS NOT NULL AND merged_into IS NULL
         AND EXISTS (SELECT 1 FROM items i WHERE i.project = projects.id AND i.kind = 'project')`,
      )
      .all() as { id: string; name: string; remote: string }[]
  ).map((p) => ({ id: String(p.id), name: String(p.name), remote: String(p.remote) }));
}

/** The server to sign in to: the one named, else the one already linked, else MyPi Cloud. */
export async function loginTarget(cli: Cli, named?: string) {
  const link = await readLink(cli.state);
  const raw = named ?? link?.server ?? cloudUrl();
  if (!raw)
    throw new UserError(
      `Which server? Usage: ${cli.command} login URL`,
      "Use the address of MyPi Cloud or of your organisation's server.",
    );
  return serverUrl(raw);
}
/** Sign in on this computer: the browser confirms who you are, or a code on another device. */
export async function signInTo(
  cli: Cli,
  server: string,
  after?: AfterSignIn,
): Promise<SignedIn & { info: InfoResponse | null }> {
  const info = await new TeamApi(server, null).get<InfoResponse>('info').catch(() => null);
  const problem = info && versionProblem(info);
  if (problem) throw new UserError(problem);
  // Servers before API 2 have no page for the browser hand-off; they sign in with a code.
  const browser = !cli.flags.values.has('no-browser') && Number(info?.api ?? 1) >= 2;
  if (!browser) return { ...(await loginWithCode(server, cli.out)), info };
  cli.out(`Opening ${info?.name ?? server} in your browser to sign in…`);
  const result = await loginWithBrowser(
    server,
    (url) => {
      cli.open(url);
      cli.out(`If no browser opened, open this on this computer:\n  ${url}`);
    },
    undefined,
    after,
  );
  return { ...result, info };
}
/** `mypi cloud`, `mypi cloud on [--all]`, `mypi cloud off`. */
export async function cloudCli(sub: string, cli: Cli) {
  const cwd = process.cwd();
  if (sub === 'on') {
    const all = cli.flags.values.has('all');
    const result = await cli.call<{ added: string[] }>('/cloud/on', { cwd, all }, 120_000);
    return cli.out(
      result.added.length
        ? `Now syncing to your private workspace: ${result.added.join(', ')}.`
        : all
          ? 'Every repository MyPi knows already syncs.'
          : 'This repository already syncs.',
    );
  }
  if (sub === 'off') {
    const result = await cli.call<{ name: string; deleted: boolean }>('/cloud/off', { cwd });
    return cli.out(
      `${result.name} no longer syncs${result.deleted ? '; its copy on the server is deleted' : ''}. Your notes stay on this computer.`,
    );
  }
  if (sub !== 'status') throw new UserError(`Usage: ${cli.command} cloud [on|off] [--all]`);
  const status = await cli.call<CloudStatus>('/cloud/status', { cwd });
  return cli.emit(cli.flags, status, () => {
    if (!status.server)
      return [
        'Not signed in. Everything stays on this computer.',
        `Sign in with \`${cli.command} login\` to keep project notes on all your computers and work with a team.`,
      ];
    if (status.state === 'update-required')
      return [
        `${status.name} (${status.server}) needs a newer MyPi.`,
        `Run \`${cli.command} upgrade\`. Your changes wait on this computer and go out after it.`,
      ];
    // Signed out here (a new password, a deleted account, or signed out from the dashboard).
    if (status.state === 'signed-out')
      return [
        `Signed out of ${status.name} (${status.server}).`,
        `Nothing syncs until you sign in again: \`${cli.command} login\`. Your notes stay on this computer.`,
      ];
    const lines = [
      `${status.name} at ${status.server}, signed in as ${status.user?.name} (${status.user?.email}).`,
    ];
    if (status.newer) lines.push(upgradeNotice(status.newer, cli.command));
    if (status.state !== 'ok')
      lines.push(`Sync: ${status.state}${status.error ? ` (${status.error})` : ''}`);
    if (status.private)
      lines.push(
        status.all
          ? 'Every repository you work in syncs to your private workspace.'
          : `Only repositories you turn on sync (\`${cli.command} cloud on\`).`,
      );
    const where = (p: CloudStatus['projects'][number]) =>
      p.personal
        ? 'private'
        : (status.workspaces.find((w) => w.id === p.workspace)?.name ?? 'team');
    for (const p of status.projects)
      lines.push(`  ${p.name.padEnd(24)} ${where(p).padEnd(16)} ${p.remote}`);
    if (!status.projects.length) lines.push('  No repositories sync yet.');
    const here = status.here;
    if (here)
      lines.push(
        here.synced
          ? `Here: ${here.name} syncs (${here.personal ? 'private to you' : 'shared with a team'}).`
          : here.off
            ? `Here: ${here.name} is switched off. Turn it on with \`${cli.command} cloud on\`.`
            : here.remote
              ? `Here: ${here.name} does not sync yet.`
              : `Here: ${here.name} has no git remote, so it stays on this computer.`,
      );
    return lines;
  });
}
/** What `team share --team` does to a repository that is already in your private workspace. */
export async function moveToTeam(sync: TeamSync, project: string, team: string) {
  const info = await sync.api!.post<TeamProjectInfo>(`projects/${project}/move`, { team });
  sync.addProject(info);
  return info;
}
