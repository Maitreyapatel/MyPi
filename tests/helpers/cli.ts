import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/**
 * The program the tests start. `pnpm check` has just built it and says so: then they run what a release
 * holds, which starts in a third of the time. One test alone runs from the sources, so no build can be old.
 */
export const MYPI = join(
  ROOT,
  'bin',
  process.env.MYPI_TEST_BUILT === '1' ? 'mypi-built' : 'mypi-dev',
);
export interface Env {
  HOME: string;
  MYPI_CONFIG_DIR: string;
  MYPI_DATA_DIR: string;
  [key: string]: string;
}
export function testEnv(root: string, extra: Record<string, string> = {}): Env {
  return {
    PATH: process.env.PATH ?? '',
    HOME: join(root, 'home'),
    MYPI_CONFIG_DIR: join(root, 'config'),
    MYPI_DATA_DIR: join(root, 'data'),
    XDG_RUNTIME_DIR: join(root, 'run'),
    PI_OFFLINE: '1',
    // Tests know no cloud unless they name one: nothing here may reach the real service.
    MYPI_CLOUD_URL: '',
    // Nor the person's Keychain or keyring, nor their desktop (alerts would pop up on a Mac).
    MYPI_TEAM_KEYRING: 'off',
    MYPI_DESKTOP_ALERTS: 'off',
    MYPI_SYNC_TEMP: '1',
    ...extra,
  };
}
/** The Pi folder MyPi shares with plain `pi` (inside the test's HOME). */
export const piDir = (env: Env) => join(env.HOME, '.pi', 'agent');
/** Run the mypi CLI from source and return stdout. */
export function mypi(env: Env, cwd: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(MYPI, args, { env, cwd, timeout: 60_000 }, (error, stdout, stderr) =>
      error
        ? reject(new Error(`${args.join(' ')} failed: ${stderr || error.message}\n${stdout}`))
        : resolve(stdout),
    ),
  );
}
/** Run the mypi CLI from source with something on its stdin (hooks read their event there). */
export function mypiInput(
  env: Env,
  cwd: string,
  input: string,
  ...args: string[]
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(MYPI, args, { env, cwd, timeout: 60_000 }, (error, stdout, stderr) =>
      error
        ? reject(new Error(`${args.join(' ')} failed: ${stderr || error.message}\n${stdout}`))
        : resolve(stdout),
    );
    child.stdin!.end(input);
  });
}
type Record_ = { type: string; [key: string]: unknown };
/** Drive `mypi --mode rpc` (real Pi with the MyPi extension). */
export class PiRpc {
  private child: ChildProcess;
  private buffer = '';
  private listeners = new Set<(r: Record_) => void>();
  stderr = '';
  private counter = 0;
  constructor(env: Env, cwd: string, args: string[] = []) {
    this.child = spawn(MYPI, ['--mode', 'rpc', ...args], {
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout!.setEncoding('utf8');
    this.child.stdout!.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i;
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, i).replace(/\r$/, '');
        this.buffer = this.buffer.slice(i + 1);
        if (!line.trim()) continue;
        try {
          const record = JSON.parse(line) as Record_;
          for (const listener of this.listeners) listener(record);
        } catch {
          /* ignore */
        }
      }
    });
    this.child.stderr!.on('data', (d) => (this.stderr += String(d)));
  }
  waitFor(predicate: (r: Record_) => boolean, timeout = 30_000): Promise<Record_> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(listener);
        reject(new Error(`Timed out waiting for RPC event. stderr: ${this.stderr.slice(-2000)}`));
      }, timeout);
      const listener = (r: Record_) => {
        if (!predicate(r)) return;
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve(r);
      };
      this.listeners.add(listener);
    });
  }
  send(command: Record<string, unknown>) {
    const id = `c${++this.counter}`;
    this.child.stdin!.write(`${JSON.stringify({ id, ...command })}\n`);
    return id;
  }
  async prompt(message: string) {
    const settled = this.waitFor((r) => r.type === 'agent_settled', 60_000);
    this.send({ type: 'prompt', message });
    await settled;
  }
  async command(command: Record<string, unknown>, timeout = 60_000) {
    const id = this.send(command);
    return this.waitFor((r) => r.type === 'response' && r.id === id, timeout);
  }
  async close() {
    this.child.stdin!.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        resolve(undefined);
      }, 5000);
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
  }
}
