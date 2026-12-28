// `mypi team share`, `team invite` and `team create`: a repository goes to a team, and people come to it.
// On MyPi Cloud a repository starts in your private workspace, so these name the team they are about
// (0.35.1). Until then `team share` alone left it there and said it was shared, and an invite was
// only ever for one repository: a guest there is not in the team, and cannot ask a teammate's MyPi.
import { projectIdentity } from '@mypi/memory';
import { UserError, type TeamProjectInfo, type TeamWorkspace } from '@mypi/shared';
import type { TeamApi } from './api.js';
import type { Cli } from './cli.js';

type Named = Pick<TeamWorkspace, 'id' | 'slug' | 'name'>;
/** Why nothing went (`code`): there are other notes to share by now than on the list that was read (0.35.7). */
export const LIST_CHANGED = 'LIST_CHANGED';
interface Preview {
  /** Names this list, for the call that shares it (0.35.7; the background service from before gives none). */
  print?: string;
  project: { name: string; remote: string | null };
  team: { id: string; personal?: number } | null;
  groups: Record<'shared' | 'private' | 'blocked', { id: number; text: string; why?: string }[]>;
  /** Results of your runs that do not go with it (0.35). */
  runs?: number;
  /**
   * The team it goes to (0.35.1, `shareTarget`): null when nobody can say yet. Left out for a team that you are
   * only a guest of, and on a team's own server where projects are by invite.
   */
  into?: Named | null;
  teams?: Named[];
  /** The team is the server's only one, and nobody has a private workspace there (0.35.5). */
  own?: boolean;
}
interface Project {
  id: string;
  project: string;
  name: string;
  /** In your private workspace: nobody else is there. */
  personal?: boolean;
  /** The team it is in, on servers that have teams. */
  workspace?: string | null;
}
/** A team by its short name, its name as people write it, or its id. */
export const teamNamed = <T extends Named>(teams: T[], wanted: string): T | undefined =>
  teams.find((t) => t.slug === wanted || t.id === wanted) ??
  teams.find((t) => t.name.toLowerCase() === wanted.trim().toLowerCase());
const short = (text: string) => (text.length > 90 ? `${text.slice(0, 89)}…` : text);

/** Which team, in words: the one that is not there, the ones there are, or how to make one. */
function whichTeam(command: string, teams: Named[], named?: string) {
  const yours = teams.length
    ? `Your teams: ${teams.map((t) => t.slug).join(', ')}.`
    : `Make one: \`${command} team create NAME\`.`;
  if (named) return new UserError(`You are not in a team called ${named}.`, yours);
  return teams.length
    ? new UserError('Which team? Add --team NAME.', yours)
    : new UserError('You are not in a team yet.', yours);
}
/** The team project for the repository you are in. */
export async function here(cli: Cli): Promise<Project> {
  const identity = projectIdentity(process.cwd());
  const status = await cli.call<{ projects: Project[] }>('/team/status');
  const project = status.projects.find((p) => p.project === identity.id);
  if (!project)
    throw new UserError(
      `${identity.name} is not a team project.`,
      `Share it with \`${cli.command} team share\`, or run this inside a shared repository.`,
    );
  return project;
}

