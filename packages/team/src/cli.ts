import { projectIdentity } from '@mypi/memory';
import {
  ipc,
  UserError,
  versionProblem,
  type InfoResponse,
  type TeamProjectInfo,
  type TeamUser,
} from '@mypi/shared';
import { agentCli } from './agent-cli.js';
import { TeamApi, TeamError } from './api.js';
import { joinWithBrowser, loginWithCode, parseInvite, type SignedIn } from './auth.js';
import { loginTarget, signInTo, syncScreen, type CloudStatus } from './cloud.js';
import {
  deleteToken,
  loadToken,
  readLink,
  removeLink,
  saveToken,
  tokenPlace,
  writeLink,
  type TeamLink,
} from './credentials.js';
import { reviewRepeats } from './review-repeats.js';
import { threadCli } from './thread-cli.js';

/** What `mypi team …` needs from the mypi command line. */
export interface Cli {
  command: string;
  state: string;
  config: string;
  socket: string;
  flags: { json: boolean; values: Map<string, string | true>; positionals: string[] };
  call: <T = unknown>(path: string, body?: unknown, timeout?: number) => Promise<T>;
  out: (text?: string) => void;
  emit: (flags: Cli['flags'], value: unknown, render: () => string | string[]) => void;
  confirm: (question: string, yes: boolean) => Promise<boolean>;
  open: (url: string) => void;
  flag: (key: string) => string | undefined;
  /** Your MyPi went on, or off everywhere (0.35): whether MyPi starts when the person logs in. */
  stayUp?: (on: boolean) => Promise<void>;
}
interface Me {
  teams?: { personal: boolean }[];
  user: TeamUser;
  team: string;
  projects: TeamProjectInfo[];
}
/** Tell a running background service to pick up the change (it reads team.json when it starts). */
const reload = (cli: Cli) => ipc(cli.socket, '/team/reload', {}, { timeout: 5000 }).catch(() => {});
/** The signed-in team API for a memory, or a clear error. */
export async function teamApi(cli: Cli) {
  const link = await readLink(cli.state);
  if (!link)
    throw new UserError(
      'This memory is not in a team.',
      `Join one with \`${cli.command} team join LINK\` (ask a teammate for an invite link).`,
    );
  const token = await loadToken(cli.config, link.server);
  if (!token)
    throw new UserError('You are signed out of the team.', `Run \`${cli.command} team login\`.`);
  return { link, api: new TeamApi(link.server, token) };
}
/** Stop early, in words, when this MyPi and the server cannot talk to each other. */
async function compatible(server: string) {
  const info = await new TeamApi(server, null).get<InfoResponse>('info').catch(() => null);
  const problem = info && versionProblem(info);
  if (problem) throw new UserError(problem);
}
async function signedIn(cli: Cli, server: string, result: SignedIn) {
  // The sign-in this computer held for the server ends once the new one is kept, so it does not
  // stay valid unused, and the computer is counted once (0.34). A token from the environment is
  // the person's to manage.
  const before = process.env.MYPI_TEAM_TOKEN ? null : await loadToken(cli.config, server);
  const where = await saveToken(cli.config, server, result.token);
  if (before && before !== result.token)
    await new TeamApi(server, before).post('auth/revoke', { all: false }).catch(() => {});
  const link: TeamLink = { server, team: result.team, user: result.user, joined: Date.now() };
  await writeLink(cli.state, link);
  // Start the background service so your team's notes arrive before your next prompt.
  await cli.call('/team/reload', {}, 60_000).catch(() => {});
  const me = await new TeamApi(server, result.token).get<Me>('me');
  cli.out(`Signed in to ${result.team} as ${result.user.name} (${result.user.email}).`);
  cli.out(`Your sign-in is kept in ${tokenPlace(where)}.`);
  // Repositories and folders only: a team's handbook comes with the team.
  const shared = me.projects.filter((p) => !p.personal && !/^(me|handbook):/.test(p.remote));
  projectsLine(cli, shared);
  if (shared.length)
    cli.out(
      `Notes in these projects now reach your teammates (notes about you and session summaries never do). See \`${cli.command} team status\`.`,
    );
}
/**
 * Remote use, asked once at sign-in (only at a terminal, and only where the server offers it):
 * use this computer from the dashboard, from any browser you pair.
 */
