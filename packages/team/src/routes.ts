import {
  getMeta,
  newBatch,
  setMeta,
  waitsNote,
  type Kept,
  type Memory,
  type Row,
} from '@mypi/memory';
import {
  pathsField,
  sha256,
  UserError,
  type DaemonEvent,
  type ListedNote,
  type MemoryItem,
  type TeamProjectInfo,
} from '@mypi/shared';
import { TeamError } from './api.js';
import { anySharedNote, knownTeams } from './agent.js';
import { agentRoutes } from './agent-routes.js';
import { fileRoutes } from './files.js';
import { goalRoutes } from './goal-routes.js';
import { threadRoutes } from './thread-routes.js';
import { cloudRoutes, mergeIntoProject, moveToTeam, runsToLeave, upgradeNotice } from './cloud.js';
import {
  dismissHandoff,
  draftHandoff,
  handoffs,
  sendHandoff,
  type HandoffDraft,
} from './handoff.js';
import { progressRoute } from './progress.js';
import { looksPersonal } from './guard.js';
import { TeamSync } from './sync.js';
import { watchTopics } from './topics.js';
import { teamResearch } from './runs.js';
import { evidencePlugin, type EvidenceOptions } from './evidence-routes.js';
import { pendingLinks } from './everywhere.js';
import { LIST_CHANGED } from './share-cli.js';
import { keyFor, shareTarget } from './workspaces.js';
import {
  dismiss,
  experts,
  handbooksOf,
  resolveConflict,
  teamNeeds,
  teamView,
  teamWideNeeds,
  useSuggestion,
  weeklyDigest,
} from './views.js';

type Handler = (body: Record<string, unknown>) => unknown;
/** What the team plugin needs from the background service. */
export interface TeamHost {
  memory: Memory;
  routes: Map<string, Handler>;
  state: string;
  config: string;
  log: (line: string) => void;
  emit: (event: string, data: Record<string, unknown>) => void;
  addAlive: (check: () => boolean) => void;
  on: (listener: (event: DaemonEvent) => void) => void;
  /** Run `start` once this daemon leads the memory (absent: at once). */
  lead?: (start: () => void) => void;
  /** The folder of the copies that MyPi makes of repositories: what changes in one is no work in the project (0.36). */
  copies?: string;
  /**
   * Hear of each check the snapshot step records (0.33): whose it is, where, and whether the code
   * it saw was kept. After "always", each schedules a refresh of that work's evidence.
   */
  /** How the evidence refresh waits (tests make it short). */
  evidence?: EvidenceOptions;
  onChecks?: (
    listener: (
      checks: { session: string; cwd: string | null; branch: string | null; seen: boolean }[],
    ) => void,
  ) => void;
}
const id = (b: Record<string, unknown>) => {
  const value = Number(String(b.id ?? '').replace(/^m:/, ''));
  if (!Number.isInteger(value) || value <= 0) throw new UserError('Give a note number, like 42.');
  return value;
};
const cwd = (b: Record<string, unknown>) => {
  if (typeof b.cwd !== 'string' || !b.cwd) throw new UserError('Missing "cwd".');
  return b.cwd;
};

