// Starting MyPi when the person logs in, for what needs this computer to answer while nobody is at it:
// remote use (0.17), and Your MyPi (0.35). Set up only after a yes, and taken away once neither needs
// it.
import { join } from 'node:path';
import type { ResolvedContext } from '../context.js';
import { confirmYes, out, type Flags } from '../output.js';

/** Whether MyPi starts at login here, in a sentence; null when it does not. */
export async function startsAtLogin(context: ResolvedContext): Promise<string | null> {
  const { autostartStatus } = await import('@mypi/remote');
  const at = autostartStatus(context.id);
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
}
/**
 * Ask once whether MyPi should start at login. Nothing is asked when it already does, or with
 * `--no-autostart`; `--autostart` is a yes.
 */
export async function offerAutostart(context: ResolvedContext, flags: Flags, question: string) {
  const autostart = await import('@mypi/remote');
  if (autostart.hasAutostart(context.id) || flags.values.has('no-autostart')) return;
  const { installedLauncher } = await import('../daemon/client.js');
  const problem = autostart.autostartProblem(installedLauncher());
  const yes = !problem && (flags.values.has('autostart') || (await confirmYes(question)));
  if (yes) {
    const refused = autostart.installAutostart({
      context: context.id,
      launcher: installedLauncher()!,
      env: autostart.serviceEnv(),
      log: join(context.dirs.state, 'launchd.log'),
    });
    if (refused) out(`MyPi starts at your next login. macOS did not load it now: ${refused}`);
    else out((await startsAtLogin(context)) ?? 'MyPi now starts when you log in.');
  } else if (problem && flags.values.has('autostart')) out(`Not set to start at login: ${problem}`);
}
/** Stop starting at login, once nothing needs it any more. True: it did, and does not now. */
export async function endAutostart(context: ResolvedContext, stillNeeded: boolean) {
  const autostart = await import('@mypi/remote');
  if (stillNeeded || !autostart.hasAutostart(context.id)) return false;
  autostart.removeAutostart(context.id);
  return true;
}
