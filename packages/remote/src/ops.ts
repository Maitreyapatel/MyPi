// What a paired browser may ask this memory to do, decided here on the computer. Every route the
// local page can call is listed once: `read`, `change` (notes, settings), `run` (starts work or
// tells agents what to do: notified and logged), or `never` (things only for the person at this
// computer). `view` mode allows `read`; `full` allows all but `never`.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  findSecret,
  STANDING_POLICIES,
  UserError,
  validatePatch,
  type OpClass,
  type RemoteMode,
} from '@mypi/shared';
import { maskLive, maskStrings } from './mask.js';

/** Every route the local page may call, and its class (a function when the body decides). */
export const OPS: Record<string, OpClass | ((args: Record<string, unknown>) => OpClass)> = {
  status: 'read',
  home: 'read',
  'home/summary': 'change', // writes the summary and may send it as an alert
  today: 'read',
  'memory/list': 'read',
  'memory/get': 'read',
  // A search logged under an agent's session (0.27) writes a recall row. Only that agent's own
  // MCP server asks for it, on this computer; a page's search stays a read.
  'memory/search': (args) =>
    args.session === undefined && args.agent === undefined ? 'read' : 'never',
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
  'memory/here': 'change',
  'memory/share': 'change',
  'memory/team-wide': 'change',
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
  // 0.29: runs the spec's setup and metric in a copy of the repository.
  'research/check': 'run',
  'research/launch': 'run',
  // 0.32: runs the repository's own tests and benchmarks in a copy, to find goals.
  'research/goals': 'run',
  // 0.32: writes the sample project to ~/mypi-sample and makes it a git repository.
  'research/sample': 'run',
  'research/plan': (args) => (args.op === 'add' ? 'run' : 'change'),
  'research/hosts/list': 'read',
  'research/pr': 'never', // pushes code and opens a pull request in the person's name
  'research/hosts/test': 'never',
  'research/hosts/add': 'never',
  'research/hosts/remove': 'never',
  // 0.30: a project's record of what was tried.
  'research/tried': 'read',
  // 0.31: watches (ADR 0010). Adding one, measuring now and Investigate it run commands here.
  'research/watches': 'read',
  'research/watch': 'run',
  'research/watch/now': 'run',
  'research/watch/investigate': 'run',
  'research/watch/remove': 'change',
  'research/watch/accept': 'change',
  'chat/list': 'read',
  // 0.18: the Pi coding sessions on this computer (watching is reading).
  'sessions/list': 'read',
  'sessions/get': 'read',
  'sessions/output': 'read',
  'sessions/models': 'read',
  'sessions/projects': 'read',
  // Starting or continuing a session sets an agent to work in a project folder.
  'sessions/new': 'run',
  'sessions/continue': 'run',
  // Ending one (started from a browser) stops it; answering its dialog tells it what to do.
  'sessions/end': 'change',
  'sessions/answer': 'run',
  // Typing into a session tells its agent what to do; Stop and alerts protect, so they change.
  'sessions/send': 'run',
  'sessions/stop': 'change',
  'sessions/notify': 'change',
  // Turning approvals on protects; off lets the agent act without asking.
  'sessions/approvals': (args) => (args.on === true ? 'change' : 'run'),
  // Allowing a command lets it run; blocking it protects.
  'sessions/approve': (args) => (args.allow === true ? 'run' : 'change'),
  // 0.33: the evidence of the work in a folder. It reads git and memory, and writes nothing.
  'evidence/get': 'read',
  // 0.33: a project's answer to "post evidence on pull requests?", and the cards waiting.
  'evidence/choice': 'read',
  'evidence/choices': 'read',
  'evidence/pending': 'read',
  // Sends the card of the work, where the person said yes for that project.
  'evidence/post': 'change',
  // The answer decides what leaves the computer: only the person at it gives it.
  'evidence/choose': 'never',
  // A repeat runs code from a pull request: only a person in a terminal at this computer starts
  // one, so a browser may neither read the card for it nor send what it measured.
  'evidence/card': 'never',
  'evidence/repeat': 'never',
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
  // 0.35: a teammate's page, from what they shared where you both read.
  'team/person': 'read',
  'team/digest': 'read',
  'team/handbook': 'read',
  'team/handbook/add': 'change',
  // Can't be undone, and into a team's project it shares notes: chosen at this computer (0.25).
  'team/merge': 'never',
  'team/merge/preview': 'never', // the list for that question (0.35.7): asked where it can be answered
  'team/handoffs': 'read',
  'team/handoff/dismiss': 'change',
  'team/steer': 'run', // lets teammates' suggestions reach a run's agents
  // 0.35: Your MyPi. A paired browser may read it, edit the page's text and ask for a first draft
  // (a model call). Who gets what is chosen at this computer, as with evidence/choose. That goes
  // for looking too: what a rule would open is a list of private notes.
  'team/agent': 'read',
  'team/agent/page': 'change',
  'team/agent/draft': 'run',
  'team/agent/switch': 'never',
  'team/agent/use': 'never',
  'team/agent/allow': 'never',
  'team/agent/disallow': 'never',
  'team/agent/opened': 'never', // that a rule came from another computer is said at this one only
  // 0.35: threads with teammates. A paired browser is the person's own: it reads a draft as it reads
  // their private notes, and may ask, answer and send. Nothing here runs an agent on this computer.
  // A second look at an answer that went by itself (STEP3 A3b) is a draft too, but no event tells of
  // one (feeds.ts): the server would see when it came.
  'threads/list': 'read',
  'threads/get': 'read',
  'threads/people': 'read',
  'threads/answers': 'read',
  'threads/ask': 'change',
  'threads/request': 'change',
  'threads/reply': 'change',
  'threads/send': 'change',
  'threads/drop': 'change',
  'threads/state': 'change',
  'threads/takeback': 'change',
  'threads/delete': 'change',
  'threads/seen': 'change',
  // A teammate's request (STEP3 A9): a paired browser reads its plan. Whether work starts on this
  // computer, and how, is said only at this computer.
  'threads/plan': 'read',
  'threads/plan/make': 'never',
  'threads/plan/save': 'never',
  'threads/start': 'never',
  'threads/decline': 'never',
  // 0.36: a team's board. A paired browser is the person's own, and does what they do on the dashboard's board too.
  'goals/board': 'read',
  'goals/get': 'read',
  'goals/add': 'change',
  'goals/act': 'change',
  'goals/follow': 'change',
  'goals/delete': 'change',
  'goals/proposal': 'change',
  'goals/start': 'run', // a run of its own on this computer, as research/launch
  'goals/check': 'run', // its command once, in a copy
  // 0.36: names of files for the heads-up. Whether they leave this computer is said only here.
  'files/state': 'read',
  'files/yes': 'never',
  // 0.38: experts. What one knows is notes of this computer, read as Knowledge reads them; saying yes is a change.
  experts: 'read',
  'experts/one': 'read',
  'experts/change': 'change',
  'experts/take-out': 'change',
  'cloud/status': 'read',
  'cloud/screen': 'read',
  'cloud/link': 'change',
  'cloud/me': 'never', // what leaves this computer is chosen here, as with cloud-sync-me
  'agents/status': 'read',
  'agents/connect': 'never', // changes Claude Code and Codex on this computer
  'sources/preview': 'never', // reads other agents' transcripts here
  'sources/backfill': 'never',
  // 0.40: an import reads transcripts of this computer and shows what they said: never from MyPi Cloud.
  'import/status': 'never',
  'import/look': 'never',
  'import/start': 'never',
  'import/pause': 'never',
  'import/preview': 'never',
  'import/keep': 'never',
  'import/drop': 'never',
  'import/forget': 'never',
  'notify/test': 'never',
};
export { STANDING_POLICIES };
const HIDDEN = ['ntfyToken', 'ntfyTopic'];
/** Arguments that name a folder on this computer. */
const PATHS = ['cwd', 'repo', 'root', 'dir', 'path', 'file'];
/**
 * Routes whose text the browser edits and sends back: not masked (specs; notes are masked when
 * saved). A page of Your MyPi (0.35) holds no secret when it is saved, and a mark in it would be.
 */