/** Team routes on the background service, and the sync loop. */
export async function teamPlugin(host: TeamHost) {
  const { memory, routes } = host;
  const sync = new TeamSync({
    memory,
    state: host.state,
    config: host.config,
    publishMinutes: () =>
      Number((memory.settings() as { teamPublishDelay?: number }).teamPublishDelay ?? 10),
    log: host.log,
    emit: (event, data) => host.emit(event, data as Record<string, unknown>),
  });
  // Stay up while notes wait to be shared, so closing Pi doesn't strand them.
  host.addAlive(() => sync.state === 'ok' && sync.pending().count > 0);
  // Threads with teammates (0.35), and Your MyPi: your page, its switch for each team and your rules.
  // They are there before the first sync, which brings the threads and tells the server the switch.
  const threads = threadRoutes(host, sync);
  sync.threads = threads;
  agentRoutes(host, sync, () => threads.publish());
  // A team's board (0.36): its goals, and what this computer says of those its person took.
  const board = goalRoutes(host, sync);
  sync.goals = board.goals;
  // The heads-up (0.36): names of files, for who said yes. The board shows those that two people change.
  sync.files = board.part.files = fileRoutes(host, sync, board.goals);
  // Evidence on pull requests (0.33): its routes, and the refresh after "always".
  const evidence = evidencePlugin(host, sync, host.evidence);
  const begin = () =>
    sync
      .start()
      .then(() => sync.ready)
      // The server may have marked cards partial while this computer was off.
      .then(() => void evidence.start().catch(() => {}))
      .catch((error: unknown) => host.log(`team: ${String(error)}`));
  if (host.lead) host.lead(() => void begin());
  else await begin();
  const api = () => {
    if (!sync.api)
      throw new UserError(
        sync.state === 'signed-out'
          ? 'You are signed out of the team.'
          : 'This memory is not in a team.',
        sync.state === 'signed-out'
          ? 'Run `mypi team login`.'
          : 'Join one with `mypi team join LINK`.',
      );
    return sync.api;
  };
  const research = teamResearch(host, sync);
  // Topic changes go about 10 seconds after notes are regrouped (and after every sync).
  watchTopics(host, sync);
  const every = cloudRoutes(host, sync, research.backfill);
  /** Your notes in a project and whether each would be shared. */
  const listOf = (project: string) => {
    const notes = memory.items
      .list({ project, kind: 'project', limit: 10_000 })
      .filter((n) => !n.author);
    const groups: Record<
      'shared' | 'private' | 'blocked',
      { id: number; text: string; why?: string }[]
    > = {
      shared: [],
      private: [],
      blocked: [],
    };
    for (const note of notes) {
      const d = sync.mayGo(note, sync.standing(note));
      const group = d.share === 'shared' ? 'shared' : d.share === 'blocked' ? 'blocked' : 'private';
      groups[group].push({ id: note.id, text: note.text, ...(d.why ? { why: d.why } : {}) });
    }
    return { notes, groups };
  };
  const preview = (folder: string) => {
    const identity = memory.project(folder);
    if (!identity.key && !identity.id.startsWith('path:'))
      throw new UserError(
        `${identity.name} has nothing that identifies it on another computer yet.`,
        'Make a first commit, or add a git remote, then share it.',
      );
    return { identity, ...listOf(identity.id) };
  };
  /**
   * What was shown is what goes (0.35.7). The answer with a list has its `print`, and the call that shares names it.
   * Without one (`mypi` from before) the list shown last for that project counts.
   */
  const lists = new Map<string, ReadonlySet<string>>();
  /** A note on such a list: with the words it had there. */
  const lineOf = ({ id, text }: Pick<MemoryItem, 'id' | 'text'>) => `${id} ${text}`;
  const lines = (groups: { shared: { id: number; text: string }[] }) => groups.shared.map(lineOf);
  const show = (project: string, groups: { shared: { id: number; text: string }[] }) => {
    const shown = lines(groups);
    const print = sha256(JSON.stringify([project, shown]));
    for (const key of [print, project]) {
      lists.delete(key);
      lists.set(key, new Set(shown));
    }
    while (lists.size > 40) lists.delete(lists.keys().next().value!);
    return print;
  };
  /** Each note that would go by now is one of those that were read. Else nothing goes. Returns the list. */
  const asShown = (project: string, print: unknown): ReadonlySet<string> => {
    const shown = lists.get(typeof print === 'string' ? print : project);
    const now = lines(listOf(project).groups);
    if (!shown && typeof print !== 'string') return new Set(now);
    if (!shown || now.some((line) => !shown.has(line)))
      throw new UserError(
        'There are other notes to share by now than on that list.',
        'Run `mypi team share` again, and read the new one.',
        LIST_CHANGED,
      );
    return shown;
  };
  /** "team api · 2 to share in 7 min" for the Pi status line, in team projects only. */
  const line = (folder: unknown) => {
    if (typeof folder !== 'string' || !sync.link) return undefined;
    const team = sync.teamOf(memory.project(folder).id);
    if (!team) return undefined;
    const label = team.personal ? 'synced' : `team ${String(team.name)}`;
    if (sync.state === 'update-required') return `${label} (needs a newer MyPi: mypi upgrade)`;
    if (sync.state !== 'ok') return `${label} (${sync.state})`;
    const { n, due } = memory.db
      .prepare('SELECT COUNT(*) AS n, MIN(due) AS due FROM team_outbox WHERE team = ?')
      .get(String(team.id)) as { n: number; due: number | null };
    const minutes = due ? Math.ceil((due - Date.now()) / 60_000) : 0;
    return `${label}${n ? ` · ${n} to ${team.personal ? 'sync' : 'share'}${minutes > 1 ? ` in ${minutes} min` : ''}` : ''}`;
  };
  /**
   * At the start of a session: what now syncs (once after the upgrade), a folder's question, or
   * "MyPi 0.16.1 is available" (at most once a day).
   */
  const notice = (folder?: unknown) => {
    const told = every.notice();
    if (told) return told;
    if (typeof folder === 'string') {
      const root = memory.project(folder).root;
      const question = pendingLinks(memory).find((q) => q.folder === root);
      if (question)
        return `Is this folder the same as ${question.name} from your other computer? Answer in a terminal here: mypi cloud link (yes) or mypi cloud link --not.`;
    }
    const newer = sync.newerRelease();
    const today = new Date().toISOString().slice(0, 10);
    if (!newer || getMeta<string>(memory.db, 'upgrade.notice') === today) return undefined;
    setMeta(memory.db, 'upgrade.notice', today);
    return upgradeNotice(newer);
  };
  for (const path of ['/session/start', '/recall']) {
    const inner = routes.get(path);
    if (inner)
      routes.set(path, async (b) => {
        const reply = (await inner(b)) as Record<string, unknown>;
        const team = line(b.cwd);
        const told = path === '/session/start' ? notice(b.cwd) : undefined;
        return { ...reply, ...(team ? { team } : {}), ...(told ? { notice: told } : {}) };
      });
  }
  /** A note of yours in a team's project that stays with you because it looks personal. */
  const staysPersonal = (item: MemoryItem) => {
    const team = item.kind === 'project' && !item.author ? sync.teamOf(item.project) : null;
    if (!team || team.personal || item.share === 'shared') return false;
    return item.share !== 'blocked' && looksPersonal(item, sync.names());
  };
  /** A note that waits to go to a team, and is new there. */
  const goesToTeam = (id: number) => {
    const item = memory.items.get(id);
    const team = item?.kind === 'project' && !item.author ? sync.teamOf(item.project) : null;
    return !!team && !team.personal && item?.share === 'pending';
  };
  /** A note of yours in a team's project that waits for you to share it. */
  const waitsForThem = (id: number) => {
    const item = memory.items.get(id);
    const team = item?.kind === 'project' && !item.author ? sync.teamOf(item.project) : null;
    return !!team && !team.personal && item?.share === 'local';
  };
  // A save says when the team will not get the note (0.35), also the save of a corrected one.
  for (const path of ['/memory/save', '/memory/edit']) {
    const inner = routes.get(path);
    if (inner)
      routes.set(path, async (b) => {
        const saved = (await inner(b)) as MemoryItem & { note?: string };
        if (staysPersonal(saved)) return { ...saved, looksPersonal: true };
        // An agent hears that no team has it yet: it would tell its person that it is shared (0.35.7).
        const byAgent =
          typeof b.agent === 'string' || !['user', undefined].includes(b.source as string);
        if (byAgent && !saved.note && waitsForThem(saved.id))
          return { ...saved, note: waitsNote() };
        // A new note of a team's project: when the team has it.
        const waits =
          path === '/memory/save' && goesToTeam(saved.id) && sync.options.publishMinutes();
        return waits ? { ...saved, teamIn: waits } : saved;
      });
  }
  // A list says where a waiting note goes, and when (0.35.1): "sharing soon" of a note that no team gets
  // alarmed the person who read it.
  {
    const inner = routes.get('/memory/list');
    const waits = memory.db.prepare(
      `SELECT o.due, p.name, p.personal, p.workspace FROM team_outbox o
       JOIN team_projects p ON p.id = o.team WHERE o.kind = 'note' AND o.uid = ?`,
    );
    const goes = (item: MemoryItem): ListedNote => {
      if (item.share !== 'pending' || !item.uid) return item;
      const row = waits.get(item.uid) as Row | undefined;
      if (!row || row.personal) return { ...item, goes: null };
      const team = sync.workspaces.find((w) => w.id === String(row.workspace));
      return { ...item, goes: { to: team?.name ?? String(row.name), at: Number(row.due) } };
    };
    if (inner)
      routes.set('/memory/list', async (b) => {
        const list = await inner(b);
        return Array.isArray(list) ? (list as MemoryItem[]).map(goes) : list;
      });
  }
  /** Your notes that stay with you though their project is a team's: how many, and the newest. */
  const personal = () => {
    const notes = sync
      .allProjects()
      .filter((p) => !p.personal)
      .flatMap(({ project }) => memory.items.list({ project, kind: 'project', limit: 10_000 }))
      .filter(staysPersonal)
      .sort((a, b) => b.id - a.id);
    return {
      count: notes.length,
      notes: notes.slice(0, 3).map(({ id, text }) => ({ id, text })),
    };
  };
  /** Your notes in teams' projects that wait for `mypi team share` (0.35.7): how many, in which projects. */
  const unshared = () => {
    const found = sync
      .projects()
      .filter((p) => !p.personal)
      .map(({ name, project }) => ({
        name,
        count: memory.items
          .list({ project, kind: 'project', limit: 10_000 })
          .filter((n) => !n.author && n.share === 'local' && !staysPersonal(n)).length,
      }))
      .filter(({ count }) => count);
    return { count: found.reduce((sum, p) => sum + p.count, 0), projects: found };
  };
  // `personal` (0.35, optional): those notes, so nobody waits for a teammate to miss one.
  routes.set('/team/status', () => ({
    ...sync.status(),
    personal: personal(),
    unshared: unshared(),
    onceKept: sync.onceKept(),
  }));
  routes.set('/team/reload', async () => {
    await sync.reload();
    await sync.ready;
    return sync.status();
  });
  routes.set('/team/sync', async () => {
    await sync.sync();
    return sync.status();
  });
  routes.set('/team/share/preview', async (b) => {
    const { identity, groups } = preview(cwd(b));
    const team = sync.teamOf(identity.id);
    return {
      project: { name: identity.name, remote: identity.remote },
      team,
      groups,
      print: show(identity.id, groups),
      // Results of runs in your private workspace (0.35): they stay with you.
      runs: team?.personal ? runsToLeave(sync, String(team.id)).length : 0,
      // The team it goes to (0.35.1, optional).
      ...(await shareTarget(sync, team, b.team)),
    };
  });
  /**
   * You read them on the list (`read`) and said yes: what the server does not have of them goes now, each with the words
   * it had there. One that came up since, or has other words by now, was on no list: it waits, or goes as it would have.
   */
  const goAlong = async (team: string, notes: MemoryItem[], read: ReadonlySet<string>) => {
    for (const note of notes) {
      const listed = read.has(lineOf(note));
      if (listed && !sync.noteStands(note.uid!)) memory.items.noted('listed', note.id);
      // The list also said what stays with you: that is looked at as it is built (`TeamSync.buildOp`).
      const stays = note.share === 'local' && sync.mayGo(note).share !== 'shared';
      if (stays || (listed && ['local', 'pending'].includes(note.share ?? 'local'))) {
        memory.items.mark(note.id, 'pending');
        sync.queue('note', note.uid!, team, 0);
        // Its time to be kept back is over (0.35.1).
        sync.goesNow(note.uid!);
      }
    }
    await sync.push();
  };
  const synced = (local: unknown) =>
    memory.db.prepare('SELECT * FROM team_projects WHERE project = ?').get(String(local)) as
      | { id: string; personal: number; workspace: string | null }
      | undefined;
  /** What merging two projects that sync gives to others (0.35.7): the team that has one, and your notes for it. */
  routes.set('/team/merge/preview', (b) => {
    const into = synced(b.into);
    if (!into || into.personal) return { team: null };
    const { groups } = listOf(String(b.from));
    const team = sync.workspaces.find((w) => w.id === into.workspace)?.name ?? 'the team';
    return { team, groups, print: show(String(b.from), groups) };
  });
  /**
   * Merge two projects that both sync (0.25; the Memories page): the server merges them, then every
   * computer of yours does. Not undoable, so the page asks first. Into a team's project only with the list that was
   * read (0.35.7).
   */
  routes.set('/team/merge', async (b) => {
    const from = synced(b.from);
    const into = synced(b.into);
    if (!from || !into) throw new UserError('Both projects must sync to merge them this way.');
    if (!into.personal && typeof b.print !== 'string')
      throw new UserError(
        'That would share your notes with the team.',
        'Look at which ones first: open the projects page again.',
      );
    let read: ReadonlySet<string> = new Set();
    const check = () => {
      if (!into.personal) read = asShown(String(b.from), b.print);
    };
    await mergeIntoProject(sync, from.id, into.id, check).catch((error: unknown) => {
      throw error instanceof TeamError && [404, 409].includes(error.status)
        ? new UserError(error.message)
        : error;
    });
    // Some of them had not reached the server yet. They go to the team now, as the others did with the project.
    const { notes } = listOf(String(b.into));
    const listed = notes.filter((n) => read.has(lineOf(n)));
    if (listed.length) await goAlong(into.id, listed, read);
    host.emit('memory.changed', { op: 'project' });
    return { text: 'Merged them, here and on your server.' };
  });
  /** Make this repository a team project (or join it if you are a member) and share earlier notes. */
  routes.set('/team/share', async (b) => {
    const { identity } = preview(cwd(b));
    const team = typeof b.team === 'string' && b.team ? b.team : undefined;
    const mine = sync.teamOf(identity.id);
    let read = asShown(identity.id, b.print);
    const check = () => {
      read = asShown(identity.id, b.print);
    };
    const refused = (error: unknown) => {
      throw error instanceof TeamError && [404, 409].includes(error.status)
        ? new UserError(error.message)
        : error;
    };
    // A project in your private workspace moves into the team; anything else is created there.
    const known = mine ? null : keyFor(sync, identity);
    const info =
      team && mine?.personal
        ? await moveToTeam(sync, String(mine.id), team, check).catch(refused)
        : await api()
            .post<TeamProjectInfo>('projects', {
              name: identity.name,
              remote: mine ? String(mine.remote) : known?.key,
              ...(team ? { team } : {}),
            })
            .catch(refused);
    await sync.join(info!);
    const { notes, groups } = preview(cwd(b));
    await goAlong(info!.id, notes, read);
    host.emit('team.changed', {});
    return { project: info, groups };
  });
  const change = (op: string, patch: Partial<MemoryItem>) => (b: Record<string, unknown>) => {
    const item = memory.items.update(id(b), patch, op, 'user');
    host.emit('memory.changed', { op, id: item.id });
    return item;
  };
  /** A person's own act: only these keep a note from the team, or share one that is kept. */
  const keep = (op: string, how: () => Kept) => (b: Record<string, unknown>) => {
    const item = memory.items.keep(id(b), how());
    host.emit('memory.changed', { op, id: item.id });
    return item;
  };
  const notAboutYou = (item: MemoryItem) => {
    if (item.kind !== 'project')
      throw new UserError(`[m:${item.id}] is about you; notes about you are never shared.`);
    return item;
  };
  // Kept private: to your own computers where the server has your `me:` project, else this one.
  routes.set(
    '/memory/private',
    keep('private', () => (sync.features.has('me') ? 'me' : 'here')),
  );
  routes.set(
    '/memory/here',
    keep('here', () => 'here'),
  );
  routes.set('/memory/share', (b) => {
    notAboutYou(memory.items.require(id(b)));
    const item = keep('share', () => null)(b);
    // Whether there is a team to share it with (0.35.7): without one it is on the list when the project is shared.
    const place = sync.teamOf(item.project);
    return { ...item, team: !!place && !place.personal };
  });
  /**
   * The handbook of a team: the one named, else the team of this project, else your only one. A
   * guest invited to one project of a team is not in the team, but reads its handbook all the same.
   */
  const handbookOf = (b: Record<string, unknown>) => {
    const named = typeof b.team === 'string' && b.team ? b.team : null;
    const teams = sync.workspaces.filter((w) => !w.personal);
    const books = sync.handbookProjects();
    const nameOf = (id: string) =>
      teams.find((w) => w.id === id)?.name ??
      books.find((h) => h.workspace === id)?.name.replace(/ handbook$/, '') ??
      'Your team';
    let id: string | undefined;
    if (named)
      id =
        teams.find((w) => w.slug === named || w.id === named)?.id ??
        books.find((h) => h.workspace === named)?.workspace ??
        undefined;
    if (named && !id) throw new UserError(`You are not in a team called ${named}.`);
    if (!id && typeof b.cwd === 'string' && b.cwd) {
      const row = sync.teamOf(memory.project(b.cwd).id);
      if (row && !row.personal && row.workspace) id = String(row.workspace);
    }
    const known = [
      ...new Set([...teams.map((w) => w.id), ...books.map((h) => String(h.workspace))]),
    ];
    if (!id && known.length === 1) id = known[0];
    if (!id)
      throw new UserError(
        known.length ? 'Which team? Add --team NAME.' : 'You are not in a team yet.',
        known.length
          ? `Your teams: ${teams.map((w) => w.slug).join(', ') || 'see mypi team status'}.`
          : 'Create one with `mypi team create NAME`.',
      );
    const book = books.find((h) => h.workspace === id);
    const workspace = { id, name: nameOf(id), slug: teams.find((w) => w.id === id)?.slug ?? id };
    if (!book)
      throw new UserError(
        `${workspace.name} has no handbook here yet.`,
        'It comes with the next sync, in about 5 minutes. To ask for it now: `mypi daemon restart`.',
      );
    return { workspace, project: book.project };
  };
  // Hand-offs (0.26, ADR 0006): a previewed copy of a session summary for teammates. What was shown is
  // what goes (0.34.2): the preview's answer has its `print`, and sending names it.
  const shown = new Map<string, HandoffDraft>();
  const asked = (b: Record<string, unknown>) => JSON.stringify([cwd(b), b.session, b.to]);
  routes.set('/team/handoff/preview', async (b) => {
    const draft = draftHandoff(sync, memory.project(cwd(b)).id, {
      ...(typeof b.session === 'string' && b.session ? { session: b.session } : {}),
      ...(typeof b.to === 'string' && b.to ? { to: b.to } : {}),
    });
    const print = sha256(JSON.stringify(draft));
    // A `mypi` from before 0.34.2 names no print: it gets what it was shown last for the same question.
    for (const key of [print, asked(b)]) shown.set(key, draft);
    while (shown.size > 40) shown.delete(shown.keys().next().value!);
    return { ...draft, print };
  });
  routes.set('/team/handoff', async (b) => {
    const draft = shown.get(typeof b.print === 'string' ? b.print : asked(b));
    if (!draft)
      throw new UserError(
        'Nothing was sent: look at the summary first.',
        'Run `mypi team handoff` again. It shows what goes, then asks.',
      );
    const uid = await sendHandoff(sync, draft);
    host.emit('team.changed', {});
    return { uid, draft };
  });
  routes.set('/team/handoffs', () => handoffs(sync));
  routes.set('/team/handoff/dismiss', (b) => {
    dismissHandoff(sync, String(b.uid ?? ''));
    host.emit('team.changed', {});
    return { ok: true };
  });
  routes.set('/team/handbook', (b) => {
    const { workspace, project } = handbookOf(b);
    return {
      team: workspace,
      notes: memory.items.list({ project, kind: 'project', limit: 1000 }),
    };
  });
  /** A note for the whole team (`mypi remember --team`); `paths` says where it applies (0.34). */
  routes.set('/team/handbook/add', (b) => {
    const paths = pathsField(b.paths);
    const { workspace, project } = handbookOf(b);
    const item = memory.items.add(
      {
        kind: 'project',
        type: (typeof b.type === 'string' ? b.type : 'convention') as MemoryItem['type'],
        project,
        text: text(b, 'text'),
        source: typeof b.source === 'string' ? b.source : 'user',
        confidence: 0.9,
        ...(paths ? { paths } : {}),
      },
      'user',
    );
    host.emit('memory.changed', { op: 'add', id: item.id });
    return { item, team: workspace, ...(staysPersonal(item) ? { looksPersonal: true } : {}) };
  });
  /** Move a note to its team's handbook: the handbook's copy replaces it. */
  routes.set('/memory/team-wide', (b) => {
    const item = notAboutYou(memory.items.require(id(b)));
    const { workspace, project } = handbookOf({
      ...b,
      ...(item.project && !b.team
        ? { cwd: undefined, team: teamOfProject(item.project) ?? undefined }
        : {}),
    });
    // One change, so that one undo takes all of it back.
    const batch = newBatch('team-wide');
    const copy = memory.items.add(
      {
        kind: 'project',
        type: item.type,
        project,
        text: item.text,
        source: 'user',
        confidence: item.confidence,
        // It applies where it did (0.34).
        paths: item.paths ?? null,
      },
      'user',
      batch,
    );
    if (!item.author)
      memory.items.update(
        item.id,
        { status: 'superseded', supersededBy: copy.id },
        'team-wide',
        'user',
        batch,
      );
    host.emit('memory.changed', { op: 'team-wide', id: copy.id });
    return { item: copy, team: workspace };
  });
  const teamOfProject = (project: string) => {
    const row = sync.teamOf(project);
    return row && !row.personal ? String(row.workspace) : null;
  };
  routes.set('/memory/ok', (b) => {
    const item = memory.items.require(id(b));
    if (!item.author || !item.held) throw new UserError(`[m:${item.id}] is not waiting for an OK.`);
    return change('ok', { held: false })(b);
  });
  routes.set('/memory/wrong', change('wrong', { status: 'retired' }));
  // "Useful" and "not useful" on a team note are votes everyone's recall counts.
  const feedback = routes.get('/memory/feedback');
  routes.set('/memory/feedback', async (b) => {
    const item = (await feedback!(b)) as MemoryItem;
    sync.vote(item, b.helpful === true ? 1 : -1);
    return item;
  });
  const text = (b: Record<string, unknown>, key: string) => {
    if (typeof b[key] !== 'string' || !b[key]) throw new UserError(`Missing "${key}".`);
    return b[key];
  };
  // `needs: true` (0.28, Today): only what needs you, from what is here, without asking the server.
  // From 0.29 that has the notes that may belong in a team's handbook too. `handbooks: true`
  // (0.29, Knowledge): only the teams' handbooks, from what is here. An older service answers
  // both with everything, which has them too.
  routes.set('/team/view', async (b) =>
    b.needs === true
      ? {
          status: sync.status(),
          needs: sync.link
            ? { ...teamNeeds(sync, memory), teamWide: teamWideNeeds(sync, memory) }
            : null,
        }
      : b.handbooks === true
        ? { status: sync.status(), handbooks: sync.link ? handbooksOf(sync, memory) : [] }
        : { ...(await teamView(sync, memory)), runs: research.runs().slice(0, 20) },
  );
  routes.set('/team/invite', (b) =>
    api().post(`projects/${text(b, 'project')}/invites`, {
      role: b.owner === true ? 'owner' : 'member',
      days: Number(b.days ?? 3),
    }),
  );
  routes.set('/team/conflict', async (b) => {
    await resolveConflict(sync, memory, text(b, 'uid'), text(b, 'choice'));
    return { ok: true };
  });
  routes.set('/team/suggestion', (b) => {
    useSuggestion(sync, memory, text(b, 'uid'), b.apply === true);
    return { ok: true };
  });
  // `paths` (0.34, optional): who knows the area of these files, by name, in `project` (a local
  // id) and its handbook when given. Then `query` may be left out.
  routes.set('/team/experts', (b) => {
    if (b.paths === undefined || b.paths === null) return experts(sync, memory, text(b, 'query'));
    if (!Array.isArray(b.paths) || b.paths.some((p) => typeof p !== 'string'))
      throw new UserError('Give "paths" as a list of file paths.', undefined, 'BAD_REQUEST');
    const project = typeof b.project === 'string' && b.project ? b.project : null;
    return experts(sync, memory, '', { paths: b.paths as string[], project });
  });
  // The weekly digest goes out once on the chosen day after the summary hour.
  routes.set('/team/digest', () => {
    const joined = sync
      .projects()
      .some((p) => !p.personal && Date.now() - p.joined < 14 * 86_400_000);
    return { text: sync.link ? weeklyDigest(sync, memory) : null, newMember: joined };
  });
  const digestTimer = setInterval(() => {
    const s = memory.settings() as { teamDigestDay?: number; summaryHour?: number };
    const now = new Date();
    const day = s.teamDigestDay ?? 1;
    const today = now.toISOString().slice(0, 10);
    if (!sync.link || !day || (now.getDay() || 7) !== day || now.getHours() < (s.summaryHour ?? 8))
      return;
    if (getMeta<string>(memory.db, 'team.digestDay') === today) return;
    setMeta(memory.db, 'team.digestDay', today);
    const message = weeklyDigest(sync, memory);
    if (message) host.emit('team.digest', { message });
  }, 30 * 60_000);
  digestTimer.unref();
  routes.set('/team/dismiss', (b) => {
    dismiss(memory, text(b, 'uid'));
    return { ok: true };
  });
  // Beside what the server knows: whether teammates can get an answer from your MyPi; null in no team (0.35.1).
  const progress = progressRoute(sync);
  routes.set('/team/progress', async (b) => {
    const known = await progress(b);
    return known && { ...known, asked: knownTeams(sync).length ? anySharedNote(sync) : null };
  });
  // Asked a moment after it started, this service said "You are not signed in" to people who are (0.35.1). What
  // depends on the sign-in waits until it was read. `/evidence/pending` is asked from inside, and at once.
  for (const [path, route] of [...routes])
    if (/^\/(team|threads|cloud)\/|^\/evidence\/(?!pending$)/.test(path))
      routes.set(path, (b) =>
        sync.signInKnown ? route(b) : sync.signInRead().then(() => route(b)),
      );
  return sync;
}
