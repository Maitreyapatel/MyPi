// Sessions from anywhere (0.18): the Pi coding sessions on this computer, live and recent, for the
// local page and paired browsers. Live ones come from their channels (live.ts); recent ones from
// the memory's own index of session files. Nothing here keeps a session's text.
import { SESSION_LIMITS, SESSIONS_VERSION, UserError, type SessionView } from '@mypi/shared';
import { LiveRegistry, type LiveSession } from './live.js';
import type { DaemonContext } from './main.js';
import { SessionFiles } from './session-files.js';
import { SessionWatch } from './watch.js';

type Row = Record<string, unknown>;
/** How many ended sessions the list shows. */
const RECENT = 30;

export function sessionsPlugin(d: DaemonContext) {
  const registry = new LiveRegistry((type, data) => d.events.emit(type, data), d.log);
  d.upgrades.set(LiveRegistry.kind, (channel) => registry.attach(channel));
  const db = d.memory.db;
  const files = new SessionFiles();
  const watch = new SessionWatch(
    registry,
    files,
    (id) =>
      ((db.prepare(`SELECT file FROM sessions WHERE id = ?`).get(id) as Row | undefined)?.file as
        | string
        | undefined) ?? null,
    d.context.dirs.sessions,
  );
  d.topics.set('session', watch.provider());
  // Stopping: the sessions move at once (in a hand-over the successor already holds the socket).
  d.onStop(async () => {
    watch.stop();
    registry.stop();
  });
  /** The project a folder belongs to, as this memory knows it (read only). */
  const projectOf = (cwd: string | null) => {
    if (!cwd) return null;
    const row = db
      .prepare(
        `SELECT name, root FROM projects WHERE root IS NOT NULL AND (? = root OR ? LIKE root || '/%')
         ORDER BY length(root) DESC LIMIT 1`,
      )
      .get(cwd, cwd) as Row | undefined;
    return row ? { name: String(row.name), root: (row.root as string | null) ?? null } : null;
  };
  /** A session's title: the first thing the person said in it, else a placeholder. */
  const titleOf = (id: string) => {
    const row = db
      .prepare(`SELECT text FROM archive WHERE session = ? AND role = 'user' ORDER BY at LIMIT 1`)
      .get(id) as Row | undefined;
    const first = String(row?.text ?? '')
      .replace(/<mypi-context>[\s\S]*?<\/mypi-context>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return first ? (first.length > 80 ? `${first.slice(0, 79)}…` : first) : 'New session';
  };
  const liveView = (s: LiveSession): SessionView => ({
    v: SESSIONS_VERSION,
    id: s.id,
    title: titleOf(s.id),
    project: projectOf(s.cwd),
    cwd: s.cwd,
    live: true,
    state: s.state,
    ...(s.tool ? { tool: s.tool } : {}),
    ...(s.waiting ? { waiting: s.waiting } : {}),
    via: s.via,
    mode: s.mode,
    ...(s.model ? { model: s.model } : {}),
    started: s.started,
    activity: s.activity,
    approvals: false,
    notify: false,
    queued: s.queued,
    ...(s.others.size ? { alsoOpen: true } : {}),
    canContinue: false,
  });
  const recentView = (row: Row): SessionView => {
    const cwd = (row.cwd as string | null) ?? null;
    return {
      v: SESSIONS_VERSION,
      id: String(row.id),
      title: titleOf(String(row.id)),
      project: projectOf(cwd),
      cwd,
      live: false,
      state: 'ended',
      via: 'other',
      started: Number(row.started ?? 0),
      activity: Number(row.last_activity ?? row.started ?? 0),
      approvals: false,
      notify: false,
      queued: 0,
      canContinue: false,
    };
  };
  /** A session's view, live or not (null: no such session). */
  const viewOf = (id: string): SessionView | null => {
    const live = registry.get(id);
    if (live) return liveView(live);
    const row = db
      .prepare(
        `SELECT id, cwd, started, last_activity FROM sessions WHERE id = ? AND forgotten = 0`,
      )
      .get(id) as Row | undefined;
    return row ? recentView(row) : null;
  };
  const sessionArg = (b: Record<string, unknown>) => {
    const id = typeof b.session === 'string' ? b.session : '';
    const view = id ? viewOf(id) : null;
    if (!view) throw new UserError('No such session on this computer.', undefined, 'NOT_FOUND');
    return { id, view };
  };
  // A page of a session's history, newest last (`before`: an entry id, for older pages).
  d.routes.set('/sessions/get', (b) => {
    const { id, view } = sessionArg(b);
    const file = watch.file(id);
    const limit = Math.max(
      1,
      Math.min(SESSION_LIMITS.page, Number(b.limit) || SESSION_LIMITS.page),
    );
    const page = file
      ? files.history(file, typeof b.before === 'string' ? b.before : undefined, limit)
      : { items: [], leaf: null, more: false };
    return { view, ...page };
  });
  // A tool's whole output, a part at a time (`offset`: from the last part's `next`).
  d.routes.set('/sessions/output', (b) => {
    const { id } = sessionArg(b);
    const file = watch.file(id);
    const part =
      file && typeof b.entry === 'string'
        ? files.output(file, b.entry, Math.max(0, Number(b.offset) || 0), SESSION_LIMITS.outputPart)
        : null;
    if (!part) throw new UserError('That output is not in this session.', undefined, 'NOT_FOUND');
    return part;
  });
  d.routes.set('/sessions/list', () => {
    const live = registry.list();
    const ids = new Set(live.map((s) => s.id));
    const recent = (
      db
        .prepare(
          `SELECT id, cwd, started, last_activity FROM sessions
           WHERE agent = 'pi' AND forgotten = 0 ORDER BY coalesce(last_activity, started) DESC LIMIT ?`,
        )
        .all(RECENT + ids.size) as Row[]
    )
      .filter((row) => !ids.has(String(row.id)))
      .slice(0, RECENT);
    return {
      v: SESSIONS_VERSION,
      // Waiting for the person first, then by last activity.
      live: live
        .map(liveView)
        .sort((a, b) => Number(!!b.waiting) - Number(!!a.waiting) || b.activity - a.activity),
      recent: recent.map(recentView),
      limits: SESSION_LIMITS,
    };
  });
  return registry;
}
