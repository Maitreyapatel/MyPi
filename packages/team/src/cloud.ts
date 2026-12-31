// Signing in to a server (MyPi Cloud, or one your organisation runs) and choosing which
// repositories sync to your private workspace there.
import { getMeta, keptOf, type Memory } from '@mypi/memory';
import {
  cloudUrl,
  errorMessage,
  SWITCHED_OFF,
  UserError,
  versionProblem,
  type InfoResponse,
  type PushOp,
  type TeamProjectInfo,
  type TeamWorkspace,
} from '@mypi/shared';
import { serverUrl, TeamApi, TeamError } from './api.js';
import { loginWithBrowser, loginWithCode, type AfterSignIn, type SignedIn } from './auth.js';
import type { Cli } from './cli.js';
import { readLink } from './credentials.js';
import {
  everywhere,
  pendingLinks,
  type Everywhere,
  type LinkQuestion,
  type SyncScreen,
} from './everywhere.js';
import { meOn, meRow } from './me.js';
import { expertsTravel } from './experts-sync.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';
import {
  alsoHere,
  isOff,
  offSince,
  otherNames,
  staysPartly,
  switchProject,
} from './switched-off.js';
import { adopt, cantJoin, forget, hasPrivate, sweep, type Joinable } from './workspaces.js';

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
    /** The project's id on this computer (0.29; older computers leave it out). */
    scope?: string;
  }[];
  /** The project you are in, when the call names a folder. */
  here?: {
    name: string;
    remote: string | null;
    synced: string | null;
    personal: boolean;
    off: boolean;
    /** Why it does not sync (null: it does, or it will). */
    why?: string | null;
  };
  /** Notes about you and session summaries reach your other computers (0.20). */
  /** `experts` (0.39): your experts go along too, where the server keeps them. */
  me?: { on: boolean; available: boolean; experts?: boolean };
  /** Projects with notes that do not sync, and why. */
  cantSync?: { id: string; name: string; why: string }[];
  /** Folders here that may be projects from your other computer. */
  links?: LinkQuestion[];
  /** The one-time "what now syncs" notice, until it has been shown. */
  notice?: string | null;
  /** When this computer last synced (null: not yet). */
  synced?: number | null;
  screen?: SyncScreen;
  /** The server has a team's board (0.36), as it last said. */
  board?: boolean;
  /** Its dashboard has the page of what a team finished (0.37). */
  results?: boolean;
}
/**
 * What syncs, and what stays: one wording, shown when you sign in and kept in `mypi cloud`.
 * `screen` gives the counts; without it the lines say what in general.
 */
export function syncScreen(screen: SyncScreen | null, command = 'mypi'): string[] {
  const n = (count: number, one: string, many = `${one}s`) =>
    `${count.toLocaleString('en')} ${count === 1 ? one : many}`;
  if (screen && !screen.private)
    return [
      `${screen.name ?? 'This server'} is your organisation's. Projects you share with a team go there.`,
      'Notes about you, session summaries, conversations and code stay on this computer.',
    ];
  const where = screen?.name
    ? `your private workspace on ${screen.name}`
    : 'your private workspace';
  return [
    `Your notes sync to ${where}. No teammate sees it. The people who run the server can read it.`,
    `  ✓ project notes      ${screen ? `${n(screen.projects, 'project')} · ${n(screen.notes, 'note')}` : 'every project you work in'}`,
    ...(screen && !screen.me
      ? []
      : [
          `  ✓ notes about you    ${screen ? n(screen.aboutYou, 'note') : 'your preferences'}`,
          `  ✓ session summaries  ${screen ? n(screen.summaries, 'summary', 'summaries') : 'what each session did'}`,
        ]),
    `  ✓ research results   ${screen ? n(screen.runs, 'run') : 'summaries and reports'}`,
    '  · stays here         conversations, code, notes with a secret',
    `Change any of these: ${command} cloud, or Settings in the dashboard.`,
  ];
}
/** The general wording, for places that show it before anyone signs in. */
export const WHAT_SYNCS = syncScreen(null);
const workspaceName = (sync: TeamSync, id: string | null) =>
  sync.workspaces.find((w) => w.id === id)?.name ?? 'a team';

