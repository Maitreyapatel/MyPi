// `mypi session host` (internal, 0.18): runs one Pi session started from a browser, in the project
// folder, until it is ended. Pi runs in RPC mode with the MyPi extension, which registers the
// session like a terminal one, so watching and typing work the same way. This process is Pi's RPC
// client: it answers Pi's dialogs with the browser's answers, and stops a turn (clearing what was
// queued). It outlives the background service handing over to a new one: it reconnects.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HOST_CHANNEL, ipcChannel, plainText, type Channel, type Frame } from '@mypi/shared';
import type { ResolvedContext } from './context.js';
import { installedLauncher } from './daemon/client.js';
import { piArgs } from './launch.js';
import { piEnv } from './pi.js';

export interface HostOptions {
  id: string;
  /** Continue this session file instead of starting a new session. */
  file?: string | undefined;
  model?: string | undefined;
  approvals?: boolean;
}
/** A dialog nobody answered is cancelled after this. */
const DIALOG = 10 * 60_000;
/** Without any background service this long, the session ends. */
const ALONE = 24 * 3_600_000;
const LOG_MAX = 1024 * 1024;
const ANSWERED = new Set(['select', 'confirm', 'input', 'editor']);
export async function sessionHost(context: ResolvedContext, options: HostOptions) {
  const dir = join(context.dirs.state, 'session-hosts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logFile = join(dir, `${options.id}.log`);
  const log = (line: string) => {
    try {
      if (statSync(logFile).size > LOG_MAX) renameSync(logFile, `${logFile}.1`);
    } catch {
      /* no log yet */
    }
    appendFileSync(logFile, `${new Date().toISOString()} ${plainText(line).slice(0, 2000)}\n`, {
      mode: 0o600,
    });
  };
  const args = await piArgs(context, [
    '--mode',
    'rpc',
    ...(options.file ? ['--session', options.file] : ['--session-id', options.id]),
    ...(options.model ? ['--model', options.model] : []),
  ]);
  const env: NodeJS.ProcessEnv = {
    ...piEnv(),
    PI_CODING_AGENT_DIR: context.dirs.agent,
    MYPI_SOCKET: context.dirs.socket,
    MYPI_CONTEXT: context.id,
    MYPI_LAUNCHER: installedLauncher() ?? '',
    MYPI_SESSION_HOST: options.id,
    ...(options.approvals ? { MYPI_APPROVALS: '1' } : {}),
  };
  // What only the background service (and its login item) uses.
  delete env.MYPI_PIDFILE;
  delete env.MYPI_AUTOSTART;
  log(`starting Pi for session ${options.id}${options.file ? ' (continued)' : ''}`);
  const pi = spawn(process.execPath, args, {
    cwd: process.cwd(),
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = 0;
  pi.stderr.on('data', (chunk: Buffer) => {
    if (stderr > LOG_MAX) return;
    stderr += chunk.length;
    log(`pi: ${chunk.toString('utf8').trim()}`);
  });
  const rpc = (command: Record<string, unknown>) => {
    if (!pi.stdin.destroyed) pi.stdin.write(`${JSON.stringify(command)}\n`);
  };
  // Dialogs Pi waits on: forwarded to the browser; cancelled when nobody answers in time.
  const dialogs = new Map<string, ReturnType<typeof setTimeout>>();
  let channel: Channel | null = null;
  const send = (frame: Frame) => channel?.send(frame) ?? false;
  const onRecord = (record: Record<string, unknown>) => {
    if (record.type !== 'extension_ui_request') return;
    const id = String(record.id ?? '');
    const method = String(record.method ?? '');
    if (!ANSWERED.has(method)) {
      if (method === 'notify')
        send({ type: 'notice', text: plainText(String(record.message ?? '')).slice(0, 500) });
      return;
    }
    dialogs.set(
      id,
      setTimeout(() => {
        dialogs.delete(id);
        rpc({ type: 'extension_ui_response', id, cancelled: true });
        send({ type: 'dialog-done', dialog: id, why: 'No answer in time.' });
      }, DIALOG),
    );
    send({
      type: 'dialog',
      dialog: id,
      method,
      title: plainText(String(record.title ?? '')).slice(0, 300),
      ...(Array.isArray(record.options)
        ? {
            options: (record.options as unknown[])
              .map((o) => plainText(String(o)).slice(0, 200))
              .slice(0, 50),
          }
        : {}),
      ...(typeof record.message === 'string'
        ? { message: plainText(record.message).slice(0, 2000) }
        : {}),
      ...(typeof record.placeholder === 'string'
        ? { placeholder: plainText(record.placeholder).slice(0, 200) }
        : {}),
      ...(typeof record.prefill === 'string'
        ? { prefill: plainText(record.prefill).slice(0, 20_000) }
        : {}),
    });
  };
  // Pi's stdout: one JSON record per LF-terminated line (never split on other line breaks).
  let buffer = '';
  pi.stdout.setEncoding('utf8');
  pi.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf('\n')) >= 0; ) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!line.trim()) continue;
      try {
        onRecord(JSON.parse(line) as Record<string, unknown>);
      } catch {
        /* not a record */
      }
    }
    if (buffer.length > 8 * 1024 * 1024) buffer = '';
  });
  let ending = false;
  const end = (why: string) => {
    if (ending) return;
    ending = true;
    log(`ending: ${why}`);
    // Closing stdin is Pi's orderly stop; then a signal to its group, then a kill.
    pi.stdin.end();
    setTimeout(() => pi.kill('SIGTERM'), 10_000).unref();
    setTimeout(() => pi.kill('SIGKILL'), 15_000).unref();
  };
  const onFrame = (frame: Frame) => {
    const reply = (fields: Record<string, unknown>) =>
      send({ type: 'reply', id: frame.id, ...fields });
    if (frame.type === 'stop') {
      // In RPC mode Pi would run what was queued after a stop: clear it first.
      rpc({ type: 'clear_queue' });
      rpc({ type: 'abort' });
      return reply({ ok: true });
    }
    if (frame.type === 'end') {
      reply({ ok: true });
      return end(plainText(String(frame.why ?? 'ended from the dashboard')));
    }
    if (frame.type === 'answer') {
      const id = String(frame.dialog ?? '');
      const timer = dialogs.get(id);
      if (!timer) return reply({ ok: false, error: 'That was already answered.' });
      clearTimeout(timer);
      dialogs.delete(id);
      rpc({
        type: 'extension_ui_response',
        id,
        ...(frame.cancelled === true
          ? { cancelled: true }
          : typeof frame.confirmed === 'boolean'
            ? { confirmed: frame.confirmed }
            : { value: String(frame.value ?? '') }),
      });
      send({ type: 'dialog-done', dialog: id, why: 'Answered.' });
      return reply({ ok: true });
    }
  };
  // The channel to the background service: reconnects (a hand-over, a restart).
  let alone = Date.now();
  let wait = 200;
  const connect = async () => {
    if (ending) return;
    try {
      const opened = await ipcChannel(context.dirs.socket, HOST_CHANNEL);
      if (!opened) throw new Error('this background service has no session hosts');
      channel = opened;
      wait = 200;
      alone = Date.now();
      opened.onFrame(onFrame);
      opened.onClose(() => {
        if (channel === opened) channel = null;
        alone = Date.now();
        later();
      });
      opened.send({
        type: 'host-hello',
        session: options.id,
        pid: process.pid,
        piPid: pi.pid ?? 0,
      });
    } catch {
      if (Date.now() - alone > ALONE) return end('no background service for a day');
      later();
    }
  };
  const later = () => {
    if (ending) return;
    setTimeout(() => void connect(), wait).unref();
    wait = Math.min(wait * 2, 30_000);
  };
  void connect();
  const exited = new Promise<number>((resolve) =>
    pi.once('exit', (code, signal) => {
      log(`Pi exited (${code ?? signal})`);
      resolve(code ?? 0);
    }),
  );
  const code = await exited;
  send({ type: 'host-exit', session: options.id, code });
  (channel as Channel | null)?.close();
  for (const timer of dialogs.values()) clearTimeout(timer);
  return code;
}
