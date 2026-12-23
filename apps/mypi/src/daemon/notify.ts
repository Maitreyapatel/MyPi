import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runState, startToBest, UserError, type DaemonEvent, type StateWord } from '@mypi/shared';
import type { DaemonContext } from './main.js';

/** An event's value as a number, or null when it has none. */
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export interface NotifySettings {
  notifyDesktop?: boolean;
  ntfyServer?: string;
  ntfyTopic?: string;
  ntfyToken?: string;
  /** Include question text in phone pushes (ntfy.sh is a third-party service). */
  ntfyDetails?: boolean;
  notifyKept?: boolean;
  notifyDigest?: boolean;
  notifySummary?: boolean;
  notifyTeam?: boolean;
}
export interface Message {
  title: string;
  body: string;
  detail: string;
  priority: 'default' | 'high';
  /**
   * Where the alert opens on a phone (ntfy's Click). An alert about one item opens it (0.31): a
   * run's page or a watch's. Any other opens Today (0.28).
   */
  url?: string;
}
/**
 * Where an alert opens: Today on this computer's page in MyPi Cloud while remote use is on, so
 * any browser the person paired opens it. Else the local page, which opens only on this computer.
 */
export function todayAddress(
  remote: { mode?: string; server?: string | null; link?: string | null } | null | undefined,
  port: number | null | undefined,
): string | undefined {
  if (remote?.server && remote.link && remote.mode && remote.mode !== 'off')
    return `${remote.server.replace(/\/+$/, '')}/app/computer/${encodeURIComponent(remote.link)}#/`;
  return port ? `http://127.0.0.1:${port}/` : undefined;
}
/**
 * One page of the app at the address `todayAddress` gives (`research/<id>`, `watch/<id>`): on the
 * computer's page in MyPi Cloud with remote use on, else on the local page.
 */
export const pageAddress = (base: string, page: string) => `${base.replace(/#.*$/, '')}#/${page}`;
/** A remote action, in words. */
function remoteWhat(op: string, name: string) {
  const what: Record<string, string> = {
    'research/launch': 'started a run',
    'research/resume': 'resumed a run',
    'research/confirm': 'asked a run to check its result again',
    'research/answer': "answered a run's question",
    'research/note': 'sent a note to a run',
    'research/watch': 'set a watch on a result',
    'research/watch/now': 'asked a watch to measure now',
    'research/watch/investigate': 'started a run to find what made a result worse',
    'chat/send': 'asked MyPi something',
    'chat/new': 'started a chat',
    'memory/curate': 'reorganised memories',
    'sessions/send': 'typed into a Pi session',
    'sessions/new': 'started a Pi session',
    'sessions/continue': 'continued a Pi session',
    'sessions/answer': 'answered a Pi session',
    'sessions/approvals': 'turned approvals off in a Pi session',
    'sessions/approve': 'allowed a command in a Pi session',
  };
  return `${what[op] ?? op}${name ? ` (${name})` : ''}.`;
}
// A title says a run's or a session's state in the words the page uses (words.ts).
const NEEDS_YOU: StateWord = 'needs you';
const STOPPED: StateWord = 'stopped';
/**
 * Which events reach the owner's desktop and phone, and how they read. With `base` (what
 * `todayAddress` gives), an alert about one item opens that item.
 */