async function askRemote(cli: Cli, info: InfoResponse | null) {
  if (
    !info?.features?.includes('remote') ||
    !process.stdin.isTTY ||
    cli.flags.values.has('no-browser')
  )
    return false;
  const where =
    info.mode === 'team'
      ? `${info.name}'s dashboard (the people who run that server could then act here too)`
      : 'the dashboard';
  return cli.confirm(
    `Use this computer from ${where}? You pair this browser, then you can see memories and run research from anywhere.`,
    false,
  );
}
/** Turn remote use on and make a one-click pairing address for this computer's browser. */
async function remoteAddress(cli: Cli): Promise<string | null> {
  const status = await cli.call<{ state: string }>('/remote/on', {}, 30_000).catch(() => null);
  if (status?.state !== 'online') {
    cli.out(`Remote use is on. Pair a browser once it connects: \`${cli.command} remote pair\`.`);
    return null;
  }
  const pair = await cli.call<{ address: string }>('/remote/pair').catch(() => null);
  return pair?.address ?? null;
}
/** What to do after signing in: work in a repository, then where the dashboard and guides are. */
async function nextSteps(cli: Cli, server: string, known?: InfoResponse | null) {
  if (!(await readLink(cli.state))) return;
  const info =
    known ?? (await new TeamApi(server, null).get<InfoResponse>('info').catch(() => null));
  const me = await teamApi(cli)
    .then(({ api }) => api.get<Me>('me'))
    .catch(() => null);
  const personal = me?.teams?.some((t) => t.personal) ?? !!info?.personal;
  const shared = (me?.projects ?? []).some((p) => !p.personal && !/^(me|handbook):/.test(p.remote));
  const steps = [
    personal
      ? `Work in a repository with \`${cli.command}\`. Its project notes show in the dashboard.`
      : shared
        ? `Work in a shared repository with \`${cli.command}\`.`
        : `In a repository, run \`${cli.command} team share\` to share its notes with the team.`,
    ...(personal
      ? [
          `Invite a teammate: \`${cli.command} team create "My team"\`, then in the repository \`${cli.command} team share --team "My team"\` and \`${cli.command} team invite\`.`,
        ]
      : []),
    `The dashboard: ${server}/app`,
    ...(info?.features?.includes('docs') ? [`How MyPi works: ${server}/docs`] : []),
  ];
  cli.out(['', 'Next:', ...steps.map((step, i) => `  ${i + 1}. ${step}`)].join('\n'));
}
function projectsLine(cli: Cli, projects: TeamProjectInfo[]) {
  if (projects.length)
    cli.out(
      `Projects: ${projects.map((p) => `${p.name} (${p.role}, ${p.members} ${p.members === 1 ? 'person' : 'people'})`).join(', ')}`,
    );
}
async function notLinkedElsewhere(cli: Cli, server: string) {
  const link = await readLink(cli.state);
  if (link && link.server !== server)
    throw new UserError(
      `This memory already syncs with ${link.team} (${link.server}).`,
      `Run \`${cli.command} team logout\` first, or use another memory with --context NAME.`,
    );
}