const EDITABLE = new Set([
  'research/specs',
  'research/get',
  'research/parse-spec',
  'team/agent',
  'team/agent/page',
  'team/agent/draft',
]);
/** Calls that may take minutes: a model's answer, or commands run in a copy of a repository. */
const SLOW = new Set([
  'memory/curate',
  'chat/send',
  'research/check',
  'research/goals',
  'team/agent/draft',
  'goals/start',
  'goals/check',
]);
/** How long a call may run here before it answers. */
export const opTime = (op: string) => (SLOW.has(op) ? 600_000 : 60_000);
/**
 * Ops that type into a Pi session or start one (0.18). They also need the computer's own yes to
 * sessions (`mypi remote sessions on`), since an agent then runs commands as the person.
 */
export function needsSessions(op: string, args: Record<string, unknown>): boolean {
  if (['sessions/send', 'sessions/new', 'sessions/continue', 'sessions/answer'].includes(op))
    return true;
  // Turning approvals off, and allowing a command, also let an agent act without asking.
  if (op === 'sessions/approvals') return args.on !== true;
  if (op === 'sessions/approve') return args.allow === true;
  return false;
}
export const classOf = (op: string, args: Record<string, unknown>): OpClass | null => {
  // A feed (`feed/events`, `feed/session`): reading, as the page would with a call.
  if (/^feed\/[a-z][a-z-]{0,30}$/.test(op)) return 'read';
  const rule = OPS[op];
  return rule === undefined ? null : typeof rule === 'function' ? rule(args) : rule;
};
/** How an op is written in this computer's log of what browsers did (`remote.log`). A name that would
 * tell that a thread had a draft (0.35) is not in it: what was done in a thread reads the same. */