export function messageFor(
  event: DaemonEvent,
  settings: NotifySettings,
  base?: string,
): Message | null {
  const name = String(event.name ?? 'a run');
  const opens = (page: string, id: unknown) =>
    base && typeof id === 'string' && id
      ? { url: pageAddress(base, `${page}/${encodeURIComponent(id)}`) }
      : {};
  const run = opens('research', event.task);
  if (event.type === 'research.question' && event.notify)
    return {
      title: `MyPi · ${name} ${NEEDS_YOU}`,
      body: `${name}: a question is waiting for you.`,
      detail: String(event.text ?? ''),
      priority: 'high',
      ...run,
    };
  // A watch that got worse, or could not measure (0.31): once per trip or spell.
  if (event.type === 'research.watch')
    return {
      title: `MyPi · ${name} ${event.state === 'failing' ? 'could not measure' : 'got worse'}`,
      body: String(event.text ?? ''),
      detail: event.branch
        ? `On ${String(event.branch)}${event.project ? ` in ${String(event.project)}` : ''}.`
        : '',
      priority: event.state === 'failing' ? 'default' : 'high',
      ...opens('watch', event.watch),
    };
  // 0.35: about a thread the detail is what was asked, which a phone gets only with ntfy-details.
  if (event.type.startsWith('team.') && event.message && settings.notifyTeam !== false)
    return {
      title: 'MyPi · team',
      body: String(event.message),
      detail: String(event.detail ?? ''),
      priority: 'default',
      ...opens('threads', event.thread),
    };
  if (event.type === 'research.done')
    return {
      title: `MyPi · ${name} ${runState({ state: String(event.state ?? 'done') }).label}`,
      body: `${name}: ${startToBest(num(event.baseline), num(event.best))}, ${String(event.kept)} kept of ${String(event.experiments)}.`,
      detail: '',
      priority: 'default',
      ...run,
    };
  if (event.type === 'research.failed')
    return {
      title: `MyPi · ${name} ${STOPPED}`,
      body: `${name} stopped with an error.`,
      detail: String(event.error ?? ''),
      priority: 'high',
      ...run,
    };
  if (event.type === 'mypi.summary' && (settings.notifySummary ?? true))
    return {
      title: 'MyPi · your morning summary',
      body: String(event.text ?? ''),
      detail: '',
      priority: 'default',
    };
  if (event.type === 'research.digest' && (settings.notifyDigest ?? true))
    return {
      title: `MyPi · ${name} progress`,
      body: String(event.text ?? ''),
      detail: '',
      priority: 'default',
    };
  if (event.type === 'research.supervisor' && event.kind === 'environment')
    return {
      // The run pauses and asks: resume once the environment is fixed, or stop.
      title: `MyPi · ${name} ${NEEDS_YOU}`,
      body: `${name}: the environment looks broken, so the run paused.`,
      detail: String(event.notes ?? ''),
      priority: 'high',
    };
  // Remote use: what someone did from the dashboard here, so the person at the computer knows.
  if (event.type === 'remote.run')
    return {
      title: 'MyPi · from the dashboard',
      body: `${String(event.browser)}: ${remoteWhat(String(event.op), String(event.name ?? ''))}`,
      detail: '',
      priority: 'default',
    };
  // A Pi session the person asked to hear about: finished, failed, or waiting. Never its text.
  if (event.type === 'sessions.alert') {
    const where = event.project ? `Your session in ${String(event.project)}` : 'A session';
    const kind = String(event.kind);
    const state: StateWord = kind === 'done' ? 'done' : kind === 'failed' ? STOPPED : NEEDS_YOU;
    return {
      title: `MyPi · ${state === NEEDS_YOU ? `a session ${state}` : `session ${state}`}`,
      body:
        kind === 'done'
          ? `${where} finished its turn.`
          : kind === 'failed'
            ? `${where} stopped with an error.`
            : event.waiting === 'approval'
              ? `${where} asks before running something.`
              : `${where} asks you something.`,
      detail: '',
      priority: kind === 'done' ? 'default' : 'high',
    };
  }
  if (event.type === 'remote.paired')
    return {
      title: 'MyPi · a browser was paired',
      body: `${String(event.browser)} can now use this computer from the dashboard. Remove it with \`mypi remote forget\`.`,
      detail: '',
      priority: 'high',
    };
  if (event.type === 'research.kept' && settings.notifyKept)
    return {
      title: `MyPi · ${name} improved`,
      body: `${name}: attempt ${String(event.n)} kept (${String(event.previous)} → ${String(event.value)}).`,
      detail: '',
      priority: 'default',
    };
  return null;
}
// AppleScript for a macOS alert. The title and text arrive as arguments of `on run`, so nothing
// from a message is ever part of the script itself.
const OSASCRIPT = [
  'on run argv',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  'end run',
];
let aqua: boolean | undefined;
/** macOS: whether this runs in a login session with a desktop (not over ssh), asked once. */
const macDesktop = () => {
  if (aqua === undefined)
    try {
      aqua =
        execFileSync('launchctl', ['managername'], { encoding: 'utf8', timeout: 5000 }).trim() ===
        'Aqua';
    } catch {
      aqua = false;
    }
  return aqua;
};
/**
 * The command that shows a desktop alert on this platform, or null when there is no desktop:
 * `osascript` on macOS in a desktop session, `notify-send` elsewhere when a display is present.
 * MYPI_DESKTOP_ALERTS=off turns them off (tests).
 */