/** Routes on the background service for `mypi cloud`, and adding projects as you use them. */
export function cloudRoutes(
  host: TeamHost,
  sync: TeamSync,
  backfill: (project?: string) => Promise<number> = async () => 0,
): Everywhere {
  const { memory, routes } = host;
  const every = everywhere(host, sync, backfill);
  const syncAll = () => (memory.settings() as { cloudSyncAll?: boolean }).cloudSyncAll !== false;
  const folder = (b: Body) => {
    if (typeof b.cwd !== 'string' || !b.cwd) throw new UserError('Missing "cwd".');
    return memory.project(b.cwd);
  };
  const signedIn = (answers = true) => {
    if (!sync.api || sync.state === 'signed-out')
      throw new UserError('You are not signed in.', 'Run `mypi login` first.');
    if (answers && !hasPrivate(sync))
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
      off: !row && isOff(sync, identity),
      why: row ? null : cantJoin(sync, identity),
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
      projects: sync.projects().map(({ id, name, remote, personal, workspace, project }) => ({
        id,
        name,
        remote,
        personal,
        workspace,
        scope: project,
      })),
      me: {
        on: meOn(sync),
        available: sync.features.has('me') && hasPrivate(sync),
        experts: expertsTravel(sync),
      },
      cantSync: sync.link ? every.cantSync() : [],
      links: sync.link ? pendingLinksOf(host) : [],
      notice: every.notice(b.mark === true),
      synced: sync.lastSynced || null,
      // `goals.offered` is what goals.ts keeps of it, for when the server cannot be asked.
      board: sync.features.has('goals')
        ? true
        : !!sync.link &&
          sync.state !== 'ok' &&
          getMeta(memory.db, 'goals.offered') === sync.link.server,
      results: sync.features.has('results'),
      ...(b.screen ? { screen: every.screen() } : {}),
      ...(typeof b.cwd === 'string' && b.cwd ? { here: here(b) } : {}),
    }),
  );
  /** Notes about you and summaries to your other computers, or not (this computer only). */
  routes.set('/cloud/me', async (b) => {
    memory.updateSettings({ cloudSyncMe: b.on !== false } as never);
    await sync.sync().catch(() => {});
    // Whether your experts go along too: where the server keeps them (0.39).
    return { on: meOn(sync), experts: expertsTravel(sync) };
  });
  /** Answer a folder's question: it is (or is not) a project from your other computer. */
  routes.set('/cloud/link', (b) => {
    if (typeof b.cwd !== 'string' || !b.cwd) throw new UserError('Missing "cwd".');
    const result = every.link(
      b.cwd,
      b.answer !== 'no',
      typeof b.name === 'string' && b.name ? b.name : undefined,
    );
    if (!result.linked) every.join(memory.project(b.cwd));
    return result;
  });
  routes.set('/cloud/screen', () => every.screen());
  /** The project that is meant: this folder's, or the one of that name or address (0.35.8). */
  const meant = (b: Body): Joinable => {
    const name = typeof b.name === 'string' ? b.name.trim().toLowerCase() : '';
    if (!name) return folder(b);
    const all = allProjects(memory);
    const named = all.filter((p) =>
      [p.id, p.key, p.remote].some((one) => one?.toLowerCase() === name),
    );
    const found = named.length ? named : all.filter((p) => p.name.toLowerCase() === name);
    if (!found.length)
      throw new UserError(
        `No project is called ${String(b.name)}.`,
        'See what syncs: `mypi cloud`.',
      );
    if (found.length > 1)
      throw new UserError(
        `More than one project is called ${String(b.name)}.`,
        `Say which one: ${found.map((p) => p.remote ?? p.key ?? p.root ?? p.id).join(', ')}.`,
      );
    return found[0]!;
  };
  /** Sync this project (or every project MyPi has notes for) to your private workspace. */
  routes.set('/cloud/on', async (b) => {
    const since = Date.now();
    // What the server has now is what this is about, not what it had when the service looked last (0.35.8).
    const answers = await sync.lookNow();
    signedIn(answers);
    if (!answers) {
      if (b.all)
        throw new UserError('The server does not answer now.', 'Say it again when it does.');
      // It counts here at once, and the server hears of it with the next look.
      const one = meant(b);
      const why = hasPrivate(sync) && !isOff(sync, one) ? cantJoin(sync, one) : null;
      if (why && why !== 'no notes yet') throw new UserError(`${one.name} can't sync: ${why}.`);
      await switchProject(sync, one.id, false);
      return { added: [], later: one.name };
    }
    const partly = (p: Joinable) => !!sync.teamOf(p.id) && staysPartly(sync, p.id);
    const wanted = b.all
      ? knownProjects(memory).filter((p) => !sync.teamOf(p.id) || partly(p))
      : [meant(b)];
    const added: string[] = [];
    const teams: string[] = [];
    for (const identity of wanted) {
      // For many this takes a while. What somebody switches off meanwhile stays off.
      if (b.all && offSince(sync, identity.id, since)) continue;
      const row = sync.teamOf(identity.id);
      const stayed = partly(identity);
      // Said here, for all of your computers. Of one project always: another computer may have said "off" before, and could
      // not tell anybody yet.
      if (!b.all || row || isOff(sync, identity) || isOff(sync, identity, true))
        await switchProject(sync, identity.id, false);
      // It syncs already. What stayed here since it was off goes now.
      if (row) {
        if (row.personal) sweep(sync, String(row.id));
        if (stayed) (row.personal ? added : teams).push(String(row.name));
        continue;
      }
      const why = cantJoin(sync, identity);
      // A plain folder has no name yet that the server could know: only what it was before is off.
      if (why && why !== 'no notes yet') {
        if (!b.all) throw new UserError(`${identity.name} can't sync: ${why}.`);
        continue;
      }
      const info = await patiently(() => adopt(sync, identity, { push: !b.all })).catch(
        async (error: unknown) => {
          // Switched off on another computer at this moment. This is the last word.
          if (!(error instanceof TeamError) || error.code !== SWITCHED_OFF) throw error;
          await switchProject(sync, identity.id, false);
          return adopt(sync, identity);
        },
      );
      if (info.personal) added.push(info.name);
      // It was a plain folder before, with notes of its own on the server: those come back as well.
      for (const id of otherNames(sync, identity.id)) {
        const old = allProjects(memory).find((p) => p.id === id);
        if (old && !sync.teamOf(id) && !cantJoin(sync, old))
          await patiently(() => adopt(sync, old, { push: false })).catch(() => {});
      }
    }
    if (wanted.length) {
      await sync.push().catch(() => {});
      // Summaries and kept notes go to your own project with the next sync.
      void sync.sync().catch(() => {});
    }
    host.emit('team.changed', {});
    const also = b.all ? [] : alsoHere(sync, meant(b), true);
    return {
      added,
      ...(teams.length ? { teams } : {}),
      here: b.all || b.name ? undefined : here(b),
      ...(also.length ? { also } : {}),
    };
  });
  /**
   * Stop syncing this project, on all of your computers: its copy on the server is deleted, your notes stay on them.
   * It counts here at once. `later`: the server does not answer now, or you are signed out, and it hears of it with
   * the next look (0.35.8). `also`: other projects that stood in this folder, and still sync.
   */
  routes.set('/cloud/off', async (b) => {
    await sync.lookNow();
    const identity = meant(b);
    const row = sync.teamOf(identity.id);
    if (row && !row.personal)
      throw new UserError(
        `${identity.name} is shared with ${workspaceName(sync, row.workspace == null ? null : String(row.workspace))}.`,
        'To stop syncing it on this computer, leave the project: `mypi team leave`.',
      );
    const { deleted, copies, refused } = await switchProject(sync, identity.id, true);
    for (const copy of copies)
      if (deleted || sync.features.has('switches') || !sync.api) sync.removeProject(copy);
      // A server from before 0.35.8 holds no switch: this copy goes, as it did then.
      else await forget(sync, copy);
    const old = !!sync.api && !sync.features.has('switches');
    const also = alsoHere(sync, identity, false);
    host.emit('team.changed', {});
    if (refused) throw new UserError(refused.message);
    return {
      name: identity.name,
      deleted: old ? copies.length > 0 : !!deleted?.length,
      ...(deleted || old ? {} : { later: true }),
      ...(sync.api ? {} : { signedOut: true }),
      ...(also.length ? { also } : {}),
    };
  });
  routes.set('/team/create', async (b) => {
    const own = sync.workspaces.find((w) => !w.personal);
    if (sync.api && sync.state !== 'signed-out' && own && !hasPrivate(sync))
      throw new UserError(
        `This server is for one team, ${own.name}, and you are in it.`,
        `Invite people with \`mypi team invite --team ${own.slug}\`.`,
      );
    signedIn();
    const team = await sync.api!.post<TeamWorkspace>('teams', { name: String(b.name ?? '') });
    await sync.sync().catch(() => {});
    return team;
  });
  return every;
}
const pendingLinksOf = (host: TeamHost) => pendingLinks(host.memory);
const asJoinable = (p: Record<string, unknown>): Joinable => ({
  id: String(p.id),
  name: String(p.name),
  root: (p.root as string | null) ?? null,
  remote: (p.remote as string | null) ?? null,
  key: (p.key as string | null) ?? null,
});
const allProjects = (memory: Memory) =>
  (
    memory.db
      .prepare(
        `SELECT id, coalesce(label, name) AS name, root, remote, key FROM projects WHERE merged_into IS NULL
         AND id NOT LIKE 'handbook:%' AND id != 'me:'`,
      )
      .all() as Record<string, unknown>[]
  ).map(asJoinable);