export const loggedOp = (op: string): string =>
  ['threads/send', 'threads/drop', 'threads/reply', 'threads/plan'].includes(op) ? 'threads' : op;
/** What a browser may do in a mode: the ops it is offered (sent to the server for the dashboard). */
export function offeredOps(mode: RemoteMode, sessions = false): string[] {
  if (mode === 'off') return [];
  return Object.keys(OPS).filter((op) => {
    const rule = OPS[op]!;
    const cls = typeof rule === 'function' ? rule({}) : rule;
    if (cls === 'never') return false;
    if (!sessions && needsSessions(op, {})) return false;
    // An op whose class depends on its body is offered when its plain form is.
    return mode === 'full' || cls === 'read';
  });
}
/**
 * A path with its links resolved, so `project/link -> /etc` cannot pass as inside a project. A
 * path that does not exist yet keeps its missing end on the resolved folder above it.
 */
export function realPath(path: string): string {
  let rest = '';
  let here = resolve(path);
  while (!existsSync(here)) {
    const up = dirname(here);
    if (up === here) return resolve(path);
    rest = rest ? join(basename(here), rest) : basename(here);
    here = up;
  }
  try {
    const real = realpathSync(here);
    return rest ? join(real, rest) : real;
  } catch {
    return resolve(path);
  }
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
  options: { sessions?: boolean } = {},
): string | null {
  const cls = classOf(op, args);
  if (!cls) return 'This computer does not offer that here.';
  if (cls === 'never') return 'Only the person at this computer can do that.';
  if (mode === 'off') return 'Remote use is off on this computer.';
  if (mode === 'view' && cls !== 'read') return 'This computer allows viewing only.';
  if (needsSessions(op, args) && !options.sessions)
    return 'Typing into sessions is off on this computer. Turn it on there: mypi remote sessions on';
  if (op === 'memory/settings' && args.patch && typeof args.patch === 'object') {
    // Checked on the stored names, so a command-line name cannot slip past.
    let clean: Record<string, unknown>;
    try {
      clean = validatePatch(args.patch as Record<string, unknown>);
    } catch (error) {
      return (error as Error).message;
    }
    const policy = Object.keys(clean).find((key) =>
      (STANDING_POLICIES as readonly string[]).includes(key),
    );
    if (policy) return 'That setting can only be changed at this computer.';
  }
  const roots = PATHS.some((name) => typeof args[name] === 'string')
    ? knownRoots().map(realPath)
    : [];
  for (const name of PATHS) {
    const value = args[name];
    if (typeof value !== 'string') continue;
    const path = realPath(value);
    if (!roots.some((root) => path === root || path.startsWith(root + sep)))
      return 'That folder is not a project this memory knows.';
  }
  // Text written from elsewhere must not carry secrets, nor the mask that hid one. Only the text
  // that is written is checked (the spec and its files), never the folder it goes to. A spec sent
  // to be checked is run here, so it is held to the same.
  if (op === 'research/launch' || op === 'research/parse-spec' || op === 'research/check') {
    const files = Array.isArray(args.files) ? (args.files as { content?: unknown }[]) : [];
    const written = [args.text, ...files.map((f) => f?.content)].filter(
      (t): t is string => typeof t === 'string',
    );
    if (written.some((t) => t.includes('[redacted') || findSecret(t)))
      return 'That text seems to hold a secret (or a masked one). Remove it first.';
  }
  return null;
}
/** Today without what is only for the pages at this computer (`TodayItem.here`, 0.35). */
function withoutHere(value: unknown): unknown {
  const feed = value as { needs?: { here?: boolean }[] } | null;
  return Array.isArray(feed?.needs) ? { ...feed, needs: feed.needs.filter((n) => !n.here) } : value;
}
/** Mask what a reply carries: the alert topic and token never; secrets in any display text. */
export function maskResult(op: string, value: unknown): unknown {
  if (op === 'memory/settings' && value && typeof value === 'object') {
    const settings = { ...(value as Record<string, unknown>) };
    for (const key of HIDDEN) if (settings[key]) settings[key] = '(set)';
    return settings;
  }
  if (EDITABLE.has(op)) return value;
  // A coding session's text: the stronger mask (tool output can hold any file's contents). Today
  // carries what sessions wait for, so it gets the same.
  if (op === 'today') return maskLive(withoutHere(value));
  if (op.startsWith('sessions/')) return maskLive(value);
  return maskStrings(value);
}
/** Trim a reply that would not fit the relay (long diffs, transcripts), saying so. */
export function fitResult(value: unknown, max: number): unknown {
  // Bytes, as the relay counts them (a reply in a script with wide letters is larger than its length).
  if (Buffer.byteLength(JSON.stringify(value ?? null)) <= max) return value;
  throw new UserError(
    'That is too large to show remotely.',
    'Open it at the computer, or ask for less (a shorter range).',
    'TOO_LARGE',
  );
}
