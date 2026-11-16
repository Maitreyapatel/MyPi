import { teamCli } from '@mypi/team';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, emit, flag, openUrl, out, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';
import { helpText, requireKnown } from './registry.js';

/** `mypi team …` (the commands live in @mypi/team). */
export async function teamCommand(contexts: Contexts, args: string[]) {
  const [sub = 'status', ...rest] = args;
  if (sub === 'help') return out(helpText('team'));
  requireKnown('team', sub);
  const flags = parseFlags(rest, ['no-browser', 'all', 'json', 'yes', 'owner', 'notes']);
  const context = await contexts.require();
  return teamCli(sub, {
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
  });
}