/** Every project MyPi has notes for (any kind of folder; temporary ones are left out later). */
const knownProjects = (memory: Memory) => {
  const withNotes = new Set(
    (
      memory.db
        .prepare(
          "SELECT DISTINCT project FROM items WHERE kind = 'project' AND project IS NOT NULL",
        )
        .all() as Record<string, unknown>[]
    ).map((row) => String(row.project)),
  );
  return allProjects(memory).filter((p) => withNotes.has(p.id));
};
/** A server takes only so many calls a minute. For many projects at once this waits, instead of stopping half way. */
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let left = 12; ; left--)
    try {
      return await run();
    } catch (error) {
      if (!left || !(error instanceof TeamError) || error.status !== 429) throw error;
      await new Promise((done) => setTimeout(done, 10_000));
    }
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
      cli.out('Waiting for your yes there…');
    },
    undefined,
    after,
  );
  return { ...result, info };
}
/** `mypi cloud`, `cloud on [NAME] [--all]`, `cloud off [NAME]`, `cloud me on|off`, `cloud link [NAME] [--not]`. */
export async function cloudCli(sub: string, cli: Cli) {
  const cwd = process.cwd();
  if (sub === 'me') {
    const choice = cli.flags.positionals[0];
    if (choice !== 'on' && choice !== 'off')
      throw new UserError(`Usage: ${cli.command} cloud me on|off`);
    const result = await cli.call<{ on: boolean; experts?: boolean }>(
      '/cloud/me',
      { on: choice === 'on' },
      60_000,
    );
    return cli.out(
      result.on
        ? result.experts
          ? 'Notes about you, session summaries and your experts sync to your other computers.'
          : 'Notes about you and session summaries sync to your other computers.'
        : 'Notes about you, session summaries and your experts stay on this computer. What is on the server already stays there until you forget those notes.',
    );
  }
  if (sub === 'link') {
    const name = cli.flags.positionals.join(' ') || undefined;
    const no = cli.flags.values.has('not');
    const result = await cli.call<{ name: string; linked: boolean }>('/cloud/link', {
      cwd,
      answer: no ? 'no' : 'yes',
      ...(name ? { name } : {}),
    });
    return cli.out(
      result.linked
        ? `This folder is ${result.name} now: its notes are the same as on your other computer.`
        : `Kept apart from ${result.name}. This folder syncs as its own project.`,
    );
  }
  if (sub === 'on') {
    const all = cli.flags.values.has('all');
    const name = cli.flags.positionals.join(' ') || undefined;
    const result = await cli.call<{
      added: string[];
      teams?: string[];
      later?: string;
      also?: string[];
    }>('/cloud/on', { cwd, all, ...(name ? { name } : {}) }, 600_000);
    if (result.later)
      return cli.out(
        `The server does not answer now. ${result.later} syncs again, on all your computers, as soon as it does.`,
      );
    if (result.teams?.length)
      cli.out(
        `What you keep of ${result.teams.join(', ')} goes to your other computers again, and your summaries do. The team gets none of that.`,
      );
    if (result.added.length || !result.teams?.length)
      cli.out(
        result.added.length
          ? `Now syncing to your private workspace: ${result.added.join(', ')}.`
          : all
            ? 'Every project MyPi has notes for already syncs.'
            : 'This project already syncs.',
      );
    for (const other of result.also ?? [])
      cli.out(
        `${other} stood in this folder before, and is still off. To sync that too: \`${cli.command} cloud on ${other}\`.`,
      );
    return;
  }
  if (sub === 'off') {
    const named = cli.flags.positionals.join(' ') || undefined;
    const { name, deleted, later, signedOut, also } = await cli.call<{
      name: string;
      deleted: boolean;
      later?: boolean;
      signedOut?: boolean;
      also?: string[];
    }>('/cloud/off', { cwd, ...(named ? { name: named } : {}) }, 60_000);
    cli.out(
      `${name} no longer syncs, on any of your computers${deleted ? '; its copy on the server is deleted' : ''}. Your notes stay on them.`,
    );
    if (later)
      cli.out(
        signedOut
          ? 'You are not signed in. The server hears of this, and deletes its copy, when you are.'
          : 'The server does not answer now. It hears of this, and deletes its copy, with the next sync.',
      );
    for (const other of also ?? [])
      cli.out(
        `${other} stood in this folder too, and still syncs. To stop that as well: \`${cli.command} cloud off ${other}\`.`,
      );
    return;
  }
  if (sub !== 'status')
    throw new UserError(
      `Usage: ${cli.command} cloud [on [NAME]|off [NAME]|me on|me off|link] [--all]`,
    );
  const status = await cli.call<CloudStatus>('/cloud/status', { cwd, mark: true });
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
    if (status.notice) lines.push(status.notice);
    if (status.private)
      lines.push(
        status.all
          ? 'Every project you work in syncs to your private workspace.'
          : `Only projects you turn on sync (\`${cli.command} cloud on\`).`,
      );
    if (status.me?.available)
      lines.push(
        status.me.on
          ? status.me.experts
            ? 'Notes about you, session summaries and your experts sync to your other computers.'
            : 'Notes about you and session summaries sync to your other computers.'
          : `Notes about you, session summaries and your experts stay on this computer (\`${cli.command} cloud me on\`).`,
      );
    const where = (p: CloudStatus['projects'][number]) =>
      p.personal
        ? 'private'
        : (status.workspaces.find((w) => w.id === p.workspace)?.name ?? 'team');
    const shown = (key: string) =>
      key.startsWith('gitroot:')
        ? 'git, no remote'
        : key.startsWith('folder:')
          ? 'folder'
          : key === 'home:'
            ? 'home folder'
            : key === 'legacy:unknown'
              ? 'from an earlier MyPi'
              : key;
    for (const p of status.projects)
      lines.push(`  ${p.name.padEnd(24)} ${where(p).padEnd(16)} ${shown(p.remote)}`);
    if (!status.projects.length) lines.push('  No projects sync yet.');
    for (const q of status.links ?? [])
      lines.push(
        `Is ${q.folder} the same as ${q.name} from your other computer? There: \`${cli.command} cloud link\` (yes) or \`${cli.command} cloud link --not\`.`,
      );
    const cant = status.cantSync ?? [];
    if (cant.length) {
      lines.push(`Not syncing (${cant.length}):`);
      for (const p of cant.slice(0, 12)) lines.push(`  ${p.name.padEnd(24)} ${p.why}`);
    }
    const here = status.here;
    if (here)
      lines.push(
        here.synced
          ? `Here: ${here.name} syncs (${here.personal ? 'private to you' : 'shared with a team'}).`
          : here.off
            ? `Here: ${here.name} is switched off. Turn it on with \`${cli.command} cloud on\`.`
            : here.why
              ? `Here: ${here.name} does not sync: ${here.why}.`
              : `Here: ${here.name} joins the next time you work here.`,
      );
    return lines;
  });
}
/**
 * What `team share --team` does to a project that is already in your private workspace. What no
 * team may have leaves it first (`leaveFirst`), and the server moves it only
 * when nothing changed since: another computer's note gets the same check before it goes. `check` throws when other
 * notes would go than you have read (0.35.7).
 */
