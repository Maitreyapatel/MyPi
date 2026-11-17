import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from '@mypi/shared';
import type { ResolvedContext } from './context.js';
import { installedLauncher } from './daemon/client.js';
import { modelDefaultArgs, readSettings } from './models.js';
import { piEnv, runPi } from './pi.js';
import { COMMAND } from './version.js';

export const PI_VERSION = '1.3.0';
/** Find the pinned Pi CLI entry point shipped with MyPi. */
export async function piBinary(): Promise<string> {
  let current = dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent')));
  for (;;) {
    try {
      const manifest = JSON.parse(await readFile(join(current, 'package.json'), 'utf8')) as {
        name: string;
        version: string;
        bin?: { pi?: string };
      };
      if (manifest.name === '@earendil-works/pi-coding-agent') {
        if (manifest.version !== PI_VERSION || !manifest.bin?.pi)
          throw new UserError(`MyPi needs Pi ${PI_VERSION}; found ${manifest.version}.`);
        return join(current, manifest.bin.pi);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = dirname(current);
    if (parent === current)
      throw new UserError('The Pi installation bundled with MyPi is missing.', 'Reinstall MyPi.');
    current = parent;
  }
}
export const extensionPath = () => fileURLToPath(import.meta.resolve('@mypi/extension'));

/** Arguments for Pi: MyPi's extension first, then Pi's own resources and your packages. */
export async function piArgs(context: ResolvedContext, userArgs: string[]): Promise<string[]> {
  if (userArgs.includes('--session-dir'))
    throw new UserError('MyPi manages the session directory; drop --session-dir.');
  return [
    await piBinary(),
    '--extension',
    extensionPath(),
    '--session-dir',
    context.dirs.sessions,
    ...modelDefaultArgs(userArgs, readSettings(context.dirs.agent)),
  ];
}
/**
 * Packages listed in Pi's settings but not installed yet (for example after copying settings).
 * Installing them first keeps Pi's startup from failing when it cannot install them itself.
 */
export async function missingPackages(agentDir: string, cwd = process.cwd()): Promise<string[]> {
  try {
    const { DefaultPackageManager, SettingsManager } = await import(
      '@earendil-works/pi-coding-agent'
    );
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
    return manager
      .listConfiguredPackages()
      .filter((p) => p.scope === 'user' && !p.installedPath)
      .map((p) => p.source);
  } catch {
    return [];
  }
}
/** Start interactive Pi for a context, with the MyPi daemon socket in its environment. */
export async function launchPi(
  context: ResolvedContext,
  socket: string,
  userArgs: string[],
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<number> {
  const args = await piArgs(context, userArgs);
  const env: NodeJS.ProcessEnv = {
    ...piEnv(),
    PI_CODING_AGENT_DIR: context.dirs.agent,
    MYPI_SOCKET: socket,
    MYPI_CONTEXT: context.id,
    // The extension starts the background service through it when it stays away.
    MYPI_LAUNCHER: installedLauncher() ?? '',
    ...extraEnv,
  };
  // Only in the terminal UI: print, JSON and RPC modes need a clean stdout.
  const interactive = !userArgs.some((a) => ['--mode', '-p', '--print'].includes(a));
  if (interactive && env.PI_OFFLINE !== '1')
    for (const source of await missingPackages(context.dirs.agent)) {
      process.stderr.write(`Installing ${source} (listed in Pi's settings)…\n`);
      if ((await runPi([args[0]!, 'install', source], env)) !== 0) {
        process.stderr.write(
          `Starting without ${source}; run \`${COMMAND} install ${source}\` when you are online.\n`,
        );
        env.PI_OFFLINE = '1';
      }
    }
  return runPi(args, env);
}