export function desktopCommand(
  message: Pick<Message, 'title' | 'body' | 'priority'>,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
  desktop: () => boolean = macDesktop,
): { command: string; args: string[] } | null {
  if (env.MYPI_DESKTOP_ALERTS === 'off') return null;
  if (platform === 'darwin') {
    const command = '/usr/bin/osascript';
    if (!exists(command) || !desktop()) return null;
    return { command, args: [...OSASCRIPT.flatMap((l) => ['-e', l]), message.title, message.body] };
  }
  if (!(env.DISPLAY || env.WAYLAND_DISPLAY)) return null;
  if (!['/usr/bin/notify-send', '/bin/notify-send'].some((p) => exists(p))) return null;
  const urgency = message.priority === 'high' ? 'critical' : 'normal';
  return {
    command: 'notify-send',
    args: ['-a', 'MyPi', '-u', urgency, message.title, message.body],
  };
}
async function ntfy(settings: NotifySettings, message: Message) {
  const server = (settings.ntfyServer || 'https://ntfy.sh').replace(/\/+$/, '');
  const url = `${server}/${encodeURIComponent(settings.ntfyTopic!)}`;
  if (!/^https?:\/\//.test(url)) throw new UserError('The ntfy server must be an http(s) address.');
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Title: message.title,
      Priority: message.priority === 'high' ? '4' : '3',
      Tags: 'robot',
      ...(message.url ? { Click: message.url } : {}),
      ...(settings.ntfyToken ? { Authorization: `Bearer ${settings.ntfyToken}` } : {}),
    },
    body:
      settings.ntfyDetails && message.detail ? `${message.body}\n${message.detail}` : message.body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`ntfy answered ${response.status}`);
}
/** Send research alerts to the desktop and (optionally) a phone through ntfy. */
export function notifier(d: DaemonContext) {
  const settings = () => d.memory.settings() as unknown as NotifySettings;
  const recent = new Map<string, number>();
  /** Where an alert opens now: remote use as it is, else the local page's port. */
  const address = async () => {
    const remote = (await Promise.resolve(d.routes.get('/remote/status')?.({})).catch(
      () => null,
    )) as Parameters<typeof todayAddress>[0];
    let port = Number((d.memory.settings() as { uiPort?: number }).uiPort) || null;
    try {
      // The port the page listens on, or last listened on.
      const web = JSON.parse(readFileSync(join(d.context.dirs.state, 'web.json'), 'utf8')) as {
        port?: number;
      };
      port = Number(web.port) || port;
    } catch {
      /* the page never opened here */
    }
    return todayAddress(remote, port);
  };
  /** What was sent, and (for a test) what to check when an alert did not show. */
  const send = async (message: Message, force = false, notes: string[] = []) => {
    const s = settings();
    const sent: string[] = [];
    const desktop = (s.notifyDesktop ?? true) ? desktopCommand(message) : null;
    if (desktop && force) {
      // A test waits, so a failure is reported rather than called sent.
      const code = await new Promise<number | null>((resolve) => {
        const child = spawn(desktop.command, desktop.args, { stdio: 'ignore' });
        child.on('error', () => resolve(-1));
        child.on('close', resolve);
      });
      if (code === 0) sent.push('desktop');
      else notes.push(`The desktop alert failed (${desktop.command} exited with ${code}).`);
      // macOS shows nothing, and says nothing, when Script Editor may not notify.
      if (code === 0 && process.platform === 'darwin')
        notes.push(
          'No alert on screen? Allow notifications for Script Editor in System Settings > Notifications.',
        );
    } else if (desktop) {
      spawn(desktop.command, desktop.args, { stdio: 'ignore', detached: true })
        .on('error', () => {})
        .unref();
      sent.push('desktop');
    }
    if (s.ntfyTopic) {
      try {
        const url = message.url ?? (await address().catch(() => undefined));
        await ntfy(s, url ? { ...message, url } : message);
        sent.push('phone');
      } catch (error) {
        d.log(`ntfy: ${String(error)}`);
        if (force) throw new UserError(`Could not reach ntfy: ${(error as Error).message}`);
      }
    }
    return sent;
  };
  d.events.on((event) => {
    if (
      typeof event.seq !== 'number' &&
      ![
        'mypi.summary',
        'team.comment',
        'team.digest',
        'team.handoff',
        // 0.35: a question that waits for you, an answer you got, and one of yours that did not go.
        'team.ask',
        'team.answer',
        'team.unsent',
        // What came of a request's pull request that its person ticked in advance.
        'team.work',
        'remote.run',
        'remote.paired',
        'sessions.alert',
        // A watch's trip or failure, from the research watchdog (0.31).
        'research.watch',
      ].includes(event.type)
    )
      return;
    if (!messageFor(event, settings())) return;
    // At most one alert per run (or session, watch or thread), kind, remote action and browser every 30
    // seconds: one browser's actions never hide another's.
    const key = [
      event.task,
      event.session,
      event.watch,
      event.thread,
      event.type,
      event.op,
      event.browser,
    ]
      .map((part) => (part === undefined ? '' : String(part)))
      .join(':');
    // Typing into a session from a browser: once an hour per session and browser is enough.
    const quiet = event.type === 'remote.run' && event.op === 'sessions/send' ? 3_600_000 : 30_000;
    if (Date.now() - (recent.get(key) ?? 0) < quiet) return;
    recent.set(key, Date.now());
    if (recent.size > 1000) recent.delete(recent.keys().next().value!);
    // A phone alert about one item opens it: the address is asked for only when one goes out.
    void (async () => {
      const s = settings();
      const base = s.ntfyTopic ? await address().catch(() => undefined) : undefined;
      const message = messageFor(event, s, base);
      if (message) await send(message);
    })().catch(() => {});
  });
  d.routes.set('/notify/test', async () => {
    const notes: string[] = [];
    const sent = await send(
      {
        title: 'MyPi test',
        body: 'Notifications from MyPi reach this device.',
        detail: '',
        priority: 'default',
      },
      true,
      notes,
    );
    return { sent, notes };
  });
}
