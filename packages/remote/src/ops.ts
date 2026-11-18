// What a paired browser may ask this memory to do, decided here on the computer. Every route the
// local page can call is listed once: `read`, `change` (notes, settings), `run` (starts work or
// tells agents what to do: notified and logged), or `never` (things only for the person at this
// computer). `view` mode allows `read`; `full` allows all but `never`.
import { resolve, sep } from 'node:path';
import { findSecret, UserError, validatePatch, type OpClass, type RemoteMode } from '@mypi/shared';
import { maskStrings } from './mask.js';

/** Every route the local page may call, and its class (a function when the body decides). */
export const OPS: Record<string, OpClass | ((args: Record<string, unknown>) => OpClass)> = {
  status: 'read',
  home: 'read',
  'home/summary': 'change', // writes the summary and may send it as an alert
  'memory/list': 'read',
  'memory/get': 'read',
  'memory/search': 'read',
  'memory/edit': 'change',
  'memory/forget': 'change',
  'memory/pin': 'change',
  'memory/restore': 'change',
  'memory/feedback': 'change',
  'memory/undo': 'change',
  'memory/journal': 'read',
  'memory/last-recall': 'read',
  'memory/episodes': 'read',
  'memory/settings': (args) => (args.patch ? 'change' : 'read'),
  'memory/review': 'change',
  'memory/map': 'read',
  'memory/project': 'read',
  'memory/project/change': 'change',
  'memory/topic/edit': 'change',
  'memory/move': 'change',
  'memory/curate': 'run', // asks the model to reorganise notes
  'memory/curate/undo': 'change',
  'memory/private': 'change',
  'memory/share': 'change',
  'memory/ok': 'change',
  'memory/wrong': 'change',
  'research/list': 'read',
  'research/get': 'read',
  'research/snapshot': 'read',
  'research/stop': 'change',
  'research/pause': 'change',
  'research/resume': 'run',
  'research/confirm': 'run',
  'research/report': 'read',
  'research/log': 'read',
  'research/diff': 'read',
  'research/note': 'run', // tells the agents something
  'research/note/retire': 'change',
  'research/mode': 'run',
  'research/agents': 'run',
  'research/lead': 'run',
  'research/budget': 'run',
  'research/playbook': 'run',
  'research/agent-stop': 'change',
  'research/transcript': 'read',
  'research/events': 'read',
  'research/questions': 'read',
  'research/answer': 'run',
  'research/repos': 'read',
  'research/specs': 'read',
  'research/parse-spec': 'read',
  'research/launch': 'run',
  'research/plan': (args) => (args.op === 'add' ? 'run' : 'change'),
  'research/hosts/list': 'read',
  'research/hosts/test': 'never',
  'research/hosts/add': 'never',
  'research/hosts/remove': 'never',
  'chat/list': 'read',
  'chat/new': 'run', // a setup chat copies the repository
  'chat/lead': 'run',
  'chat/get': 'read',
  'chat/send': 'run',
  'chat/stop': 'change',
  'chat/undo': 'change',
  'chat/decide': 'run',
  'chat/archive': 'change',
  'team/status': 'read',
  'team/view': 'read',
  'team/sync': 'change',
  'team/invite': 'change',
  'team/conflict': 'change',
  'team/suggestion': 'change',
  'team/dismiss': 'change',
  'team/runs': 'read',
  'team/run': 'read',
  'team/comment': 'change',
  'team/direction': 'run',
  'team/experts': 'read',
  'team/digest': 'read',
  'agents/status': 'read',
  'agents/connect': 'never', // changes Claude Code and Codex on this computer
  'sources/preview': 'never', // reads other agents' transcripts here
  'sources/backfill': 'never',
  'notify/test': 'never',
};
/**
 * Settings that decide what leaves this computer, when, or where alerts go: only the person at the
 * computer changes them, and the alert topic and token are never shown elsewhere.
 */
