import { cloudCli, TeamApi, teamCli, type Cli } from '@mypi/team';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, emit, flag, openUrl, out, parseFlags } from '../output.js';
import { COMMAND, VERSION } from '../version.js';
import { saveChoice } from '../first-run.js';
import { endAutostart, offerAutostart } from './autostart.js';
import { helpText, requireKnown } from './registry.js';

TeamApi.client = `mypi/${VERSION}`;
const BOOLEAN = [
  'no-browser',
  'all',
  'json',
  'yes',
  'owner',
  'notes',
  'not',
  'about-me',
  'draft',
  'autostart',
  'no-autostart',
];
async function cliFor(contexts: Contexts, rest: string[]): Promise<Cli> {
  const flags = parseFlags(rest, BOOLEAN);
  const context = await contexts.require();
  return {
    command: COMMAND,
    state: context.dirs.state,
    config: context.paths.config,
    socket: context.dirs.socket,
    flags,
    call: (path, body, timeout) => call(context, path, body, timeout),
    out,
    emit,
    confirm,
    open: openUrl,
    flag: (key) => flag(flags, key),
    // 0.35: teammates' questions reach a computer nobody is at only while MyPi runs there.
    stayUp: async (on) => {
      if (on)
        return offerAutostart(
          context,
          flags,
          'Start MyPi when you log in, so your MyPi can answer?',
        );
      const remote = await call<{ mode: string }>(context, '/remote/status').catch(() => null);
      if (await endAutostart(context, !remote || remote.mode !== 'off'))
        out('MyPi no longer starts when you log in.');
    },
  };
}
/** `mypi team …` (the commands live in @mypi/team). */
export async function teamCommand(contexts: Contexts, args: string[]) {
  const [sub = 'status', ...rest] = args;
  if (sub === 'help') return out(helpText('team'));
  requireKnown('team', sub);
  const done = await teamCli(sub, await cliFor(contexts, rest));
  // The first start in a terminal has nothing left to ask then (first-run.ts).
  if (sub === 'login' || sub === 'join') await saveChoice('cloud');
  return done;
}
/** `mypi cloud [on|off]`: what syncs to your private workspace. */
export async function cloudCommand(contexts: Contexts, args: string[]) {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'status';
  if (sub === 'help') return out(helpText('cloud'));
  if (sub !== 'status') requireKnown('cloud', sub);
  return cloudCli(sub, await cliFor(contexts, sub === 'status' ? args : args.slice(1)));
}
