import { getMeta, setMeta, type Memory } from '@mypi/memory';
import { UserError, type DaemonEvent, type MemoryItem, type TeamProjectInfo } from '@mypi/shared';
import { TeamError } from './api.js';
import { cloudRoutes, moveToTeam, upgradeNotice } from './cloud.js';
import { progressRoute } from './progress.js';
import { shareCheck } from './guard.js';
import { TeamSync } from './sync.js';
import { teamResearch } from './runs.js';
import {
  dismiss,
  experts,
  resolveConflict,
  teamView,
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
  const begin = () => sync.start().catch((error: unknown) => host.log(`team: ${String(error)}`));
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
  /** Your notes in this repository and whether each would be shared. */
  const preview = (folder: string) => {
    const identity = memory.project(folder);
    if (!identity.remote)
      throw new UserError(
        'Team projects are matched by their git remote, and this folder has none.',
        'Add one with `git remote add origin URL` first.',
      );
    const notes = memory.items
      .list({ project: identity.id, kind: 'project', limit: 10_000 })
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
      const d = shareCheck(
        { ...note, share: note.share === 'local' ? 'pending' : (note.share ?? 'pending') },
        true,
        sync.names(),
      );
      const group = d.share === 'shared' ? 'shared' : d.share === 'blocked' ? 'blocked' : 'private';
      groups[group].push({ id: note.id, text: note.text, ...(d.why ? { why: d.why } : {}) });
    }
    return { identity, notes, groups };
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
  /** "MyPi 0.16.1 is available", at most once a day, at the start of a session. */
  const notice = () => {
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
        const told = path === '/session/start' ? notice() : undefined;
        return { ...reply, ...(team ? { team } : {}), ...(told ? { notice: told } : {}) };
      });
  }
  routes.set('/team/status', () => sync.status());
  routes.set('/team/reload', async () => {
    await sync.reload();
    await sync.ready;
    return sync.status();
  });
  routes.set('/team/sync', async () => {
    await sync.sync();
    return sync.status();
  });
  routes.set('/team/share/preview', (b) => {
    const { identity, groups } = preview(cwd(b));
    return {
      project: { name: identity.name, remote: identity.remote },
      team: sync.teamOf(identity.id),
      groups,
    };
  });
  /** Make this repository a team project (or join it if you are a member) and share earlier notes. */
  routes.set('/team/share', async (b) => {
    const { identity, notes, groups } = preview(cwd(b));
    const team = typeof b.team === 'string' && b.team ? b.team : undefined;
    const mine = sync.teamOf(identity.id);
    const refused = (error: unknown) => {
      throw error instanceof TeamError && [404, 409].includes(error.status)
        ? new UserError(error.message)
        : error;
    };
    // A repository in your private workspace moves into the team; anything else is created there.
    const info =
      team && mine?.personal
        ? await moveToTeam(sync, String(mine.id), team).catch(refused)
        : await api()
            .post<TeamProjectInfo>('projects', {
              name: identity.name,
              remote: identity.remote,
              ...(team ? { team } : {}),
            })
            .catch(refused);
    sync.addProject(info!);
    const sharing = new Set(groups.shared.map((n) => n.id));
    for (const note of notes)
      if (note.share === 'local' || (note.share === 'pending' && sharing.has(note.id))) {
        memory.db.prepare("UPDATE items SET share = 'pending' WHERE id = ?").run(note.id);
        sync.queue('note', note.uid!, info!.id, 0);
      }
    await sync.push();
    host.emit('team.changed', {});
    return { project: info, groups };
  });
  const change = (op: string, patch: Partial<MemoryItem>) => (b: Record<string, unknown>) => {
    const item = memory.items.update(id(b), patch, op, 'user');
    host.emit('memory.changed', { op, id: item.id });
    return item;
  };
  routes.set('/memory/private', change('private', { share: 'private' }));
  routes.set('/memory/share', (b) => {
    const item = memory.items.require(id(b));
    if (item.kind !== 'project')
      throw new UserError(`[m:${item.id}] is about you; notes about you are never shared.`);
    return change('share', { share: 'shared' })(b);
  });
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
  const research = teamResearch(host, sync);
  routes.set('/team/view', async () => ({
    ...(await teamView(sync, memory)),
    runs: research.runs().slice(0, 20),
  }));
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
  routes.set('/team/experts', (b) => experts(sync, memory, text(b, 'query')));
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
  cloudRoutes(host, sync);
  routes.set('/team/progress', progressRoute(sync));
  return sync;
}