export const STANDING_POLICIES = [
  'cloudSyncAll',
  'teamShareRuns',
  'teamPublishDelay',
  'learnClaudeCode',
  'learnCodex',
  'notifyDesktop',
  'ntfyServer',
  'ntfyTopic',
  'ntfyToken',
  'ntfyDetails',
  'uiPort',
];
const HIDDEN = ['ntfyToken', 'ntfyTopic'];
/** Arguments that name a folder on this computer. */
const PATHS = ['cwd', 'repo', 'root', 'dir', 'path', 'file'];
/** Routes whose text the browser edits and sends back: not masked (specs; notes are masked when saved). */
const EDITABLE = new Set(['research/specs', 'research/get', 'research/parse-spec']);
/** How long a call may run here before it answers (the model can take a while). */
export const opTime = (op: string) =>
  op === 'memory/curate' || op === 'chat/send' ? 600_000 : 60_000;

export const classOf = (op: string, args: Record<string, unknown>): OpClass | null => {
  const rule = OPS[op];
  return rule === undefined ? null : typeof rule === 'function' ? rule(args) : rule;
};
/** What a browser may do in a mode: the ops it is offered (sent to the server for the dashboard). */
export function offeredOps(mode: RemoteMode): string[] {
  if (mode === 'off') return [];
  return Object.keys(OPS).filter((op) => {
    const rule = OPS[op]!;
    const cls = typeof rule === 'function' ? rule({}) : rule;
    if (cls === 'never') return false;
    // An op whose class depends on its body is offered when its plain form is.
    return mode === 'full' || cls === 'read';
  });
}
/**
 * Whether this call may run here, as a refusal in words (null: it may). Checks the mode, the
 * standing policies, and that every folder it names is a project this memory knows.
 */
export function refusal(
  op: string,
  args: Record<string, unknown>,
  mode: RemoteMode,
  knownRoots: () => string[],
): string | null {
  const cls = classOf(op, args);
  if (!cls) return 'This computer does not offer that here.';
  if (cls === 'never') return 'Only the person at this computer can do that.';
  if (mode === 'off') return 'Remote use is off on this computer.';
  if (mode === 'view' && cls !== 'read') return 'This computer allows viewing only.';
  if (op === 'memory/settings' && args.patch && typeof args.patch === 'object') {
    // Checked on the stored names, so a command-line name cannot slip past.
    let clean: Record<string, unknown>;
    try {
      clean = validatePatch(args.patch as Record<string, unknown>);
    } catch (error) {
      return (error as Error).message;
    }
    const policy = Object.keys(clean).find((key) => STANDING_POLICIES.includes(key));
    if (policy) return 'That setting can only be changed at this computer.';
  }
  const roots = PATHS.some((name) => typeof args[name] === 'string') ? knownRoots() : [];
  for (const name of PATHS) {
    const value = args[name];
    if (typeof value !== 'string') continue;
    const path = resolve(value);
    if (!roots.some((root) => path === root || path.startsWith(root + sep)))
      return 'That folder is not a project this memory knows.';
  }
  // Text written from elsewhere must not carry secrets, nor the mask that hid one.
  if (op === 'research/launch' || op === 'research/parse-spec') {
    const text = JSON.stringify(args);
    if (text.includes('[redacted') || findSecret(text))
      return 'That text seems to hold a secret (or a masked one). Remove it first.';
  }
  return null;
}
/** Mask what a reply carries: the alert topic and token never; secrets in any display text. */
export function maskResult(op: string, value: unknown): unknown {
  if (op === 'memory/settings' && value && typeof value === 'object') {
    const settings = { ...(value as Record<string, unknown>) };
    for (const key of HIDDEN) if (settings[key]) settings[key] = '(set)';
    return settings;
  }
  if (EDITABLE.has(op)) return value;
  return maskStrings(value);
}
/** Trim a reply that would not fit the relay (long diffs, transcripts), saying so. */
export function fitResult(value: unknown, max: number): unknown {
  const text = JSON.stringify(value ?? null);
  if (text.length <= max) return value;
  throw new UserError(
    'That is too large to show remotely.',
    'Open it at the computer, or ask for less (a shorter range).',
    'TOO_LARGE',
  );
}
