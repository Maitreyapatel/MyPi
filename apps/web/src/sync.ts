// What syncs where (0.20): the cloud line on Today, and where one of your notes is kept. Plain
// functions without React, so tests check the wording and the choices without a browser.
import type { MemoryItem } from '@mypi/shared';
import { ago } from './util.js';

/** What `cloud/status` returns (packages/team/src/cloud.ts), as far as the page uses it. */
export interface CloudStatus {
  server: string | null;
  name: string | null;
  user: { name: string; email: string } | null;
  state: string;
  error: string | null;
  /** The server gives you a private workspace. */
  private: boolean;
  /** Every project you work in syncs on its own (the `cloudSyncAll` setting). */
  all: boolean;
  /** Your workspaces on the server: a private one where it has them, and your teams. */
  workspaces?: { id: string; name: string; personal: boolean }[];
  projects: {
    id: string;
    name: string;
    remote: string;
    personal: boolean;
    workspace: string | null;
  }[];
  me?: { on: boolean; available: boolean };
  cantSync?: { id: string; name: string; why: string }[];
  /** Folders here that may be a project from your other computer, waiting for an answer. */
  links?: { folder: string; project: string; name: string }[];
  /** The server has a team's board (0.36). A computer before that does not say. */
  board?: boolean;
  /** Its dashboard has the page of what your team finished (0.37). */
  results?: boolean;
  /** The one-time "MyPi now syncs…" text, until it is marked shown. */
  notice?: string | null;
  synced?: number | null;
}
/** Whether a person is in a team, from what `cloud/status` says. */
export const inATeam = (
  cloud: Pick<CloudStatus, 'workspaces'> & { projects: { personal: boolean }[] },
) => !!cloud.workspaces?.some((w) => !w.personal) || cloud.projects.some((p) => !p.personal);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line for Today: where your notes go, and when they last went. */
export function cloudLine(s: CloudStatus): string {
  if (!s.server) return 'Not signed in: everything stays on this computer.';
  const where = s.name ?? s.server;
  if (s.state === 'signed-out') return `Signed out of ${where}: changes wait on this computer.`;
  if (s.state === 'update-required')
    return `${where} needs a newer MyPi: changes wait on this computer.`;
  const projects = plural(s.projects.length, 'project');
  const line = s.private
    ? `Cloud: ${projects} syncing to ${where}`
    : `Cloud: ${projects} shared with your team on ${where}`;
  const last = s.synced ? `last sync ${ago(s.synced)}` : 'not synced yet';
  const trouble =
    s.state === 'offline'
      ? " MyPi can't reach it now; changes wait here."
      : s.state === 'error'
        ? ` Sync problem${s.error ? `: ${s.error}` : '.'}`
        : '';
  const me = !s.me?.available
    ? ''
    : s.me.on
      ? ' Notes about you and session summaries sync too.'
      : ' Notes about you and session summaries stay here.';
  return `${line}, ${last}.${trouble}${me}`;
}
/** The command that fixes the cloud line, if one does. */
export function cloudFix(s: CloudStatus): string | null {
  if (!s.server || s.state === 'signed-out') return 'mypi login';
  if (s.state === 'update-required') return 'mypi upgrade';
  return null;
}

/** How one project syncs, in the words its page uses, and where its page on the server is. */
export interface ProjectSync {
  kind: 'team' | 'private' | 'here';
  /** A few words for under the project's name. */
  line: string;
  /** A sentence or two for its settings. */
  text: string;
  /** Its page on the server, when it syncs and the server is known. */
  cloud?: string;
}
/**
 * How a project syncs: with a team, to your private workspace, or not at all. `sync` is what
 * `memory/project` says of it; the names come from `cloud/status`.
 */
export function projectSync(
  project: { scope: string; sync?: { id: string; personal: boolean; workspace: string | null } },
  cloud: CloudStatus | null,
): ProjectSync {
  const { sync } = project;
  if (!sync) {
    const why = cloud?.cantSync?.find((p) => p.id === project.scope)?.why;
    return {
      kind: 'here',
      line: 'On this computer only',
      text: !cloud?.server
        ? 'It stays on this computer. You are not signed in to a server.'
        : why
          ? `It stays on this computer. It does not sync: ${why}.`
          : 'It stays on this computer.',
    };
  }
  const server = cloud?.server?.replace(/\/+$/, '');
  const page = server ? { cloud: `${server}/app#/p/${encodeURIComponent(sync.id)}` } : {};
  const where = cloud?.name ?? 'your server';
  if (sync.personal)
    return {
      kind: 'private',
      line: 'Private workspace',
      text: `It syncs to your private workspace on ${where}. Only your own computers see it.`,
      ...page,
    };
  const team = cloud?.workspaces?.find((w) => w.id === sync.workspace)?.name ?? cloud?.name;
  return {
    kind: 'team',
    line: team ? `Shared with ${team}` : 'Shared with your team',
    text: `It is shared with ${team ?? 'your team'}. Teammates see its notes and shared results.`,
    ...page,
  };
}
/** Which projects sync from here, which of them are a team's, and whether you are signed in. */
export interface NotePlace {
  /** Local project ids of every project that syncs (your private workspace and teams). */
  synced: Set<string>;
  /** Local project ids of team projects. */
  teams: Set<string>;
  signedIn: boolean;
}
/** One way to keep or share a note: its button, the route it calls, and what to say after. */
export interface KeepAction {
  label: string;
  route: string;
  said: string;
}
const projectNote = (item: MemoryItem) =>
  item.kind === 'project' && !!item.project && !item.project.startsWith('handbook:');

/**
 * Where a note may go, as buttons: to the team, to your own computers only, or this computer only;
 * and, in a team project, into the team's handbook.
 */
export function keepActions(item: MemoryItem, place: NotePlace): KeepAction[] {
  if (!projectNote(item) || item.share === 'blocked') return [];
  const inTeam = place.teams.has(item.project!);
  const keptMe = item.privateTo === 'me';
  const hereOnly = item.share === 'private' && !keptMe;
  // It leaves this computer: it went or goes out, or its project syncs and it is not kept back.
  const leaves =
    keptMe ||
    item.share === 'pending' ||
    item.share === 'shared' ||
    (item.share !== 'private' && place.synced.has(item.project!));
  const out: KeepAction[] = [];
  if (!item.author) {
    // Kept, or from before the team had the project (0.35.7): only you share it.
    if (inTeam && (item.share === 'private' || item.share === 'local'))
      out.push({ label: 'Share with team', route: 'memory/share', said: 'Shared with your team.' });
    if (!keptMe && (inTeam || (hereOnly && place.signedIn)))
      out.push({
        label: 'Keep to my computers',
        route: 'memory/private',
        said: 'Kept to your computers.',
      });
    if (leaves && !hereOnly)
      out.push({
        label: 'This computer only',
        route: 'memory/here',
        said: 'Kept on this computer.',
      });
  }
  if (inTeam && !item.held)
    out.push({
      label: 'Make team-wide',
      route: 'memory/team-wide',
      said: "Moved to your team's handbook.",
    });
  return out;
}
/**
 * The label for where a note is kept, when it is kept from somewhere (null: it goes as usual). In a team's project
 * (`inTeam`) one of yours may wait for you to share it (0.35.7).
 */
export function keptLabel(item: MemoryItem, inTeam = false): string | null {
  if (item.privateTo === 'me') return 'kept to your computers';
  if (item.share === 'private') return 'on this computer only';
  if (inTeam && projectNote(item) && !item.author && item.share === 'local')
    return 'not shared yet';
  return null;
}
/** "a", "a and b", "a, b and c". */
export const andList = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