export async function moveToTeam(
  sync: TeamSync,
  project: string,
  team: string,
  check: () => void = () => {},
) {
  for (let attempt = 0; ; attempt++) {
    await sync.pull().catch(() => {});
    check();
    await leaveFirst(sync, project);
    // Once more: that took a moment, and a note that was learned in it may have gone to the project.
    check();
    try {
      const info = await sync.api!.post<TeamProjectInfo>(`projects/${project}/move`, {
        team,
        ...(sync.features.has('keys') ? { seen: seenOf(sync, project) } : {}),
      });
      sync.addProject(info);
      await sync.sync().catch(() => {});
      return info;
    } catch (error) {
      if (!retry(error, attempt)) throw error;
    }
  }
}
/**
 * Merge a project of your private workspace into another of your projects (0.25), for example
 * two copies of one folder after it moved. The server moves every note; this computer and your
 * others then merge their copies. Into a team's project, what no team may have leaves first.
 */
export async function mergeIntoProject(
  sync: TeamSync,
  from: string,
  into: string,
  check: () => void = () => {},
) {
  if (!sync.features.has('merge'))
    throw new UserError(
      "Your server can't merge projects that sync yet.",
      'Ask whoever runs it to update it.',
    );
  const target = sync.db.prepare('SELECT personal FROM team_projects WHERE id = ?').get(into) as
    | { personal: number }
    | undefined;
  for (let attempt = 0; ; attempt++) {
    await sync.pull().catch(() => {});
    check();
    if (target && !target.personal) await leaveFirst(sync, from);
    check();
    try {
      const info = await sync.api!.post<TeamProjectInfo>(`projects/${from}/merge`, {
        into,
        seen: seenOf(sync, from),
      });
      await sync.refresh();
      await sync.sync().catch(() => {});
      return info;
    } catch (error) {
      if (!retry(error, attempt)) throw error;
    }
  }
}
/**
 * The results of your runs in a project of your private workspace. Those runs read all your notes, so
 * the results leave before the project goes to a team (0.35). The runs stay on the computers they ran on.
 */
