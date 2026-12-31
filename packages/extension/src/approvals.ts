// "Ask before commands and file changes" (0.18), off unless the person turns it on for a session.
// A tool that changes something waits for an answer: from a paired browser (it must name the exact
// arguments it showed, by hash), or here in the terminal. Nothing answering means no: a stop, ten
// minutes, or a minute without the background service blocks the call. This guards against the
// agent, not against the server: whoever runs the page could also answer.
import { createHash, randomUUID } from 'node:crypto';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { plainText, toolLabel, type Frame } from '@mypi/shared';

/** Tools that only read: they never ask. */
const READS = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'memory_search',
  'memory_expert',
  'research_status',
  'evidence_show',
  'team_thread',
  'team_board',
  'team_propose_goal',
]);
const ARGS = 8 * 1024;
const ENTRY = 'mypi.approvals';
export const approvalHash = (args: string) => createHash('sha256').update(args).digest('hex');
interface Pending {
  id: string;
  hash: string;
  decide: (allow: boolean, why: string) => void;
}
export interface ApprovalHost {
  send: (frame: Frame) => boolean;
  connected: () => boolean;
  /** The session waits for an answer (or no longer does). */
  waiting: (label: string | null) => void;
  notice: (text: string) => void;
}
export function registerApprovals(pi: ExtensionAPI, host: ApprovalHost) {
  let on = process.env.MYPI_APPROVALS === '1';
  let save: { on: boolean; by: string } | null = null;
  const pending = new Map<string, Pending>();
  const timeout = () => Number(process.env.MYPI_APPROVAL_MS) || 10 * 60_000;
  const lost = () => Number(process.env.MYPI_APPROVAL_LOST_MS) || 60_000;

  pi.on('session_start', (_event, ctx) => {
    // The last choice saved in this session wins over how it started.
    for (const entry of ctx.sessionManager.getEntries())
      if (entry.type === 'custom' && entry.customType === ENTRY && entry.data)
        on = (entry.data as { on?: boolean }).on === true;
  });
  // Saved between turns, so an entry never lands between a tool call and its result.
  pi.on('turn_end', () => {
    if (!save) return;
    pi.appendEntry(ENTRY, { ...save, at: Date.now() });
    save = null;
  });
  pi.on('tool_call', async (event, ctx) => {
    if (!on || READS.has(event.toolName)) return;
    const text = JSON.stringify(event.input ?? {}, null, 2) ?? '{}';
    const args = plainText(text.length > ARGS ? text.slice(0, ARGS) : text);
    const label = toolLabel(event.toolName, event.input);
    const id = randomUUID();
    const hash = approvalHash(args);
    const outcome = await new Promise<{ allow: boolean; why: string }>((resolve) => {
      const local = new AbortController();
      const timers: ReturnType<typeof setTimeout>[] = [];
      let settled = false;
      const decide = (allow: boolean, why: string) => {
        if (settled) return;
        settled = true;
        local.abort();
        for (const t of timers) clearTimeout(t);
        pending.delete(id);
        resolve({ allow, why });
      };
      pending.set(id, { id, hash, decide });
      host.waiting(label);
      host.send({
        type: 'approval',
        approval: id,
        call: event.toolCallId,
        tool: event.toolName,
        label,
        args,
        // Arguments cut for the page: it cannot see what it would allow, so only Block there.
        cut: text.length > ARGS,
        hash,
        until: Date.now() + timeout(),
      });
      timers.push(setTimeout(() => decide(false, 'No answer in time.'), timeout()));
      // A minute without the background service: nobody can answer from a browser.
      const check = setInterval(() => {
        if (host.connected()) return void (gone = 0);
        gone += 1000;
        if (gone >= lost()) decide(false, 'The dashboard could not be reached.');
      }, 1000);
      let gone = 0;
      timers.push(check as unknown as ReturnType<typeof setTimeout>);
      ctx.signal?.addEventListener('abort', () => decide(false, 'Stopped.'), { once: true });
      // At the terminal, the person can answer here too.
      if (ctx.mode === 'tui' && ctx.hasUI)
        void ctx.ui
          .select(`Allow ${label}?`, ['Allow', 'Block'], { signal: local.signal })
          .then((choice) => {
            if (choice === 'Allow') decide(true, 'Allowed at the terminal.');
            else if (choice === 'Block') decide(false, 'Blocked at the terminal.');
          })
          .catch(() => {});
    });
    host.waiting(null);
    host.send({ type: 'approval-done', approval: id, allow: outcome.allow, why: outcome.why });
    if (outcome.allow) return;
    // Blocked by the person: the agent hears why and carries on. No answer or a stop ends the run.
    const person = outcome.why.startsWith('Blocked');
    return {
      block: true,
      reason: `${outcome.why} (${label})`,
      ...(person ? {} : { terminate: true }),
    };
  });
  return {
    get on() {
      return on;
    },
    /** A browser's answer: it must name the exact arguments it showed. */
    answer(frame: Frame): { ok: boolean; error?: string } {
      const waiting = pending.get(String(frame.approval ?? ''));
      if (!waiting) return { ok: false, error: 'That was already answered.' };
      if (frame.allow === true && frame.hash !== waiting.hash)
        return { ok: false, error: 'That is not what this computer asked about.' };
      const from = plainText(String(frame.from ?? 'the dashboard')).slice(0, 60);
      waiting.decide(
        frame.allow === true,
        frame.allow === true ? `Allowed from ${from}.` : `Blocked from ${from}.`,
      );
      return { ok: true };
    },
    /** Turn asking on or off (from a browser or the local page). */
    set(next: boolean, from: string) {
      on = next;
      save = { on: next, by: from };
      host.notice(`${next ? 'Approvals on' : 'Approvals off'} for this session, from ${from}.`);
      // Turned off: what waits is allowed (the person chose not to be asked).
      if (!next)
        for (const p of [...pending.values()]) p.decide(true, `Approvals turned off from ${from}.`);
    },
    idleSave(ctx: ExtensionContext) {
      if (save && ctx.isIdle()) {
        pi.appendEntry(ENTRY, { ...save, at: Date.now() });
        save = null;
      }
    },
  };
}
