import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ipc, isOtherAgent, RECALL_CLOSE, RECALL_OPEN } from '@mypi/shared';
import { findDaemon, spawnDaemon, type DaemonHandle } from './daemon.js';
import { editPaths } from './edit-paths.js';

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
/**
 * Before an editing tool runs (0.34): MyPi's matcher lets only editing tools through. The hook adds
 * the team rules for the files and lets the tool go on as it would: it never answers for the
 * person's approval of the edit.
 */
const EDIT_EVENT = 'PreToolUse';
/** All the time the edit hook may take from its start (tests change it with MYPI_EDIT_HOOK_MS). */
const EDIT_LIMIT_MS = 400;
const editLimit = (env: NodeJS.ProcessEnv) => {
  const ms = Number(env.MYPI_EDIT_HOOK_MS);
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 5000) : EDIT_LIMIT_MS;
};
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
 * The team rules for the files an edit changes, as the agent's added context, and from 0.36 that a
 * teammate's agent changed one of them lately. Only their paths go to the daemon. A daemon that is
 * not running is not started here: the next prompt starts it.
 */
async function rulesAtEdit(
  agent: string,
  input: Record<string, unknown>,
  handle: DaemonHandle,
  ms: number,
): Promise<string> {
  const paths = editPaths(input);
  if (!paths.length || typeof input.session_id !== 'string') return 'no paths';
  try {
    const reply = await ipc<{ text?: string | null; rules?: string[]; headsUp?: string | null }>(
      handle.socket,
      '/rules/at',
      {
        agent,
        session: input.session_id,
        cwd: typeof input.cwd === 'string' ? input.cwd : process.cwd(),
        paths,
      },
      // The hook's own limit ends it first; this only closes a call that hangs.
      { timeout: ms + 100 },
    );
    const text = [reply.text, reply.headsUp].filter(Boolean).join('\n');
    if (!text) return 'no rules';
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: EDIT_EVENT,
          additionalContext: `${RECALL_OPEN}\n${text}\n${RECALL_CLOSE}`,
        },
      }),
    );
    return `rules ${reply.rules?.length ?? 0}${reply.headsUp ? ', a heads-up' : ''}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ECONNREFUSED'
      ? 'no daemon'
      : `error ${code ?? (error as Error).message}`.slice(0, 120);
  }
}
/**
 * `mypi hook <agent>`: Claude Code and Codex run it on SessionStart, UserPromptSubmit, PreCompact,
 * Stop and SessionEnd, and from 0.34 before an editing tool (PreToolUse). It asks the daemon for
 * notes or team rules and prints them as additional context. It never blocks the agent: any
 * problem, or 900 ms passing (400 ms before an edit), ends it quietly with nothing printed.
 */
export async function runHook(agent: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const started = Date.now();
  let deadline = setTimeout(() => process.exit(0), DEADLINE_MS);
  const handle = findDaemon(env);
  let event = '?';
  let outcome = 'skipped';
  const note = () => {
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
  };
  try {
    // Inside a run MyPi itself started (research, a chat, a one-shot call): nothing to add.
    if (!isOtherAgent(agent) || !handle || env.MYPI_HARNESS) return;
    const input = JSON.parse(await readStdin()) as Record<string, unknown>;
    event = String(input.hook_event_name ?? '');
    if (event === EDIT_EVENT) {
      // Its own, shorter limit, from the hook's start. Giving up is noted in the log.
      clearTimeout(deadline);
      const left = editLimit(env) - (Date.now() - started);
      deadline = setTimeout(
        () => {
          outcome = 'gave up';
          note();
          process.exit(0);
        },
        Math.max(0, left),
      );
      if (left > 0) outcome = await rulesAtEdit(agent, input, handle, left);
      return;
    }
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
    // An edit is logged only when it got rules or something went wrong: edits come often.
    if (event !== EDIT_EVENT || !['no paths', 'no rules'].includes(outcome)) note();
  }
}
