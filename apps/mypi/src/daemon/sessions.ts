// Sessions from anywhere (0.18): the Pi coding sessions on this computer, live and recent, for the
// local page and paired browsers. Live ones come from their channels (live.ts); recent ones from
// the memory's own index of session files. Nothing here keeps a session's text.
import { agentModel, detect, forgetDetected } from '@mypi/harness';
import { resolveProject } from '@mypi/memory';
import {
  agentHomes,
  agentOf,
  agentSessionId,
  agentOwnId,
  AGENTS,
  isOtherAgent,
  plainText,
  SESSION_LIMITS,
  SESSIONS_VERSION,
  UserError,
  type OtherAgent,
  type SessionAgentChoice,
  type SessionCan,
  type SessionItem,
  type SessionState,
  type SessionView,
} from '@mypi/shared';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, join, sep } from 'node:path';
import { createRuntime, contextDefaultModel, readSettings } from '../models.js';
import { COMMAND } from '../version.js';
import { codingAgents } from './agents.js';
import { SessionHosts } from './hosts.js';
import { LiveRegistry, type LiveSession } from './live.js';
import type { DaemonContext } from './main.js';
import { SessionFiles } from './session-files.js';
import { SessionMetaStore, textHash } from './session-meta.js';
import { TerminalAgents } from './terminal-agents.js';
import { SessionWatch } from './watch.js';

type Row = Record<string, unknown>;
/** How many ended sessions the list shows. */
/** Sessions of the agents MyPi works with. A conversation an import brought (0.40) is found by search, and is no session here. */
const SESSION_AGENTS = "'pi', 'claude-code', 'codex'";
const RECENT = 30;
/** A session a page can only watch (another agent's, in a terminal). */
const WATCH_ONLY: SessionCan = {
  send: false,
  steer: false,
  stop: false,
  approvals: false,
  continue: false,
};
/**
 * A Claude Code or Codex session run from a browser: everything but "Send now" for Claude Code,
 * which takes a message only between turns.
 */