/** `mypi team share`: what would go, then the question, then it goes: just what was read. */
export async function shareCli(cli: Cli) {
  for (let left = 5; ; left--)
    try {
      return await shareOnce(cli);
    } catch (error) {
      if (!left || !(error instanceof UserError) || error.code !== LIST_CHANGED) throw error;
      cli.out('There are other notes to share by now, so nothing went. This is the new list.');
    }
}
async function shareOnce(cli: Cli) {
  const { command, flags } = cli;
  const named = cli.flag('team');
  const yes = flags.values.has('yes');
  const preview = await cli.call<Preview>('/team/share/preview', {
    cwd: process.cwd(),
    ...(named ? { team: named } : {}),
  });
  const { into, project } = preview;
  if (into === null) throw whichTeam(command, preview.teams ?? [], named);
  const there = !!preview.team && !preview.team.personal;
  // Out of your private workspace it goes only to a team you named, or read here and said yes to.
  if (into && !there && !named && yes && !preview.own)
    throw new UserError(
      'Name the team to share without asking.',
      `Run \`${command} team share --team ${into.slug} --yes\`.`,
    );
  const { shared, private: kept, blocked } = preview.groups;
  const what = project.remote ? `${project.name} (${project.remote})` : project.name;
  cli.out(
    into
      ? `Sharing ${there ? 'more of ' : ''}${what} with ${into.name}.`
      : `${there ? 'Sharing more of' : 'Making a team project of'} ${what}.`,
  );
  // The notes themselves, and not only how many (0.35.1): this is what the person says yes to.
  cli.out(
    shared.length
      ? `${shared.length === 1 ? '1 note goes' : `${shared.length} notes go`} to the team:`
      : 'No note goes to the team yet.',
  );
  // In a plain folder MyPi takes what it is told for something about the person (`Memory.remember`).
  if (!shared.length && projectIdentity(process.cwd()).id.startsWith('path:'))
    cli.out(
      `This folder is no git repository. Write a note about it with \`${command} remember --project "…"\`.`,
    );
  // Each of them, with all its words, however many there are (0.35.7).
  for (const n of shared) cli.out(`  #${n.id} ${n.text}`);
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
  cli.out('Notes about you never go to a team.');
  if (!(await cli.confirm(into ? `Share with ${into.name}?` : 'Share?', yes)))
    return cli.out(
      `Nothing shared. To share without asking: \`${command} team share${into ? ` --team ${into.slug}` : ''} --yes\`.`,
    );
  const result = await cli.call<{ project: TeamProjectInfo }>('/team/share', {
    cwd: process.cwd(),
    team: into?.slug ?? named,
    ...(preview.print ? { print: preview.print } : {}),
  });
  const { name } = result.project;
  const notes = shared.length === 1 ? '1 note' : `${shared.length} notes`;
  cli.out(
    shared.length
      ? `Shared ${notes} in ${name}.`
      : `${name} is with ${into ? into.name : 'your team'} now. It has no notes yet: \`${command} remember "…"\` writes one.`,
  );
  cli.out(
    `Invite ${into ? `people to ${into.name}` : 'teammates'} with \`${command} team invite${into ? ` --team ${into.slug}` : ''}\`.`,
  );
}

/** `mypi team invite`: a link into a whole team with `--team`, else into this repository alone. */
export async function inviteCli(cli: Cli, api: TeamApi) {
  const { command, flags } = cli;
  // A link into a team works as long as one from the dashboard.
  const days = Number(cli.flag('days') ?? (flags.values.has('team') ? 7 : 3));
  type Invite = { link: string; expires: number };
  const lines = (invite: Invite, to: string, more: string[] = []) => [
    `Invite link for ${to} (single use, until ${new Date(invite.expires).toLocaleDateString('en-GB')}):`,
    `  ${invite.link}`,
    `They open it in a browser, or run: ${command} team join ${invite.link}`,
    ...more,
  ];
  const teams = async () =>
    ((await api.get<{ teams?: TeamWorkspace[] }>('me')).teams ?? []).filter((t) => !t.personal);
  if (flags.values.has('team')) {
    const named = cli.flag('team');
    if (flags.values.has('owner'))
      throw new UserError(
        '--owner is for one repository.',
        'Make someone an owner of a team in the dashboard, under the team.',
      );
    const own = await teams();
    const team = named ? teamNamed(own, named) : own.length === 1 ? own[0] : undefined;
    if (!team) throw whichTeam(command, own, named);
    const invite = await api.post<Invite>(`teams/${team.id}/invites`, { role: 'member', days });
    return cli.emit(flags, invite, () => lines(invite, `the team ${team.name}`));
  }
  const project = await here(cli);
  if (project.personal)
    throw new UserError(
      `${project.name} is private to you.`,
      `Share it with a team first: \`${command} team share --team NAME\`.`,
    );
  const invite = await api.post<Invite>(`projects/${project.id}/invites`, {
    role: flags.values.has('owner') ? 'owner' : 'member',
    days,
  });
  const team = project.workspace
    ? (await teams().catch(() => [])).find((t) => t.id === project.workspace)
    : undefined;
  return cli.emit(flags, invite, () =>
    lines(
      invite,
      project.name,
      team
        ? [
            `It is for ${project.name} only. For all of ${team.name}: \`${command} team invite --team ${team.slug}\`.`,
          ]
        : [],
    ),
  );
}

/** `mypi team create NAME`: a team, and the two commands that fill it. */
export async function createCli(cli: Cli) {
  const { command, flags } = cli;
  const name = flags.positionals.join(' ');
  if (!name) throw new UserError(`Usage: ${command} team create NAME`);
  const team = await cli.call<{ name: string; slug: string }>('/team/create', { name });
  return cli.emit(flags, team, () => [
    `Created the team ${team.name}.`,
    `Share a repository with it, in its folder: \`${command} team share --team ${team.slug}\`.`,
    `Invite people: \`${command} team invite --team ${team.slug}\`, one link for each. The dashboard does it too.`,
  ]);
}
