import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}
export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  signal?: AbortSignal;
  /** Keep at most this many bytes of each stream (the tail is kept). */
  maxBytes?: number;
  input?: string;
  onData?: (chunk: Buffer) => void;
}
const keepTail = (parts: Buffer[], max: number) => {
  const all = Buffer.concat(parts);
  return all.length > max
    ? `…${all.subarray(all.length - max).toString('utf8')}`
    : all.toString('utf8');
};
let groupFile: string | null = null;
const groups = new Map<number, string>();
/** Process start time from /proc, so a recycled pid is never mistaken for ours. */
const startTime = (pid: number) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
  } catch {
    return '';
  }
};
const saveGroups = () => {
  if (!groupFile) return;
  try {
    writeFileSync(groupFile, [...groups].map(([pid, t]) => `${pid} ${t}`).join('\n'), {
      mode: 0o600,
    });
  } catch {
    /* best effort */
  }
};
/**
 * Record every process group this process starts in `file`, so a restarted coordinator can kill
 * leftovers from a crashed one. Kills the groups listed by the previous owner first.
 */
export function trackProcessGroups(file: string) {
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const [id, started] = line.split(' ');
      const pid = Number(id);
      if (pid > 1 && started && startTime(pid) === started)
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* gone */
        }
    }
  } catch {
    /* no file yet */
  }
  groupFile = file;
  saveGroups();
}
/** Run a process in its own group; timeouts and aborts kill the whole group. Never throws on exit code. */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    // An abort event is not replayed for listeners attached after cancellation.
    // Match a killed process without starting one or touching process-group state.
    if (options.signal?.aborted) {
      resolve({ code: 137, stdout: '', stderr: '', timedOut: false, durationMs: 0 });
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    if (child.pid && groupFile) {
      groups.set(child.pid, startTime(child.pid));
      saveGroups();
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const timer = options.timeout
      ? setTimeout(() => ((timedOut = true), kill()), options.timeout)
      : undefined;
    const onAbort = () => kill();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const max = options.maxBytes ?? 256 * 1024;
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      options.onData?.(chunk);
      target.push(chunk);
      let size = target.reduce((n, b) => n + b.length, 0);
      while (size > max * 2 && target.length > 1) size -= target.shift()!.length;
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.once('error', (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.once('close', (code, signal) => {
      if (child.pid && groups.delete(child.pid)) saveGroups();
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        code: code ?? (signal ? 128 + 9 : 1),
        stdout: keepTail(out, max),
        stderr: keepTail(err, max),
        timedOut,
        durationMs: Date.now() - started,
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.input);
  });
}
