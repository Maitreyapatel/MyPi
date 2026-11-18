// `mypi remote …`: use this computer's MyPi from the dashboard, from any browser you pair.
import { ago, UserError } from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { emit, openUrl, out, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';
import { helpText, requireKnown } from './registry.js';

interface RemoteStatus {
  state: string;
  mode: 'off' | 'view' | 'full';
  server: string | null;
  link: string | null;
  browsers: { id: string; label: string; added: number; used: number }[];
  autostart: boolean;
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
/** `mypi remote [on|off|pair|forget]`. */
export async function remoteCommand(contexts: Contexts, args: string[]) {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'status';
  if (sub === 'help') return out(helpText('remote'));
  if (sub !== 'status') requireKnown('remote', sub);
  const rest = sub === 'status' ? args : args.slice(1);
  const flags = parseFlags(rest, ['view', 'json', 'no-autostart', 'no-browser']);
  const context = await contexts.require();
  const ask = <T>(path: string, body: Record<string, unknown> = {}, timeout?: number) =>
    call<T>(context, path, body, timeout);
  if (sub === 'status') {
    const s = await ask<RemoteStatus>('/remote/status');
    return emit(flags, s, () => render(s));
  }
  if (sub === 'on') {
    const s = await ask<RemoteStatus>('/remote/on', { view: flags.values.has('view') }, 30_000);
    out(render(s).join('\n'));
    if (!s.browsers.length && s.state === 'online')
      out(
        `\nNext: pair a browser. On this computer: \`${COMMAND} remote pair\`. On a phone: open ${s.server}/app/pair and type the code it shows here with \`${COMMAND} remote pair CODE\`.`,
      );
    return;
  }
  if (sub === 'off') {
    await ask('/remote/off');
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
