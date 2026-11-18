// `mypi remote …`: use this computer's MyPi from the dashboard, from any browser you pair.
import { join } from 'node:path';
import { ago, UserError } from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, confirmYes, emit, openUrl, out, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';
import { helpText, requireKnown } from './registry.js';

interface RemoteStatus {
  state: string;
  mode: 'off' | 'view' | 'full';
  server: string | null;
  link: string | null;
  browsers: { id: string; label: string; added: number; used: number }[];
  autostart: boolean;
  /** 0.18: paired browsers may type into and start Pi sessions. */
  sessions?: boolean;
  error: string | null;
  activity: { at: number; browser: string; op: string; ok: boolean }[];
}
const STATES: Record<string, string> = {
  online: 'connected',
  connecting: 'connecting…',
  'signed-out': 'signed out',
  unsupported: 'this server does not offer remote use',
  conflict: 'another copy of this memory is connected',
  replaced: 'handed over to a newer MyPi',
  off: 'off',
};
function render(s: RemoteStatus): string[] {
  if (!s.server) return [`Not signed in. Sign in first: \`${COMMAND} login\`.`];
  if (s.mode === 'off')
    return [
      `Remote use is off for this memory.`,
      `Turn it on to see memories and run research from the dashboard: \`${COMMAND} remote on\`.`,
    ];
  const lines = [
    `Remote use: ${s.mode === 'view' ? 'view only' : 'on'} (${STATES[s.state] ?? s.state}), through ${s.server}.`,
  ];
  if (s.error && s.state !== 'online') lines.push(`  Last problem: ${s.error}`);
  if (s.mode === 'full')
    lines.push(
      s.sessions
        ? `  Sessions: paired browsers can watch, type into and start Pi sessions (\`${COMMAND} remote sessions off\` stops it).`
        : `  Sessions: watching only (\`${COMMAND} remote sessions on\` lets paired browsers type into and start them).`,
    );
  if (s.link) lines.push(`  Dashboard: ${s.server}/app/computer/${s.link}`);
  lines.push(
    s.browsers.length
      ? `Paired browsers (${s.browsers.length}):`
      : `No browser is paired yet. Pair one: \`${COMMAND} remote pair\`.`,
  );
  for (const b of s.browsers)
    lines.push(
      `  ${b.label} (${b.id.slice(0, 6)}), paired ${ago(b.added)}, last used ${ago(b.used)}`,
    );
  if (s.activity.length) {
    lines.push('Recent activity:');
    for (const a of s.activity.slice(-5).reverse())
      lines.push(`  ${ago(a.at)}  ${a.browser}  ${a.op}${a.ok ? '' : ' (refused or failed)'}`);
  }
  return lines;
}
/** The second question of `mypi remote on`: typing into sessions makes remote use a remote shell. */
const SESSIONS_QUESTION =
  'Also let paired browsers type into Pi sessions and start new ones here? They, and whoever runs the server, could then run commands on this computer.';
