// A real terminal for tests: a tmux server on a private socket, running one program. Tests that
// need it skip (with the reason) when tmux is not installed.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const haveTmux = spawnSync('tmux', ['-V']).status === 0;
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
export interface Terminal {
  /** Type keys (tmux key names such as `Enter` are sent as such). */
  keys(...keys: string[]): void;
  /** Type text literally, then Enter. */
  line(text: string): void;
  /** What the screen shows now. */
  screen(): string;
  /** Wait until the screen shows `text`. */
  waitFor(text: string | RegExp, ms?: number): Promise<string>;
  title(): string;
  close(): void;
}
/** Run `command` (with `args`) in a new terminal of `width`×`height`, in `cwd` with `env`. */
export function openTerminal(
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; width?: number; height?: number },
): Terminal {
  const server = `mypi-test-${randomBytes(4).toString('hex')}`;
  const tmux = (...rest: string[]) =>
    execFileSync('tmux', ['-L', server, ...rest], { encoding: 'utf8' });
  const env = Object.entries(options.env)
    .map(([key, value]) => `${key}=${quote(value)}`)
    .join(' ');
  const line = `cd ${quote(options.cwd)} && exec env -i ${env} ${[command, ...args].map(quote).join(' ')}`;
  tmux(
    'new-session',
    '-d',
    '-s',
    'main',
    '-x',
    String(options.width ?? 120),
    '-y',
    String(options.height ?? 40),
    line,
  );
  const terminal: Terminal = {
    keys: (...keys) => void tmux('send-keys', '-t', 'main', ...keys),
    line: (text) => {
      tmux('send-keys', '-t', 'main', '-l', text);
      tmux('send-keys', '-t', 'main', 'Enter');
    },
    screen: () => {
      try {
        return tmux('capture-pane', '-t', 'main', '-p');
      } catch {
        return '';
      }
    },
    async waitFor(text, ms = 20_000) {
      const end = Date.now() + ms;
      for (;;) {
        const now = terminal.screen();
        if (typeof text === 'string' ? now.includes(text) : text.test(now)) return now;
        if (Date.now() > end) throw new Error(`The terminal never showed ${String(text)}:\n${now}`);
        await sleep(150);
      }
    },
    title: () => tmux('display', '-p', '-t', 'main', '#{pane_title}').trim(),
    close: () => {
      try {
        tmux('kill-server');
      } catch {
        /* already gone */
      }
    },
  };
  return terminal;
}
