import { spawn, spawnSync } from 'node:child_process';
import { piAgentDir, UserError } from '@mypi/shared';
import { piBinary, PI_VERSION } from './launch.js';
import { out } from './output.js';
import { COMMAND } from './version.js';

/** Pi's own commands MyPi passes through (with Pi's folder shared with plain `pi`). */
export const PI_COMMANDS = new Set([
  'install',
  'remove',
  'uninstall',
  'update',
  'list',
  'packages',
  'config',
  'mcp',
]);
/** Run the bundled Pi with these arguments and wait for it, forwarding Ctrl-C. */
export function runPi(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', env });
    const interrupt = () => child.kill('SIGINT');
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}
/** Under MyPi, the bundled Pi never checks for its own updates or reports usage. */
const PI_QUIET = { PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0' } as const;
/**
 * Set those defaults in `env` itself, keeping any value the person set. The background service
 * calls this at startup, because it runs Pi sessions inside its own process.
 */
export function quietPi(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  for (const [key, value] of Object.entries(PI_QUIET)) env[key] ??= value;
  return env;
}
/** Environment for Pi: the shared folder; the bundled Pi never updates itself or reports usage. */
export function piEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return quietPi({ ...base, PI_CODING_AGENT_DIR: piAgentDir(base) });
}
/**
 * `mypi update` updates packages, never Pi itself: Pi is bundled with MyPi. Returns the Pi
 * commands to run in order.
 */
export function piUpdateArgs(rest: string[]): string[][] {
  if (rest.some((a) => ['--self', 'self', 'pi', '--force'].includes(a)))
    throw new UserError(
      `Pi is bundled with MyPi (${PI_VERSION}).`,
      `Update MyPi to get a newer Pi.`,
    );
  if (!rest.length) return [['update', '--extensions']];
  if (rest.includes('--all'))
    return [
      ['update', '--extensions'],
      ['update', '--models'],
    ];
  return [['update', ...rest]];
}
/** `mypi install|remove|list|update|config|mcp …` and `mypi pi …`: Pi's own command line. */
export async function piCommand(command: string, rest: string[]): Promise<number> {
  const binary = await piBinary();
  const env = piEnv();
  if (command === 'pi') return runPi([binary, ...rest], env);
  const runs =
    command === 'update'
      ? piUpdateArgs(rest)
      : [[command === 'packages' ? 'list' : command, ...rest]];
  if (
    command === 'install' &&
    rest.some((a) => a.startsWith('npm:')) &&
    spawnSync('npm', ['--version']).status !== 0
  )
    out(`npm was not found. Node 24 from nodejs.org includes it; npm packages need it.`);
  for (const args of runs) {
    const code = await runPi([binary, ...args], env);
    if (code !== 0) return code;
  }
  if (command === 'install' || command === 'remove' || command === 'uninstall')
    out(`Start a new \`${COMMAND}\` session to load the change.`);
  return 0;
}