const HOSTED = (agent: OtherAgent): SessionCan => ({
  send: true,
  steer: agent === 'codex',
  stop: true,
  approvals: true,
  continue: false,
});
/** Text that Pi would read as a command typed at the terminal: `/name …` or `!…`. */
const COMMAND_LIKE = /^\s*(?:\/[A-Za-z][\w:.-]*(?:\s|$)|!)/;
/** Alerts for one session come at most this often. */
const ALERT_EVERY = 2 * 60_000;
/** A dashboard session idle this long, with nobody watching, ends (it can be continued). */
const IDLE_END = 2 * 3_600_000;
/** A new session that has not said hello by then did not start. */
const START_WAIT = 60_000;
/** A session file changed this recently may still be open in a terminal. */
const RECENT_FILE = 10 * 60_000;
/** Another agent's session that may still be open in a terminal: continued as a copy. */
const MAYBE_OPEN = 'It may still be open in a terminal.';
const quote = (path: string) => `'${path.replace(/'/g, `'\\''`)}'`;
const alive = (pid: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
/** The first line of a session file: its header (id and folder). */
function header(file: string): { id?: string; cwd?: string } | null {
  try {
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(16 * 1024);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      const line = buffer.subarray(0, read).toString('utf8').split('\n')[0] ?? '';
      const value = JSON.parse(line) as { type?: string; id?: string; cwd?: string };
      return value.type === 'session' ? value : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
/** Who sent a call: the browser (remote use stamps it), else the browser at this computer. */
const senderOf = (b: Record<string, unknown>) => {
  const remote = b._remote as { browser?: unknown } | undefined;
  return remote && typeof remote.browser === 'string'
    ? plainText(remote.browser).slice(0, 80)
    : 'the browser on this computer';
};

export function sessionsPlugin(d: DaemonContext) {
  /** Where an agent's own transcripts are (the memory reads them there to learn). */
  const agentRoot = (agent: OtherAgent) =>
    d.memory.options.agentSessions?.[agent] ?? agentHomes()[agent].sessions;
  /** The only folder a session's file is read from: Pi's, or that agent's own. */
  const folderOf = (id: string) => {
    const agent = agentOf(id);
    return agent && agent !== 'pi' ? agentRoot(agent) : d.context.dirs.sessions;
  };
  const registry = new LiveRegistry((type, data) => d.events.emit(type, data), d.log);
  d.upgrades.set(LiveRegistry.kind, (channel) => registry.attach(channel));
  const hosts = new SessionHosts(d.context, d.log);
  d.upgrades.set(SessionHosts.kind, (channel) => hosts.attach(channel));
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
        | undefined) ??
      meta.get(id)?.file ??
      null,
    folderOf,
    labelled,
    (id) => starting(id),
  );
  d.topics.set('session', watch.provider());
  // Claude Code and Codex sessions in a terminal, live from their hooks (0.23; socket only).
  const terminal = new TerminalAgents(registry);
  d.routes.set('/sessions/terminal', (b) => {
    if (!isOtherAgent(b.agent)) throw new UserError('Which agent?', undefined, 'BAD_REQUEST');
    // A session MyPi's own host runs is spoken for by the host. A hook from before 0.23 does
    // not say so, so the host's sessions are known here too.
    const id = agentSessionId(b.agent, String(b.session ?? '').slice(0, 200));
    const hosted = registry.get(id)?.host || (meta.get(id)?.host && !meta.get(id)?.ended);
    if (hosted) return { id, hosted: true };
    return terminal.event({
      event: String(b.event ?? ''),
      agent: b.agent,
      session: String(b.session ?? '').slice(0, 200),
      cwd: String(b.cwd ?? ''),
      transcript: typeof b.transcript === 'string' ? b.transcript : null,
    });
  });
  // A Claude Code or Codex session run from a browser (0.23): where its transcript is, and the
  // agent's own id when it differs (a Codex thread), so it is found and listed once.
  const remember = (session: LiveSession) => {
    if (session.agent === 'pi' || !session.host) return;
    const file = session.file;
    const own = session.agentSession;
    const m = meta.get(session.id);
    if (
      (file && m?.file !== file) ||
      (own && m?.agentSession !== own) ||
      m?.agent !== session.agent
    )
      meta.update(session.id, (x) => {
        x.agent = session.agent as OtherAgent;
        if (file) x.file = file;
        if (own) x.agentSession = own;
      });
  };
  registry.onHello(remember);
  registry.onFrame((session, frame) => {
    if (frame.type === 'commit') remember(session);
  });
  // A host's dialogs and notices go to the session's watchers.
  hosts.onFrame((id, frame) => {
    if (frame.type === 'dialog' || frame.type === 'dialog-done' || frame.type === 'notice')
      watch.forward(id, { ...frame, type: `s.${frame.type}` });
    if (frame.type === 'host-exit')
      meta.update(id, (m) => {
        m.ended = Date.now();
        m.reason ??= 'ended';
      });
  });
  // Stopping: the sessions move at once (in a hand-over the successor already holds the socket).
  d.onStop(async () => {
    terminal.stop();
    watch.stop();
    registry.stop();
    hosts.stop();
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
  // A terminal session that closed (from 0.18 it says so) can be continued at once, unless its Pi
  // process still runs: then its channel only dropped, and it may still be writing its file.
  registry.onChange((session, ended) => {
    if (!ended || session.via !== 'terminal') return;
    meta.update(session.id, (m) => {
      m.ended = Date.now();
      m.pid = session.pid;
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
  /**
   * The project a session belongs to, as its page names it (0.29): the one MyPi's index gave the
   * session (`indexed`; looked up when left out), else its folder's. Merged projects are followed.
   */
  const scopeOf = (id: string, cwd: string | null, indexed?: unknown): { scope?: string } => {
    const stored =
      indexed === undefined
        ? (db.prepare('SELECT project FROM sessions WHERE id = ?').get(id) as Row | undefined)
            ?.project
        : indexed;
    const folder = () =>
      cwd
        ? (
            db
              .prepare(
                `SELECT id FROM projects WHERE root IS NOT NULL AND (? = root OR ? LIKE root || '/%')
                 ORDER BY length(root) DESC, merged_into IS NOT NULL, last_seen DESC LIMIT 1`,
              )
              .get(cwd, cwd) as Row | undefined
          )?.id
        : null;
    const project = typeof stored === 'string' && stored ? stored : folder();
    return typeof project === 'string' ? { scope: resolveProject(db, project) } : {};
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
    if (first) return first.length > 80 ? `${first.slice(0, 79)}…` : first;
    // Another agent's session MyPi's index does not have: the first message in its own file.
    const file = agentOf(id) !== 'pi' && agentOf(id) !== null ? watch.file(id) : null;
    const said = file ? files.firstUserText(file)?.replace(/\s+/g, ' ').trim() : '';
    return said ? (said.length > 80 ? `${said.slice(0, 79)}…` : said) : 'New session';
  };
  const liveView = (s: LiveSession): SessionView => ({
    v: SESSIONS_VERSION,
    id: s.id,
    title: titleOf(s.id),
    project: projectOf(s.cwd),
    ...scopeOf(s.id, s.cwd),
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
    ...(meta.get(s.id)?.startedBy ? { startedBy: meta.get(s.id)!.startedBy! } : {}),
    ...(s.agent !== 'pi'
      ? {
          agent: s.agent,
          can: s.host ? HOSTED(s.agent) : { ...WATCH_ONLY, continue: true },
          ...(s.host ? {} : { continuesAsCopy: true }),
          ...(s.cwd
            ? {
                terminal: `cd ${quote(s.cwd)} && ${AGENTS[s.agent].resume(agentOwnId(s.agentSession ?? s.id))}`,
              }
            : {}),
        }
      : {}),
    canContinue: s.agent !== 'pi' && !s.host && continuable(s.id) === MAYBE_OPEN,
  });
  const recentView = (row: Row): SessionView => {
    const cwd = (row.cwd as string | null) ?? null;
    const m = meta.get(String(row.id));
    const dashboard = !!m?.startedBy;
    const agent = isOtherAgent(row.agent) ? row.agent : null;
    if (agent) return agentRecentView(row, agent, cwd);
    return {
      v: SESSIONS_VERSION,
      id: String(row.id),
      title: titleOf(String(row.id)),
      project: projectOf(cwd),
      ...scopeOf(String(row.id), cwd, row.project),
      cwd,
      live: false,
      state: 'ended',
      via: dashboard ? 'dashboard' : 'other',
      started: Number(row.started ?? 0),
      activity: Number(row.last_activity ?? row.started ?? 0),
      approvals: false,
      notify: m?.notify === true,
      queued: 0,
      ...(m?.startedBy ? { startedBy: m.startedBy } : {}),
      ...(m?.reason ? { ended: m.reason } : {}),
      // Pick it up in a terminal: the same session, in its folder.
      ...(cwd
        ? {
            terminal: `cd ${quote(cwd)} && ${COMMAND} --session ${String(row.id)}${d.context.name !== 'Personal' ? ` --context ${quote(d.context.name)}` : ''}`,
          }
        : {}),
      canContinue: continuable(String(row.id)) === null,
    };
  };
  /**
   * A Claude Code or Codex session MyPi knows from that agent's own transcript: it ran in a
   * terminal (or an editor), so a page can watch it and pick it up in a terminal.
   */
  const agentRecentView = (row: Row, agent: OtherAgent, cwd: string | null): SessionView => {
    const id = String(row.id);
    const m = meta.get(id);
    const own = agentOwnId(m?.agentSession ?? id);
    const why = continuable(id);
    return {
      v: SESSIONS_VERSION,
      id,
      title: titleOf(id),
      project: projectOf(cwd),
      ...scopeOf(id, cwd, row.project),
      cwd,
      live: false,
      state: 'ended',
      via: m?.startedBy ? 'dashboard' : 'terminal',
      agent,
      started: Number(row.started ?? m?.created ?? 0),
      activity: Number(row.last_activity ?? row.started ?? m?.ended ?? 0),
      approvals: false,
      notify: m?.notify === true,
      queued: 0,
      ...(m?.startedBy ? { startedBy: m.startedBy } : {}),
      ...(m?.reason ? { ended: m.reason } : {}),
      ...(cwd ? { terminal: `cd ${quote(cwd)} && ${AGENTS[agent].resume(own)}` } : {}),
      can: { ...WATCH_ONLY, continue: true },
      canContinue: why === null || why === MAYBE_OPEN,
      ...(why === MAYBE_OPEN ? { continuesAsCopy: true } : {}),
    };
  };
  /** A row for a session MyPi's index does not have (yet): from what its host said. */
  const metaRow = (id: string): Row => {
    const m = meta.get(id)!;
    return {
      id,
      agent: m.agent ?? 'pi',
      cwd: m.cwd ?? null,
      file: m.file ?? null,
      started: m.created ?? 0,
      last_activity: m.ended ?? m.updated,
    };
  };
  /** Remote use here, from the remote plugin: its mode, and whether browsers may type. */
  const remoteNow = async () => {
    try {
      const s = (await d.routes.get('/remote/status')?.({})) as
        | { mode?: string; sessions?: boolean }
        | undefined;
      return s ? { mode: String(s.mode ?? 'off'), typing: s.sessions === true } : null;
    } catch {
      return null;
    }
  };
  /** Started (or continued) from a browser a moment ago, and its Pi has not said hello yet. */
  const starting = (id: string) => {
    const m = meta.get(id);
    return !!m?.host && !m.ended && Date.now() - m.host.started < START_WAIT && !registry.get(id);
  };
  const startingView = (id: string): SessionView => {
    const m = meta.get(id)!;
    const first = firstText.get(id)?.text.replace(/\s+/g, ' ').trim();
    const title = titleOf(id);
    return {
      v: SESSIONS_VERSION,
      id,
      title:
        title === 'New session' && first
          ? first.length > 80
            ? `${first.slice(0, 79)}…`
            : first
          : title,
      project: projectOf(m.cwd ?? null),
      ...scopeOf(id, m.cwd ?? null),
      cwd: m.cwd ?? null,
      live: true,
      state: 'starting',
      via: 'dashboard',
      mode: m.agent === 'claude-code' ? 'stream-json' : m.agent === 'codex' ? 'app-server' : 'rpc',
      ...(m.model ? { model: m.model } : {}),
      started: m.host!.started,
      activity: m.host!.started,
      approvals: m.approvals === true,
      notify: m.notify === true,
      queued: 0,
      ...(m.startedBy ? { startedBy: m.startedBy } : {}),
      // Claude Code or Codex (0.23): the page knows it from the start, not only after hello.
      ...(m.agent ? { agent: m.agent, can: HOSTED(m.agent) } : {}),
      canContinue: false,
    };
  };
  /** A session's view, live or not (null: no such session). */
  const viewOf = (id: string): SessionView | null => {
    const live = registry.get(id);
    if (live) return liveView(live);
    if (starting(id)) return startingView(id);
    const row = db
      .prepare(
        `SELECT id, agent, cwd, project, started, last_activity FROM sessions WHERE id = ? AND forgotten = 0
           AND agent IN (${SESSION_AGENTS})`,
      )
      .get(id) as Row | undefined;
    if (row) return recentView(row);
    const m = meta.get(id);
    return m?.agent && m.file ? recentView(metaRow(id)) : null;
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
  // For Ask MyPi (socket only): what a session is doing, and its last messages as plain text.
  d.routes.set('/sessions/summary', (b) => {
    const { id, view } = sessionArg(b);
    const file = watch.file(id);
    const last = file ? files.history(file, undefined, 30).items : [];
    const text = last
      .map((item) =>
        item.kind === 'user'
          ? `Person: ${item.text}`
          : item.kind === 'assistant'
            ? `Agent: ${item.text}`
            : item.kind === 'tool'
              ? `Tool: ${item.label}${item.error ? ' (failed)' : ''}`
              : `(${item.text})`,
      )
      .join('\n')
      .slice(-4000);
    return { view, text };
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
  /** Project folders this memory knows: the only ones a session may start in. */
  const roots = () =>
    ((d.routes.get('/research/roots')?.({}) as { roots?: string[] } | undefined)?.roots ?? [])
      .map(real)
      .filter((r): r is string => !!r);
  const inRoot = (path: string | null | undefined) => {
    const folder = path ? real(path) : null;
    if (!folder) return null;
    return roots().some((root) => folder === root || folder.startsWith(root + sep)) ? folder : null;
  };
  /**
   * Whether another agent's ended session can be continued here: null (the same session),
   * MAYBE_OPEN (as a copy: it may still be open in a terminal, and two writers would mix up its
   * file), or why not.
   */
  const agentContinuable = (id: string): string | null => {
    const file = watch.file(id);
    if (!file) return 'Its file is not on this computer.';
    const m = meta.get(id);
    const cwd = m?.cwd ?? rowCwd(id) ?? registry.get(id)?.cwd ?? null;
    if (!inRoot(cwd)) return 'Its folder is not a project this memory knows.';
    // Run from a browser and ended, or quiet for a while: nothing else writes to it.
    if (m?.ended || Date.now() - statSync(file).mtimeMs >= RECENT_FILE) return null;
    return MAYBE_OPEN;
  };
  const rowCwd = (id: string) =>
    ((db.prepare('SELECT cwd FROM sessions WHERE id = ?').get(id) as Row | undefined)?.cwd as
      | string
      | null) ?? null;
  /** Why an ended session cannot be continued from a browser now (null: it can). */
  const continuable = (id: string): string | null => {
    const running = registry.get(id);
    // Another agent's session open in a terminal: a copy can go on here.
    if (running && running.agent !== 'pi' && !running.host)
      return watch.file(id) ? MAYBE_OPEN : 'Its file is not on this computer yet.';
    if (running) return 'It is still running.';
    if (agentOf(id) !== 'pi' && agentOf(id) !== null) return agentContinuable(id);
    const file = watch.file(id);
    if (!file) return 'Its file is not on this computer.';
    try {
      if (lstatSync(file).isSymbolicLink()) return 'Its file is a link.';
    } catch {
      return 'Its file is not on this computer.';
    }
    const top = header(file);
    if (!top || top.id !== id) return 'Its file does not match.';
    if (!inRoot(top.cwd)) return 'Its folder is not a project this memory knows.';
    const m = meta.get(id);
    if (m?.pid && alive(m.pid))
      return 'Its Pi is still running, so it may still be open in a terminal.';
    // A terminal session that ended without saying so (before 0.18) may still be open.
    if (!m?.ended && Date.now() - statSync(file).mtimeMs < RECENT_FILE)
      return 'It changed in the last few minutes, so it may still be open in a terminal.';
    return null;
  };
  /** The first message of a new session, delivered once it says hello. */
  const firstText = new Map<
    string,
    { text: string; from: string; timer: ReturnType<typeof setTimeout> }
  >();
  registry.onChange((session) => {
    const first = firstText.get(session.id);
    if (!first) return;
    firstText.delete(session.id);
    clearTimeout(first.timer);
    void registry
      .request(session.id, {
        type: 'input',
        clientId: `first-${session.id}`.slice(0, 64),
        text: first.text,
        deliverAs: 'followUp',
        from: first.from,
      })
      .catch((error: unknown) =>
        d.log(`session ${session.id}: first message not delivered (${String(error)})`),
      );
  });
  const startedToday = () => {
    const day = new Date().toDateString();
    return Object.keys(meta.all()).filter((id) => {
      const m = meta.get(id)!;
      return m.startedBy && m.created && new Date(m.created).toDateString() === day;
    }).length;
  };
  /** Start a host for a session (new or continued), within the limits. */
  const startHost = (
    id: string,
    cwd: string,
    b: Record<string, unknown>,
    file?: string,
    /** Claude Code or Codex (0.23): which, and the agent's own id of a session to continue. */
    other?: { agent: OtherAgent; resume?: string; fork?: boolean },
  ) => {
    const running = registry.list().filter((s) => s.host).length + firstText.size;
    if (running >= SESSION_LIMITS.running)
      throw new UserError(
        `${SESSION_LIMITS.running} sessions started from a browser are running already.`,
        'End one first.',
      );
    if (startedToday() >= SESSION_LIMITS.perDay)
      throw new UserError(
        `${SESSION_LIMITS.perDay} sessions were started from a browser today. Try again tomorrow.`,
      );
    const from = senderOf(b);
    const model = typeof b.model === 'string' && b.model ? b.model : undefined;
    const approvals = b.approvals === true;
    const pid = hosts.start({
      id,
      cwd,
      file,
      model,
      approvals,
      ...(other
        ? { agent: other.agent, resume: other.resume, ...(other.fork ? { fork: true } : {}) }
        : {}),
    });
    meta.update(id, (m) => {
      m.startedBy = from;
      m.cwd = cwd;
      if (other) m.agent = other.agent;
      if (model) m.model = model;
      m.created = Date.now();
      m.host = { pid, started: Date.now() };
      m.approvals = approvals;
      if (b.notify === true) m.notify = true;
      delete m.ended;
      delete m.reason;
      delete m.pid;
    });
    const text = plainText(String(b.text ?? '')).trim();
    // Not said hello within a minute: it did not start (its log on this computer says why).
    const timer = setTimeout(() => {
      firstText.delete(id);
      if (registry.get(id)) return;
      meta.update(id, (m) => {
        m.ended = Date.now();
        m.reason = 'It did not start. See the session log on the computer.';
      });
      d.events.emit('sessions.ended', { session: id });
    }, START_WAIT);
    timer.unref?.();
    if (text) firstText.set(id, { text, from, timer });
    return { session: id };
  };
  const checkText = (text: string, asText: unknown) => {
    if (Buffer.byteLength(text) > SESSION_LIMITS.text)
      throw new UserError('That message is too long.', 'Send it in parts.', 'TOO_LARGE');
    if (text && COMMAND_LIKE.test(text) && asText !== true)
      throw new UserError(
        'That looks like a terminal command. Commands only run when typed at the terminal.',
        'To send it to the agent as words, choose "Send as text".',
        'COMMAND',
      );
    if (text.includes('[REDACTED'))
      throw new UserError('That text holds a masked secret. Remove the mask first.');
  };
  // Start a Pi session in a project folder, from a browser (it keeps running when the page closes).
  d.routes.set('/sessions/new', async (b) => {
    const cwd = inRoot(typeof b.cwd === 'string' ? b.cwd : '');
    if (!cwd) throw new UserError('That folder is not a project this memory knows.');
    d.memory.workIn(cwd);
    checkText(plainText(String(b.text ?? '')).trim(), b.asText);
    // Claude Code or Codex (0.23): `claude-code/opus`, `codex/default`, or the agent alone.
    const ref = typeof b.model === 'string' ? b.model : '';
    const picked = agentModel(isOtherAgent(ref) ? `${ref}/default` : ref);
    if (picked) {
      const status = await detect(picked.agent);
      if (!status.can.run)
        throw new UserError(status.why ?? `${AGENTS[picked.agent].label} cannot run here.`);
      return startHost(
        newId(picked.agent),
        cwd,
        { ...b, model: `${picked.agent}/${picked.model ?? 'default'}` },
        undefined,
        {
          agent: picked.agent,
        },
      );
    }
    if (ref) {
      const models = await availableModels();
      if (!models.some((m) => m.id === ref))
        throw new UserError('That model is not available here.');
    }
    return startHost(randomUUID(), cwd, b);
  });
  /**
   * MyPi's id for a new session of another agent. Claude Code takes the id it is given; Codex
   * names its own threads, so MyPi's id stands for it (the thread's is kept as agentSession).
   */
  const newId = (agent: OtherAgent) =>
    agent === 'claude-code' ? `claude:${randomUUID()}` : `codex:m-${randomUUID()}`;
  // Continue an ended session (terminal or dashboard) under a host, in its folder.
  d.routes.set('/sessions/continue', async (b) => {
    const { id } = sessionArg(b);
    const why = continuable(id);
    const agent = agentOf(id);
    if (agent && agent !== 'pi') {
      // Claude Code or Codex: the same session, or a copy when it may still be open elsewhere.
      if (why && why !== MAYBE_OPEN)
        throw new UserError(`That session cannot be continued here: ${why}`);
      const status = await detect(agent);
      if (!status.can.run)
        throw new UserError(status.why ?? `${AGENTS[agent].label} cannot run here.`);
      const m = meta.get(id);
      const cwd = inRoot(m?.cwd ?? rowCwd(id) ?? registry.get(id)?.cwd)!;
      const own = agentOwnId(m?.agentSession ?? id);
      const copy = why === MAYBE_OPEN;
      const next = copy ? newId(agent) : id;
      const model = m?.model ?? `${agent}/default`;
      return {
        ...startHost(next, cwd, { ...b, model }, undefined, { agent, resume: own, fork: copy }),
        ...(copy ? { copy: true } : {}),
      };
    }
    if (why) throw new UserError(`That session cannot be continued here: ${why}`);
    const file = watch.file(id)!;
    const cwd = inRoot(header(file)!.cwd)!;
    return startHost(id, cwd, b, file);
  });
  // End a session started from a browser (it can be continued later).
  d.routes.set('/sessions/end', async (b) => {
    const live = liveArg(b);
    if (!live.host || !hosts.has(live.id))
      throw new UserError(
        'Only sessions started from a browser end here. A terminal session ends in its terminal.',
      );
    answer(await hosts.request(live.id, { type: 'end', why: `ended by ${senderOf(b)}` }));
    meta.update(live.id, (m) => {
      m.ended = Date.now();
      m.reason = `Ended by ${senderOf(b)}.`;
    });
    return { ended: true };
  });
  // Answer a dialog a session started from a browser asks (Pi's extensions can ask).
  d.routes.set('/sessions/answer', async (b) => {
    const live = liveArg(b);
    if (!hosts.has(live.id)) throw new UserError('That session asks at its terminal.');
    answer(
      await hosts.request(live.id, {
        type: 'answer',
        dialog: String(b.dialog ?? ''),
        ...(b.cancelled === true
          ? { cancelled: true }
          : typeof b.confirmed === 'boolean'
            ? { confirmed: b.confirmed }
            : { value: plainText(String(b.value ?? '')).slice(0, SESSION_LIMITS.text) }),
      }),
    );
    return { answered: true };
  });
  /** The models this computer can use (its Pi logins), for the new-session form. */
  const availableModels = async () => {
    const runtime = await createRuntime(d.context.dirs.agent);
    const models = await runtime.getAvailable().catch(() => []);
    return models.map((m) => ({
      id: `${m.provider}/${m.id}`,
      name: plainText(String(m.name ?? m.id)),
    }));
  };
  d.routes.set('/sessions/models', async (b) => {
    // `fresh` (0.32): asked again, not from what was found in the last ten minutes. The first-run
    // page's "Check again" sends it after a sign-in.
    if (b?.fresh === true) forgetDetected();
    const choice = contextDefaultModel(readSettings(d.context.dirs.agent));
    const pi = (await availableModels()).slice(0, 200);
    // Claude Code and Codex (0.23): each agent with whether it can run here, and its models.
    const agents: SessionAgentChoice[] = await codingAgents();
    const ready = agents.filter((a) => a.ready);
    return {
      // Pages from before 0.23 show one list: theirs are in it too.
      models: [...pi, ...ready.flatMap((a) => a.models)],
      default: choice ? `${choice.provider}/${choice.model}` : null,
      agents: [
        {
          agent: 'pi',
          label: 'Pi',
          ready: pi.length > 0,
          ...(pi.length ? {} : { why: 'Sign in to a model in Pi: `mypi`, then /login.' }),
          models: pi,
          default: choice ? `${choice.provider}/${choice.model}` : null,
        },
        ...agents,
      ],
    };
  });
  /** Whether Pi loads a project's own extensions and settings (saved with /trust). */
  const trustOf = (root: string): boolean | null => {
    try {
      const saved = JSON.parse(
        readFileSync(join(d.context.dirs.agent, 'trust.json'), 'utf8'),
      ) as unknown;
      const entries = Object.entries(
        (saved && typeof saved === 'object' && 'decisions' in saved
          ? (saved as { decisions: object }).decisions
          : saved) as Record<string, unknown>,
      ).filter(([path]) => root === path || root.startsWith(path + sep));
      const [, value] = entries.sort(([a], [b]) => b.length - a.length)[0] ?? [];
      if (typeof value === 'boolean') return value;
      if (value && typeof value === 'object' && 'trusted' in value)
        return (value as { trusted: boolean }).trusted;
      return null;
    } catch {
      return null;
    }
  };
  /**
   * The key its records travel under (0.39): its team's or your private workspace's, else its own. MyPi Cloud finds the
   * folder of an expert's project with it.
   */
  const keyOfRoot = (root: string) => {
    const row = db
      .prepare(
        `SELECT coalesce((SELECT remote FROM team_projects t WHERE t.project = p.id), p.key) AS key FROM projects p
         WHERE p.root IS NOT NULL AND (? = p.root OR ? LIKE p.root || '/%') ORDER BY length(p.root) DESC LIMIT 1`,
      )
      .get(root, root) as Row | undefined;
    return typeof row?.key === 'string' && row.key ? row.key : null;
  };
  d.routes.set('/sessions/projects', () => ({
    projects: roots()
      .slice(0, 50)
      .map((root) => {
        const key = keyOfRoot(root);
        return {
          root,
          name: projectOf(root)?.name ?? basename(root),
          trusted: trustOf(root),
          ...(key ? { key } : {}),
        };
      }),
  }));
  // The leading background service ends idle dashboard sessions, and notices hosts that died.
  d.lead(() => {
    const timer = setInterval(() => {
      for (const s of registry.list())
        if (
          s.host &&
          s.state === 'idle' &&
          Date.now() - s.activity > IDLE_END &&
          !watch.watching(s.id)
        )
          void hosts
            .request(s.id, { type: 'end', why: 'idle for two hours' })
            .then(() =>
              meta.update(s.id, (m) => {
                m.ended = Date.now();
                m.reason = 'Ended after two idle hours. Continue it any time.';
              }),
            )
            .catch(() => {});
      for (const id of Object.keys(meta.all())) {
        const m = meta.get(id)!;
        if (!m.host || m.ended || registry.get(id) || hosts.has(id) || firstText.has(id)) continue;
        if (Date.now() - m.host.started < START_WAIT || alive(m.host.pid)) continue;
        meta.update(id, (x) => {
          x.ended = Date.now();
          x.reason = 'It stopped unexpectedly. Continue it to pick up where it was.';
        });
        d.events.emit('sessions.ended', { session: id });
      }
    }, 30_000);
    timer.unref();
  });
  const liveArg = (b: Record<string, unknown>) => {
    const { id } = sessionArg(b);
    const live = registry.get(id);
    // Starting: the page tries again in a moment, with the same message id.
    if (!live && starting(id))
      throw new UserError('That session is starting. Trying again.', undefined, 'RETRY');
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
    // Under a host, Pi would run what was queued after a stop: the host clears it first.
    if (live.host && hosts.has(live.id)) answer(await hosts.request(live.id, { type: 'stop' }));
    else answer(await registry.request(live.id, { type: 'abort', from: senderOf(b) }, 10_000));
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
  d.routes.set('/sessions/list', async (b) => {
    const live = registry.list();
    // Started from a browser and not yet said hello: running too, as "starting".
    const early = Object.keys(meta.all()).filter(starting).map(startingView);
    const ids = new Set([...live.map((s) => s.id), ...early.map((s) => s.id)]);
    // One agent's sessions (0.23), so many of one agent never push the others off the list.
    const only = b.agent === 'pi' || isOtherAgent(b.agent) ? String(b.agent) : null;
    // One project's sessions (0.29), with those of the projects merged into it. An id from
    // before a merge asks for the project it moved into.
    const project =
      typeof b.project === 'string' && b.project ? resolveProject(db, b.project) : null;
    const inProject = (s: SessionView) => !project || s.scope === project;
    // A Codex session run from a browser is listed under MyPi's id, not under Codex's own.
    const all = meta.all();
    const aliases = new Set(
      Object.values(all)
        .map((m) => m.agentSession)
        .filter(Boolean),
    );
    const indexed = db
      .prepare(
        `WITH RECURSIVE same(id) AS (
           SELECT ? UNION SELECT p.id FROM projects p JOIN same s ON p.merged_into = s.id
         )
         SELECT id, agent, cwd, file, project, started, last_activity FROM sessions
         WHERE forgotten = 0 AND agent IN (${SESSION_AGENTS}) AND (? IS NULL OR agent = ?)
           AND (? IS NULL OR project IN (SELECT id FROM same)
             -- One the index gave no project: kept when its folder is inside this project's.
             OR (project IS NULL AND EXISTS (
               SELECT 1 FROM projects p WHERE p.id IN (SELECT id FROM same) AND p.root IS NOT NULL
                 AND (sessions.cwd = p.root OR sessions.cwd LIKE p.root || '/%'))))
         ORDER BY coalesce(last_activity, started) DESC LIMIT ?`,
      )
      .all(project, only, only, project, RECENT * 2 + ids.size) as Row[];
    const known = new Set(indexed.map((row) => String(row.id)));
    const fromMeta = Object.keys(all)
      .filter((id) => all[id]!.agent && all[id]!.file && !known.has(id) && !ids.has(id))
      .filter((id) => !only || all[id]!.agent === only)
      .map(metaRow);
    const ended = [...indexed, ...fromMeta]
      .sort(
        (a, b) =>
          Number(b.last_activity ?? b.started ?? 0) - Number(a.last_activity ?? a.started ?? 0),
      )
      .filter((row) => !ids.has(String(row.id)) && !aliases.has(String(row.id)))
      // Another agent's transcript that is gone (deleted, or its folder moved) is not listed.
      .filter(
        (row) => row.agent === 'pi' || (typeof row.file === 'string' && existsSync(row.file)),
      );
    // A session MyPi's index does not have yet is known by its folder alone: checked by its view.
    const recent = project
      ? ended.map(recentView).filter(inProject).slice(0, RECENT)
      : ended.slice(0, RECENT).map(recentView);
    return {
      v: SESSIONS_VERSION,
      // Waiting for the person first, then by last activity.
      live: [...live.map(liveView), ...early]
        .filter((s) => !only || (s.agent ?? 'pi') === only)
        .filter(inProject)
        .sort((a, b) => Number(!!b.waiting) - Number(!!a.waiting) || b.activity - a.activity),
      recent,
      limits: SESSION_LIMITS,
      // What paired browsers may do here (only ever changed at this computer).
      remote: await remoteNow(),
    };
  });
  return registry;
}
