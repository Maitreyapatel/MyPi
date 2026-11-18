// Sessions from anywhere (0.18): the Pi coding sessions on this computer, live and recent, for the
// local page and paired browsers. Live ones come from their channels (live.ts); recent ones from
// the memory's own index of session files. Nothing here keeps a session's text.
import {
  plainText,
  SESSION_LIMITS,
  SESSIONS_VERSION,
  UserError,
  type SessionItem,
  type SessionState,
  type SessionView,
} from '@mypi/shared';
import { LiveRegistry, type LiveSession } from './live.js';
import type { DaemonContext } from './main.js';
import { SessionFiles } from './session-files.js';
import { SessionMetaStore, textHash } from './session-meta.js';
import { SessionWatch } from './watch.js';

type Row = Record<string, unknown>;
/** How many ended sessions the list shows. */
const RECENT = 30;
/** Text that Pi would read as a command typed at the terminal: `/name …` or `!…`. */
const COMMAND_LIKE = /^\s*(?:\/[A-Za-z][\w:.-]*(?:\s|$)|!)/;
/** Alerts for one session come at most this often. */
const ALERT_EVERY = 2 * 60_000;
/** Who sent a call: the browser (remote use stamps it), else the browser at this computer. */
const senderOf = (b: Record<string, unknown>) => {
  const remote = b._remote as { browser?: unknown } | undefined;
  return remote && typeof remote.browser === 'string'
    ? plainText(remote.browser).slice(0, 80)
    : 'the browser on this computer';
};

export function sessionsPlugin(d: DaemonContext) {
  const registry = new LiveRegistry((type, data) => d.events.emit(type, data), d.log);
  d.upgrades.set(LiveRegistry.kind, (channel) => registry.attach(channel));
  const db = d.memory.db;
  const files = new SessionFiles();
  const meta = new SessionMetaStore(d.context.dirs.state);
  /** Messages typed from a browser carry its name in the history. */
  const labelled = (id: string, items: SessionItem[]) =>
    items.map((item) => {
      if (item.kind !== 'user') return item;
      const from = meta.from(id, item.text);
      return from ? { ...item, from } : item;
    });
  const watch = new SessionWatch(
    registry,
    files,
    (id) =>
      ((db.prepare(`SELECT file FROM sessions WHERE id = ?`).get(id) as Row | undefined)?.file as
        | string
        | undefined) ?? null,
    d.context.dirs.sessions,
    labelled,
  );
  d.topics.set('session', watch.provider());
  // Stopping: the sessions move at once (in a hand-over the successor already holds the socket).
  d.onStop(async () => {
    watch.stop();
    registry.stop();
    await meta.flush();
  });
  // Alerts, for sessions where the person asked: it finished, failed, or waits for them. Never
  // while someone watches it, and at most every two minutes; never with any of its text.
  const was = new Map<string, SessionState>();
  registry.onChange((session, ended) => {
    const before = was.get(session.id);
    if (ended) return void was.delete(session.id);
    was.set(session.id, session.state);
    if (before === session.state || !meta.get(session.id)?.notify || watch.watching(session.id))
      return;
    const kind =
      session.state === 'failed'
        ? 'failed'
        : session.state === 'waiting'
          ? 'waiting'
          : session.state === 'idle' && (before === 'thinking' || before === 'tool')
            ? 'done'
            : null;
    if (!kind) return;
    const last = meta.get(session.id)?.alerted ?? 0;
    if (kind !== 'waiting' && Date.now() - last < ALERT_EVERY) return;
    meta.update(session.id, (m) => void (m.alerted = Date.now()));
    d.events.emit('sessions.alert', {
      session: session.id,
      kind,
      project: projectOf(session.cwd)?.name ?? '',
      ...(kind === 'waiting' && session.waiting ? { waiting: session.waiting.kind } : {}),
    });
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
    approvals: meta.get(s.id)?.approvals === true,
    notify: meta.get(s.id)?.notify === true,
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
      notify: meta.get(String(row.id))?.notify === true,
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
    return { view, ...page, items: labelled(id, page.items) };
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
  const liveArg = (b: Record<string, unknown>) => {
    const { id } = sessionArg(b);
    const live = registry.get(id);
    if (!live) throw new UserError('That session is not running.', undefined, 'NOT_FOUND');
    return live;
  };
  const answer = (reply: Record<string, unknown>) => {
    if (reply.ok !== true)
      throw new UserError(
        plainText(String(reply.error ?? 'The session could not do that.')).slice(0, 300),
      );
    return reply;
  };
  const sent = new Map<string, number[]>();
  // A message typed from a browser: the session's own MyPi extension delivers it, as if typed.
  d.routes.set('/sessions/send', async (b) => {
    const live = liveArg(b);
    const text = plainText(String(b.text ?? '')).trim();
    const clientId = typeof b.clientId === 'string' ? b.clientId : '';
    if (!/^[\w-]{8,64}$/.test(clientId))
      throw new UserError('That message has no id.', undefined, 'BAD_REQUEST');
    if (!text) throw new UserError('Type something to send.');
    if (Buffer.byteLength(text) > SESSION_LIMITS.text)
      throw new UserError('That message is too long.', 'Send it in parts.', 'TOO_LARGE');
    if (COMMAND_LIKE.test(text) && b.asText !== true)
      throw new UserError(
        'That looks like a terminal command. Commands only run when typed at the terminal.',
        'To send it to the agent as words, choose "Send as text".',
        'COMMAND',
      );
    if (text.includes('[REDACTED'))
      throw new UserError('That text holds a masked secret. Remove the mask first.');
    const recent = (sent.get(live.id) ?? []).filter((at) => Date.now() - at < 60_000);
    if (recent.length >= SESSION_LIMITS.sendsPerMinute)
      throw new UserError('That is a lot of messages at once. Wait a moment.');
    sent.set(live.id, [...recent, Date.now()]);
    const from = senderOf(b);
    meta.update(live.id, (m) => {
      m.inputs = [...(m.inputs ?? []), { hash: textHash(text), from, at: Date.now() }];
    });
    const reply = answer(
      await registry.request(live.id, {
        type: 'input',
        clientId,
        text,
        deliverAs: b.deliverAs === 'steer' ? 'steer' : 'followUp',
        from,
      }),
    );
    return { disposition: String(reply.disposition ?? 'queued') };
  });
  // Stop what the session is doing now (a kill switch, so it is a change, not a run).
  d.routes.set('/sessions/stop', async (b) => {
    const live = liveArg(b);
    answer(await registry.request(live.id, { type: 'abort', from: senderOf(b) }, 10_000));
    return { stopped: true };
  });
  d.routes.set('/sessions/notify', (b) => {
    const { id } = sessionArg(b);
    meta.update(id, (m) => void (m.notify = b.on === true));
    return { notify: b.on === true };
  });
  // Ask before commands and file changes (answered in the browser, or at the terminal).
  d.routes.set('/sessions/approvals', async (b) => {
    const live = liveArg(b);
    const on = b.on === true;
    answer(await registry.request(live.id, { type: 'approvals', on, from: senderOf(b) }));
    meta.update(live.id, (m) => void (m.approvals = on));
    return { approvals: on };
  });
  d.routes.set('/sessions/approve', async (b) => {
    const live = liveArg(b);
    answer(
      await registry.request(live.id, {
        type: 'approve',
        approval: String(b.approval ?? ''),
        allow: b.allow === true,
        hash: String(b.hash ?? ''),
        from: senderOf(b),
      }),
    );
    return { done: true };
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