export const runsToLeave = (sync: TeamSync, project: string): string[] =>
  (
    sync.db
      .prepare(
        "SELECT uid FROM team_records WHERE kind = 'run' AND team = ? AND deleted = 0 AND version > 0",
      )
      .all(project) as { uid: string }[]
  ).map((row) => String(row.uid));
/**
 * Before the records of a project of your private workspace reach a team (0.34.2): what no team may have
 * leaves it. Notes you keep, notes that look personal, the votes and comments on
 * them, and the results of its runs. Notes that are out of use do not go along either (0.35.7): the list that you say
 * yes to does not have the words you corrected, nor what you marked wrong. The server leaves them behind as it moves
 * the project; on one from before they leave here. When one cannot leave, nothing goes.
 */
async function leaveFirst(sync: TeamSync, project: string) {
  const refused = (error: unknown) => {
    throw new UserError(
      `Nothing went to the team: something you keep could not leave the project first (${errorMessage(error)}).`,
      'Check your connection, then try again.',
    );
  };
  const row = sync.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(project) as
    | { project: string }
    | undefined;
  if (!row) return;
  // The results of its runs (0.35): each read all your notes.
  sync.db.prepare("DELETE FROM team_outbox WHERE kind = 'run' AND team = ?").run(project);
  sync.db
    .prepare("DELETE FROM team_records WHERE kind = 'run' AND team = ? AND version <= 0")
    .run(project);
  const records = (kind: string) =>
    (
      sync.db
        .prepare(
          `SELECT uid, data FROM team_records WHERE kind = ? AND team = ? AND author = ?
             AND deleted = 0 AND version > 0`,
        )
        .all(kind, project, sync.me) as { uid: string; data: string }[]
    ).map(({ uid, data }) => ({ uid, data: JSON.parse(data) as Record<string, unknown> }));
  const itemOf = (uid: string) => {
    const found = sync.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as
      | { id: number }
      | undefined;
    return found && sync.items.get(found.id);
  };
  for (const { uid } of records('note')) {
    const item = itemOf(uid);
    if (item && sync.mayGo(item).keep) sync.keepPersonal(item.id);
  }
  // The server leaves behind what it knows to be out of use: it hears first what changed here.
  const leaves = sync.features.has('left-behind');
  if (leaves) await sync.flush(project).catch(refused);
  const ops: Omit<PushOp, 'opId'>[] = [];
  const again: string[] = [];
  const gone = new Set<string>();
  for (const { uid, data } of records('note')) {
    const item = itemOf(uid);
    const used = (status: unknown) => status === 'active' || status === 'pinned';
    const inUse = item && used(item.status);
    if (leaves && item && !inUse && !keptOf(item) && !used(data.status)) continue;
    // One that is no longer here was forgotten, and its removal is still on its way. One that was changed
    // here stands there with its old words: those are looked at too.
    const may = inUse && sync.mayGo(item).share === 'shared';
    if (may && sync.mayGo({ ...item, text: String(data.text) }).share === 'shared') continue;
    const op = { kind: 'note' as const, uid, project };
    ops.push(item ? sync.removal(op, item.id) : { ...op, deleted: true });
    if (may) again.push(uid);
    else gone.add(uid);
  }
  for (const kind of ['vote', 'comment'] as const)
    for (const { uid, data } of records(kind))
      if (gone.has(String(data.note ?? data.on ?? '').replace(/^note:/, '')))
        ops.push({ kind, uid, project, deleted: true });
  for (const uid of runsToLeave(sync, project))
    ops.push({ kind: 'run', uid, project, deleted: true });
  await sync.send(...ops).catch(refused);
  for (const uid of again) sync.queue('note', uid, project, 0);
}
/** The newest change of a project this computer has seen, so the server can say it changed since. */
const seenOf = (sync: TeamSync, project: string) =>
  Number(
    (
      sync.db
        .prepare(
          `SELECT max(coalesce((SELECT cursor FROM team_projects WHERE id = ?), 0),
             coalesce((SELECT max(seq) FROM team_records WHERE team = ?), 0)) AS n`,
        )
        .get(project, project) as { n: number }
    ).n,
  );
const retry = (error: unknown, attempt: number) =>
  attempt < 3 && error instanceof Error && /changed on another computer/.test(error.message);
export { meRow };