interface Preview {
  project: { name: string; remote: string };
  team: { id: string } | null;
  groups: Record<'shared' | 'private' | 'blocked', { id: number; text: string; why?: string }[]>;
  /** Results of your runs that do not go with it (0.35). */
  runs?: number;
}
interface SyncStatus {
  state: string;
  error: string | null;
  projects: { id: string; project: string; name: string; role: string }[];
  pending: { count: number; next: number | null };
  /** 0.35: your notes that no team gets, because they look personal. */
  personal?: { count: number; notes: { id: number; text: string }[] };
  /** From 0.34.2. */
  onceKept?: number[];
}
/** Notes you once kept that a team has: which they are, and how to take one back. */
export function onceKeptLine(ids: readonly number[] | undefined, command: string): string | null {
  if (!ids?.length) return null;
  const named = ids.slice(0, 8).map((id) => `#${id}`);
  const list = [named.join(', '), ...(ids.length > 8 ? [`${ids.length - 8} more`] : [])];
  const one = ids.length === 1;
  return `${ids.length} note${one ? '' : 's'} you once kept ${one ? 'is' : 'are'} with a team: ${list.join(' and ')}. Take ${one ? 'it' : 'one'} back with \`${command} memory private ${ids[0]}\`.`;
}
/** The team project for the repository you are in. */
async function here(cli: Cli) {
  const identity = projectIdentity(process.cwd());
  const status = await cli.call<SyncStatus>('/team/status');
  const project = status.projects.find((p) => p.project === identity.id);
  if (!project)
    throw new UserError(
      `${identity.name} is not a team project.`,
      `Share it with \`${cli.command} team share\`, or run this inside a shared repository.`,
    );
  return project;
}
interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
}
const short = (text: string) => (text.length > 90 ? `${text.slice(0, 89)}…` : text);