/** `mypi remote [on|off|sessions|pair|forget]`. */
export async function remoteCommand(contexts: Contexts, args: string[]) {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'status';
  if (sub === 'help') return out(helpText('remote'));
  if (sub !== 'status') requireKnown('remote', sub);
  const rest = sub === 'status' ? args : args.slice(1);
  const flags = parseFlags(rest, [
    'view',
    'json',
    'autostart',
    'no-autostart',
    'no-browser',
    'sessions',
    'no-sessions',
    'yes',
  ]);
  const context = await contexts.require();
  const ask = <T>(path: string, body: Record<string, unknown> = {}, timeout?: number) =>
    call<T>(context, path, body, timeout);
  const autostart = await import('@mypi/remote');
  const startsAtLogin = () => {
    const at = autostart.autostartStatus(context.id);
    if (!at.installed) return null;
    // macOS: whether launchd has the login item loaded now; Linux: whether the unit runs.
    const now =
      process.platform === 'darwin'
        ? at.active
          ? ' (loaded; it checks on the service every two minutes)'
          : ' (not loaded now: it loads at your next login)'
        : at.active
          ? ' (running now)'
          : '';
    return `Starts at login: yes${now}.${at.linger === false ? ' Logging out stops it and its research runs; to keep it going: `loginctl enable-linger`.' : ''}`;
  };
  if (sub === 'status') {
    const s = await ask<RemoteStatus>('/remote/status');
    return emit(flags, s, () => {
      const lines = render(s);
      const at = startsAtLogin();
      if (s.mode !== 'off')
        lines.push(at ?? `Starts at login: no (\`${COMMAND} remote on --autostart\`).`);
      return lines;
    });
  }
  if (sub === 'on') {
    const view = flags.values.has('view');
    // Typing into sessions is its own yes: an agent then runs commands as you, with no sandbox.
    const before = await ask<RemoteStatus>('/remote/status');
    const sessions = view
      ? false
      : flags.values.has('sessions')
        ? true
        : flags.values.has('no-sessions')
          ? false
          : before.sessions
            ? true
            : await confirm(SESSIONS_QUESTION, false);
    const s = await ask<RemoteStatus>('/remote/on', { view, sessions }, 30_000);
    out(render(s).join('\n'));
    // Reachable when you are away: start at login (asked once; never without a yes).
    if (!autostart.hasAutostart(context.id) && !flags.values.has('no-autostart')) {
      const { installedLauncher } = await import('../daemon/client.js');
      const problem = autostart.autostartProblem(installedLauncher());
      const yes =
        !problem &&
        (flags.values.has('autostart') ||
          (await confirmYes('Start MyPi when you log in, so this computer stays reachable?')));
      if (yes) {
        const refused = autostart.installAutostart({
          context: context.id,
          launcher: installedLauncher()!,
          env: autostart.serviceEnv(),
          log: join(context.dirs.state, 'launchd.log'),
        });
        if (refused) out(`MyPi starts at your next login. macOS did not load it now: ${refused}`);
        else out(startsAtLogin() ?? 'MyPi now starts when you log in.');
      } else if (problem && flags.values.has('autostart'))
        out(`Not set to start at login: ${problem}`);
    }
    if (!s.browsers.length && s.state === 'online')
      out(
        `\nNext: pair a browser. On this computer: \`${COMMAND} remote pair\`. On a phone: open ${s.server}/app/pair and type the code it shows here with \`${COMMAND} remote pair CODE\`.`,
      );
    return;
  }
  if (sub === 'sessions') {
    const word = flags.positionals[0];
    if (!word) {
      const s = await ask<RemoteStatus>('/remote/status');
      return out(
        s.sessions
          ? `Paired browsers can watch, type into and start Pi sessions here (\`${COMMAND} remote sessions off\` stops it).`
          : `Paired browsers can only watch Pi sessions here (\`${COMMAND} remote sessions on\` lets them type into and start them).`,
      );
    }
    if (word !== 'on' && word !== 'off')
      throw new UserError(`Usage: ${COMMAND} remote sessions [on|off]`);
    if (word === 'on' && !(await confirm(SESSIONS_QUESTION, flags.values.has('yes'))))
      return out('Nothing changed: paired browsers can still only watch sessions.');
    const s = await ask<RemoteStatus>('/remote/sessions', { on: word === 'on' });
    return out(
      s.sessions
        ? 'Paired browsers can now type into and start Pi sessions here. Each message shows in the terminal; `mypi remote sessions off` stops it.'
        : 'Paired browsers can now only watch Pi sessions here.',
    );
  }
  if (sub === 'off') {
    await ask('/remote/off');
    // No longer started at login (the running service stops once idle).
    if (autostart.hasAutostart(context.id)) autostart.removeAutostart(context.id);
    return out(
      'Remote use is off for this memory. Paired browsers stay paired; `mypi remote on` turns it back on.',
    );
  }
  if (sub === 'pair') {
    const code = flags.positionals[0];
    if (code) {
      const { label } = await ask<{ label: string }>('/remote/pair', { code });
      return out(`Paired: ${label} can now use this computer from the dashboard.`);
    }
    const { address } = await ask<{ address: string }>('/remote/pair');
    if (!flags.values.has('no-browser')) openUrl(address);
    return out(
      [
        `Opening the dashboard to pair this browser (the address works once, for 10 minutes):`,
        `  ${address}`,
        `For another device, open ${new URL(address).origin}/app/pair there and type the code it shows: \`${COMMAND} remote pair CODE\`.`,
      ].join('\n'),
    );
  }
  if (sub === 'forget') {
    const which = flags.positionals.join(' ');
    if (!which) throw new UserError(`Usage: ${COMMAND} remote forget NAME|all`);
    const { forgotten } = await ask<{ forgotten: number }>('/remote/forget', { which });
    return out(
      forgotten
        ? `Forgotten: ${forgotten} browser${forgotten === 1 ? '' : 's'}. ${forgotten === 1 ? 'It' : 'They'} can no longer use this computer.`
        : 'No paired browser has that name. See `mypi remote`.',
    );
  }
}
