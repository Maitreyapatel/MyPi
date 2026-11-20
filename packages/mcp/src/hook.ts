import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ipc, isOtherAgent } from '@mypi/shared';
import { findDaemon, spawnDaemon } from './daemon.js';

/** The daemon route for each hook event both agents send. */
const ROUTES: Record<string, string> = {
  SessionStart: '/agent/start',
  UserPromptSubmit: '/agent/prompt',
  PreCompact: '/agent/compact',
  // A turn is done (0.23): the Sessions page shows the session idle.
  Stop: '/agent/stop',
  SessionEnd: '/agent/end',
};
const DEADLINE_MS = 900;
async function readStdin(limit = 1024 * 1024): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of process.stdin as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) break;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}
/**
 * `mypi hook <agent>`: Claude Code and Codex run it on SessionStart, UserPromptSubmit, PreCompact
 * and SessionEnd. It asks the daemon for notes and prints them as additional context. It never
 * blocks the agent: any problem, or 900 ms passing, ends it quietly with nothing printed.
 */
export async function runHook(agent: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const started = Date.now();
  const deadline = setTimeout(() => process.exit(0), DEADLINE_MS);
  const handle = findDaemon(env);
  let event = '?';
  let outcome = 'skipped';
  try {
    // Inside a run MyPi itself started (research, a chat, a one-shot call): nothing to add.
    if (!isOtherAgent(agent) || !handle || env.MYPI_HARNESS) return;
    const input = JSON.parse(await readStdin()) as Record<string, unknown>;
    event = String(input.hook_event_name ?? '');
    const route = ROUTES[event];
    if (!route || typeof input.session_id !== 'string') return;
    const body = {
      agent,
      session: input.session_id,
      cwd: typeof input.cwd === 'string' ? input.cwd : process.cwd(),
      ...(typeof input.prompt === 'string' ? { prompt: input.prompt.slice(0, 4000) } : {}),
      ...(typeof input.source === 'string' ? { source: input.source } : {}),
      // 0.23: where its transcript is (to show it live), and whether MyPi's session host runs it
      // (then the host speaks for it, not the hooks).
      ...(typeof input.transcript_path === 'string' ? { transcript: input.transcript_path } : {}),
      ...(env.MYPI_SESSION_HOST ? { host: env.MYPI_SESSION_HOST } : {}),
    };
    try {
      const reply = await ipc<{ context?: string }>(handle.socket, route, body, { timeout: 700 });
      outcome = reply.context ? `context ${reply.context.length} chars` : 'nothing to add';
      if (reply.context)
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: { hookEventName: event, additionalContext: reply.context },
          }),
        );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Not running: start it for the next prompt rather than make this one wait.
      if (code === 'ENOENT' || code === 'ECONNREFUSED') {
        spawnDaemon(handle);
        outcome = 'started the daemon';
      } else outcome = `error ${code ?? (error as Error).message}`.slice(0, 120);
    }
  } catch {
    outcome = 'bad input';
  } finally {
    clearTimeout(deadline);
    if (handle)
      try {
        appendFileSync(
          join(handle.state, 'hooks.log'),
          `${new Date().toISOString()} ${agent} ${event} ${Date.now() - started}ms ${outcome}\n`,
          { mode: 0o600 },
        );
      } catch {
        /* no state folder yet */
      }
  }
}
