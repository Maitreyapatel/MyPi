import { UserError } from '@mypi/shared';
import type { FilesPlace, FilesState } from '@mypi/team';
import type { ResolvedContext } from '../context.js';
import { call } from '../daemon/client.js';
import { emit, out, type Flags } from '../output.js';
import { COMMAND } from '../version.js';
import { terminal } from './evidence.js';

const people = (n: number) => (n === 1 ? '1 teammate has' : `${n} teammates have`);
/** What is so for one project, in a line. */
const placeLine = (place: FilesPlace) =>
  `  ${place.name}: ${
    place.yes
      ? `on, and ${people(place.others ?? 0)} it on too`
      : place.waits
        ? 'off; your server hears of it later'
        : 'off'
  }`;
export function stateLines(state: FilesState): string[] {
  if (!state.projects.length)
    return ['No project of a team is here, so there is nobody to hear a heads-up from.'];
  return [
    state.open
      ? 'With a heads-up your agent hears when a teammate’s agent changed the same file. It is on or off for each project:'
      : `Your server takes no names of files yet${state.from ? `. It does from ${state.from} on` : ''}.`,
    ...(state.open ? state.projects.map(placeLine) : []),
  ];
}
/**
 * `mypi board heads-up` (0.36, STEP4 A5): whether names of files that your agents are about to change go to your team, for the
 * project of this folder. Only its person says so, in a terminal.
 */
export async function headsUpCommand(context: ResolvedContext, flags: Flags): Promise<void> {
  const [, word = 'status', ...more] = flags.positionals;
  if (more.length || !['on', 'off', 'status'].includes(word))
    throw new UserError(`Usage: ${COMMAND} board heads-up [on|off|status]`);
  const cwd = process.cwd();
  if (word === 'status') {
    const state = await call<FilesState>(context, '/files/state', { cwd });
    emit(flags, state, () => stateLines(state));
    return;
  }
  if (!terminal()) throw new UserError('Only you decide this, in a terminal of your own.');
  const on = word === 'on';
  const place = await call<FilesPlace>(context, '/files/yes', { cwd, on }, 30_000);
  if (flags.json) return void emit(flags, place, () => []);
  out(
    on
      ? `On for ${place.name}. Names of files your agents are about to change go to teammates who have it on, never what is in them.`
      : `Off for ${place.name}. The names your computers sent are deleted.`,
  );
  if (on)
    out(
      `${people(place.others ?? 0)[0]!.toUpperCase()}${people(place.others ?? 0).slice(1)} it on. A name goes after 3 days.`,
    );
}