/** `mypi team …`: join, login, logout, status, share, invite, members, remove, leave. */
export async function teamCli(sub: string, cli: Cli) {
  const { flags } = cli;
  switch (sub) {
    case 'join': {
      const linkArg = flags.positionals[0];
      if (!linkArg) throw new UserError(`Usage: ${cli.command} team join LINK`);
      const { server, invite } = parseInvite(linkArg);
      await notLinkedElsewhere(cli, server);
      await compatible(server);
      const info = await new TeamApi(server, null)
        .get<{ team: string }>(`invite?token=${invite}`)
        .then((r) => ({ name: r.team }))
        .catch((error: unknown) => {
          throw error instanceof TeamError && error.status === 410
            ? new UserError((error as Error).message)
            : error;
        });
      let result: SignedIn;
      if (flags.values.has('no-browser')) {
        cli.out(
          `Open this link on any device to create your ${info.name} account:\n  ${linkArg}\n`,
        );
        cli.out('Then approve this computer:');
        result = await loginWithCode(server, cli.out);
      } else {
        cli.out(`Opening ${info.name} in your browser to create your account or sign in…`);
        result = await joinWithBrowser(linkArg, (url) => {
          cli.open(url);
          cli.out(`If no browser opened, open this on this computer:\n  ${url}`);
        });
      }
      await signedIn(cli, server, result);
      const offered = await new TeamApi(server, null).get<InfoResponse>('info').catch(() => null);
      if (await askRemote(cli, offered)) {
        const address = await remoteAddress(cli);
        if (address) cli.open(address);
      }
      return nextSteps(cli, server);
    }
    case 'login': {
      const server = await loginTarget(cli, flags.positionals[0]);
      await notLinkedElsewhere(cli, server);
      const offered = await new TeamApi(server, null).get<InfoResponse>('info').catch(() => null);
      const remote = await askRemote(cli, offered);
      // The browser waits while this computer saves the sign-in (and, for remote use, pairs it).
      let saved = false;
      let paired = false;
      const result = await signInTo(cli, server, async (signed) => {
        await signedIn(cli, server, signed);
        saved = true;
        const address = remote ? await remoteAddress(cli) : null;
        paired = !!address;
        return address;
      });
      if (!saved) await signedIn(cli, server, result);
      if (remote && !saved) await remoteAddress(cli);
      if (paired) cli.out('This browser is paired: it opens this computer from the dashboard.');
      else if (!remote && offered?.features?.includes('remote'))
        cli.out(`To use this computer from the dashboard too: \`${cli.command} remote on\`.`);
      // One screen says what syncs and what stays; nothing else needs setting up.
      await cli.call('/team/sync', {}, 120_000).catch(() => {});
      const status = await cli
        .call<CloudStatus>('/cloud/status', { screen: true, mark: true })
        .catch(() => null);
      cli.out(
        [
          '',
          ...syncScreen(status?.screen ?? null, cli.command),
          ...(result.info?.personal
            ? [
                `New projects join the first time you work in them. Turn one off with \`${cli.command} cloud off\`.`,
              ]
            : []),
        ].join('\n'),
      );
      return nextSteps(cli, server, result.info);
    }
    case 'logout': {
      const link = await readLink(cli.state);
      if (!link) return cli.out('This memory is not in a team.');
      const token = await loadToken(cli.config, link.server);
      if (token)
        await new TeamApi(link.server, token)
          .post('auth/revoke', { all: flags.values.has('all') })
          .catch(() => {});
      await deleteToken(cli.config, link.server);
      await removeLink(cli.state);
      await reload(cli);
      return cli.out(
        `Signed out of ${link.team}${flags.values.has('all') ? ' on every computer' : ''}. Your notes stay on this computer.`,
      );
    }
    case 'status': {
      const link = await readLink(cli.state);
      if (!link)
        return cli.emit(flags, { team: null }, () => [
          'Not in a team.',
          `Join one with \`${cli.command} team join LINK\` (ask a teammate for an invite link).`,
        ]);
      const { api: signed } = await teamApi(cli);
      const me = await signed.get<Me>('me').catch((error: unknown) => {
        if (error instanceof TeamError && error.status === 401)
          throw new UserError(
            'You are signed out of the team.',
            `Run \`${cli.command} team login\`.`,
          );
        throw error;
      });
      const sync = await cli.call<SyncStatus>('/team/status').catch(() => null);
      return cli.emit(flags, { ...link, ...me, sync }, () => {
        const lines = [
          `${me.team} at ${link.server}, signed in as ${me.user.name} (${me.user.email}).`,
        ];
        if (sync?.pending.count)
          lines.push(
            `${sync.pending.count} change${sync.pending.count === 1 ? '' : 's'} waiting to go out${sync.pending.next ? ` (next ${new Date(sync.pending.next).toLocaleTimeString('en-GB')})` : ''}.`,
          );
        if (sync && sync.state !== 'ok')
          lines.push(`Sync: ${sync.state}${sync.error ? ` (${sync.error})` : ''}`);
        const once = onceKeptLine(sync?.onceKept, cli.command);
        if (once) lines.push(once);
        if (!me.projects.length)
          lines.push(`No shared projects yet. In a repository: \`${cli.command} team share\`.`);
        for (const p of me.projects)
          lines.push(
            `  ${p.name.padEnd(24)} ${p.role.padEnd(7)} ${p.members} ${p.members === 1 ? 'person' : 'people'}  ${p.remote}`,
          );
        const kept = sync?.personal;
        if (kept?.count)
          lines.push(
            '',
            `${kept.count === 1 ? '1 note of yours in a team project looks' : `${kept.count} notes of yours in team projects look`} personal, so no teammate has ${kept.count === 1 ? 'it' : 'them'}:`,
            ...kept.notes.map((n) => `  #${n.id} ${short(n.text)}`),
            `Share one with \`${cli.command} memory share N\`.`,
          );
        return lines;
      });
    }
    case 'review-repeats':
      // 0.34 (STEP2 R12): the person's own `gh` reads; nothing is kept unless they say yes.
      return reviewRepeats(cli);
    case 'agent':
      // 0.35 (STEP3 A1): your page and rules, which this computer keeps, signed in or not reached.
      return agentCli(cli);
    case 'ask':
    case 'request':
    case 'threads':
    case 'thread':
    case 'reply':
    case 'start':
    case 'decline':
      // 0.35 (STEP3 A7): threads with teammates. The background service keeps and sends them.
      return threadCli(sub, cli);
  }
  const { api } = await teamApi(cli);
  switch (sub) {
    case 'share': {
      const preview = await cli.call<Preview>('/team/share/preview', { cwd: process.cwd() });
      const { shared, private: kept, blocked } = preview.groups;
      cli.out(
        `${preview.team ? 'Sharing more of' : 'Making a team project of'} ${preview.project.name} (${preview.project.remote}).`,
      );
      cli.out(`${shared.length} of your notes here go to the team.`);
      for (const n of kept.slice(0, 5))
        cli.out(`  stays private (${n.why}): #${n.id} ${short(n.text)}`);
      for (const n of blocked.slice(0, 5))
        cli.out(`  not shared (${n.why}): #${n.id} ${short(n.text)}`);
      if (kept.length + blocked.length > 10)
        cli.out(`  …and ${kept.length + blocked.length - 10} more`);
      if (preview.runs)
        cli.out(
          `${preview.runs === 1 ? 'One research result stays' : `${preview.runs} research results stay`} on your computers: those runs read all your notes.`,
        );
      cli.out('Notes about you never leave this computer.');
      if (!(await cli.confirm('Share?', flags.values.has('yes'))))
        return cli.out('Nothing shared. Run it again with --yes to share without asking.');
      const result = await cli.call<{ project: TeamProjectInfo }>('/team/share', {
        cwd: process.cwd(),
        team: cli.flag('team'),
      });
      return cli.out(
        `Shared ${shared.length} notes in ${result.project.name}. Invite teammates with \`${cli.command} team invite\`.`,
      );
    }
    case 'create': {
      const name = flags.positionals.join(' ');
      if (!name) throw new UserError(`Usage: ${cli.command} team create NAME`);
      const team = await cli.call<{ name: string; slug: string }>('/team/create', { name });
      return cli.emit(flags, team, () => [
        `Created the team ${team.name}.`,
        `Share a repository with it: \`${cli.command} team share --team ${team.slug}\`.`,
        'Invite people from the dashboard, under the team.',
      ]);
    }
    case 'handoff': {
      // 0.26 (ADR 0006): one previewed copy of this folder's latest session, for teammates.
      const args = {
        cwd: process.cwd(),
        ...(cli.flag('to') ? { to: cli.flag('to') } : {}),
        ...(cli.flag('session') ? { session: cli.flag('session') } : {}),
      };
      const draft = await cli.call<{
        projectName: string;
        goal: string | null;
        done: string;
        nextStep: string | null;
        openThreads: string[];
        toName: string | null;
        warnings: string[];
        print?: string;
      }>('/team/handoff/preview', args);
      cli.out(`Hand-off to ${draft.toName ?? 'everyone'} in ${draft.projectName}:`);
      if (draft.goal) cli.out(`  Goal: ${draft.goal}`);
      cli.out(`  Done: ${draft.done}`);
      if (draft.nextStep) cli.out(`  Next: ${draft.nextStep}`);
      for (const t of draft.openThreads) cli.out(`  Open: ${t}`);
      for (const w of draft.warnings) cli.out(w);
      if (!(await cli.confirm('Send it?', flags.values.has('yes'))))
        return cli.out('Nothing sent. Run it again with --yes to send without asking.');
      await cli.call('/team/handoff', { ...args, ...(draft.print ? { print: draft.print } : {}) });
      return cli.out(
        `Sent. ${draft.toName ?? 'Your teammates'} will see it with their next message in ${draft.projectName}.`,
      );
    }
    case 'handoffs': {
      const list = await cli.call<
        {
          uid: string;
          projectName: string;
          fromName: string;
          goal: string | null;
          done: string;
          nextStep: string | null;
          created: number;
          toYou: boolean;
          dismissed: boolean;
        }[]
      >('/team/handoffs', {});
      return cli.emit(flags, list, () =>
        list.length
          ? list.map(
              (h) =>
                `  ${h.fromName} → ${h.toYou ? 'you' : 'the team'} · ${h.projectName}${h.dismissed ? ' (dismissed)' : ''}: ${h.nextStep ?? h.goal ?? h.done.slice(0, 80)}`,
            )
          : 'No hand-offs from teammates in the last 30 days.',
      );
    }
    case 'handbook': {
      const team =
        typeof flags.values.get('team') === 'string' ? flags.values.get('team') : undefined;
      const book = await cli.call<{
        team: { name: string; slug: string };
        notes: { id: number; type: string; text: string; authorName?: string | null }[];
      }>('/team/handbook', { cwd: process.cwd(), ...(team ? { team } : {}) });
      return cli.emit(flags, book, () =>
        book.notes.length
          ? [
              `${book.team.name}'s handbook (recalled in every project the team shares):`,
              ...book.notes.map(
                (n) =>
                  `  #${String(n.id).padEnd(5)} ${n.type.padEnd(11)} ${n.text.slice(0, 90)}${n.authorName ? ` · ${n.authorName}` : ''}`,
              ),
            ]
          : [
              `${book.team.name}'s handbook is empty.`,
              `Add a note for the whole team: \`${cli.command} remember --team "We squash-merge"\`.`,
            ],
      );
    }
    case 'runs': {
      const runs = await cli.call<Record<string, unknown>[]>('/team/runs');
      return cli.emit(flags, runs, () =>
        runs.length
          ? runs.map(
              (r) =>
                `  ${String(r.name).padEnd(22)} ${String(r.by).padEnd(16)} ${String(r.metric ?? '')} ${String(r.baseline ?? '?')} → ${String(r.best ?? '?')}${r.verdict ? ` (${String(r.verdict)})` : ''}  ${String(r.goal ?? '').slice(0, 60)}`,
            )
          : [
              'No shared research results yet. Runs in team projects share a summary when they finish.',
            ],
      );
    }
    case 'experts': {
      const query = flags.positionals.join(' ');
      if (!query) throw new UserError(`Usage: ${cli.command} team experts "WORDS"`);
      const people = await cli.call<
        { name: string; notes: number; runs: number; examples: string[]; why?: string }[]
      >('/team/experts', { query });
      return cli.emit(flags, people, () =>
        people.length
          ? people.flatMap((p) => [
              p.why ? `${p.name} ${p.why}` : p.name,
              ...p.examples.map((e) => `    ${short(e)}`),
            ])
          : [`Nobody's notes mention "${query}" yet.`],
      );
    }
    case 'invite': {
      const project = await here(cli);
      const days = Number(cli.flag('days') ?? 3);
      const invite = await api.post<{ link: string; expires: number }>(
        `projects/${project.id}/invites`,
        {
          role: flags.values.has('owner') ? 'owner' : 'member',
          days,
        },
      );
      return cli.emit(flags, invite, () => [
        `Invite link for ${project.name} (single use, until ${new Date(invite.expires).toLocaleDateString('en-GB')}):`,
        `  ${invite.link}`,
        `They join with: ${cli.command} team join ${invite.link}`,
      ]);
    }
    case 'members': {
      const project = await here(cli);
      const info = await api.get<{ members: Member[] }>(`projects/${project.id}`);
      return cli.emit(flags, info, () =>
        info.members.map((m) => `  ${m.name.padEnd(24)} ${m.email.padEnd(30)} ${m.role}`),
      );
    }
    case 'remove':
    case 'leave': {
      const project = await here(cli);
      const info = await api.get<{ members: Member[] }>(`projects/${project.id}`);
      const email = flags.positionals[0];
      const meId = (await readLink(cli.state))?.user.id;
      const who =
        sub === 'leave'
          ? info.members.find((m) => m.id === meId)
          : info.members.find((m) => m.email.toLowerCase() === email?.toLowerCase());
      if (!who)
        throw new UserError(
          sub === 'leave'
            ? 'You are not a member.'
            : `Usage: ${cli.command} team remove EMAIL (see team members)`,
        );
      const question =
        sub === 'leave'
          ? `Leave ${project.name}? Teammates' notes are removed from this computer; yours stay.`
          : `Remove ${who.name} from ${project.name}?`;
      if (!(await cli.confirm(question, flags.values.has('yes'))))
        return cli.out('Nothing changed.');
      const result = await api.request<{ deleted: number }>(
        'DELETE',
        `projects/${project.id}/members/${who.id}`,
        {
          notes: flags.values.has('notes') ? 'delete' : 'keep',
        },
      );
      await cli.call('/team/sync').catch(() => {});
      return cli.out(
        sub === 'leave'
          ? `You left ${project.name}.`
          : `Removed ${who.name}${result.deleted ? ` and ${result.deleted} notes they shared` : ''}.`,
      );
    }
  }
  throw new UserError(`\`${cli.command} team ${sub}\` is not available yet.`);
}
