import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Coding agents MyPi learns from, works inside and can run. Pi sessions are MyPi's own. */
export type Agent = 'pi' | 'claude-code' | 'codex';
export const OTHER_AGENTS = ['claude-code', 'codex'] as const;
export type OtherAgent = (typeof OTHER_AGENTS)[number];
export interface AgentInfo {
  label: string;
  /** The command on PATH. */
  binary: string;
  /** Session ids of this agent in MyPi: `claude:<uuid>`, `codex:<id>`. */
  prefix: string;
  /** The memory setting that turns learning from its sessions on, and its CLI name. */
  learnKey: 'learnClaudeCode' | 'learnCodex';
  learnSetting: string;
  /** What to do after `mypi connect`. */
  after: string;
  /**
   * The oldest version MyPi runs (sessions, research, chats). Protocol samples in
   * tests/fixtures/agents come from it. Memory (hooks, tools, learning) works with any version.
   */
  floor: string;
  /** How to continue a session in a terminal. */
  resume: (id: string) => string;
}
export const AGENTS: Record<OtherAgent, AgentInfo> = {
  'claude-code': {
    label: 'Claude Code',
    binary: 'claude',
    prefix: 'claude:',
    learnKey: 'learnClaudeCode',
    learnSetting: 'learn-from-claude-code',
    after: 'Start a new Claude Code session to use it.',
    floor: '2.1.327',
    resume: (id) => `claude --resume ${id}`,
  },
  codex: {
    label: 'Codex',
    binary: 'codex',
    prefix: 'codex:',
    learnKey: 'learnCodex',
    learnSetting: 'learn-from-codex',
    after:
      'Codex asks you to review new hooks before they run: start codex and trust MyPi’s hooks when it says hooks need review.',
    floor: '0.163.0',
    resume: (id) => `codex resume ${id}`,
  },
};
export const AGENT_LABEL: Record<Agent, string> = {
  pi: 'Pi',
  'claude-code': AGENTS['claude-code'].label,
  codex: AGENTS.codex.label,
};
export const isOtherAgent = (value: unknown): value is OtherAgent =>
  OTHER_AGENTS.includes(value as OtherAgent);
/**
 * A run's checker or model as people read it (0.31): `claude-code/default` → Claude Code,
 * `codex/gpt-6.2-sol` → Codex gpt-6.2-sol, `pi` → Pi, a Pi model as it is.
 */
export function agentRefLabel(ref: string): string {
  if (ref === 'pi') return AGENT_LABEL.pi;
  const [provider, ...rest] = ref.split('/');
  const model = rest.join('/');
  return isOtherAgent(provider)
    ? `${AGENT_LABEL[provider]}${model && model !== 'default' ? ` ${model}` : ''}`
    : ref;
}
/** A session id for another agent's session (`claude:<uuid>`, `codex:<uuid>`). */
export const agentSessionId = (agent: OtherAgent, id: string) => `${AGENTS[agent].prefix}${id}`;
/** The agent's own id for one of its sessions in MyPi (`claude:abc` → `abc`). */
export const agentOwnId = (id: string) => id.replace(/^(claude|codex):/, '');
/** Which agent a session id, or a note source (`session:<id>`, `tool:<agent>`), came from. */
export function agentOf(ref: string | null | undefined): Agent | null {
  if (!ref) return null;
  const id = ref.replace(/^session:/, '');
  for (const agent of OTHER_AGENTS)
    if (id.startsWith(AGENTS[agent].prefix) || ref === `tool:${agent}`) return agent;
  return ref.startsWith('session:') ? 'pi' : null;
}
/**
 * The session a research run's memory searches are logged under (0.33): `research:<run id>`, one
 * for the whole run, not one a lane. It names no session file and no agent of a person's: it only
 * keys the run's rows in the recall log, as a run's notes carry the source `research:<run id>`.
 */
export const RUN_SESSION_PREFIX = 'research:';
/** The name a run's rows go by where the recall log is counted for each agent. */
export const RUN_AGENT = 'research';
export const runSessionId = (run: string) => `${RUN_SESSION_PREFIX}${run}`;
export const isRunSession = (session: string) => session.startsWith(RUN_SESSION_PREFIX);
/** Where each agent keeps its own files (its config home) and its session transcripts. */
export function agentHomes(env: NodeJS.ProcessEnv = process.env) {
  const home = env.HOME ?? homedir();
  const claude = resolve(env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  const codex = resolve(env.CODEX_HOME ?? join(home, '.codex'));
  return {
    'claude-code': {
      home: claude,
      sessions: join(claude, 'projects'),
      // Its global config (MCP servers) sits next to the folder, or inside a chosen one.
      config: env.CLAUDE_CONFIG_DIR ? join(claude, '.claude.json') : join(home, '.claude.json'),
    },
    codex: { home: codex, sessions: join(codex, 'sessions'), config: join(codex, 'config.toml') },
  } satisfies Record<OtherAgent, { home: string; sessions: string; config: string }>;
}
/**
 * The environment for a program MyPi starts (an agent, or MyPi again): without the variables of
 * the Claude Code session MyPi may itself run in, which would tie the child to that session.
 * `MYPI_HARNESS` tells MyPi's own hooks and tools inside that they run under MyPi.
 */
export function childEnv(env: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}) {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env))
    if (!/^(CLAUDECODE|CLAUDE_CODE_\w+|CLAUDE_PID|CLAUDE_EFFORT)$/.test(key)) out[key] = value;
  return { ...out, ...extra };
}
/** Notes cited in an answer: `[m:12]` → `m:12`, each once. */
export const citedRefs = (text: string) => [
  ...new Set([...text.matchAll(/\[(m:\d+)\]/g)].map((m) => m[1]!)),
];
const FILLER = new Set([
  'the',
  'and',
  'yes',
  'okay',
  'thanks',
  'thank',
  'please',
  'you',
  'that',
  'this',
  'now',
]);
/**
 * When Claude Code and Codex get the session brief: at session start (before 0.24) or with the first
 * message, as Pi does. The daemon's hook routes and `mypi memory eval --replay` both follow it.
 */
export const HOOK_BRIEF: 'start' | 'prompt' = 'prompt';
/** Words that carry meaning; a short follow-up ("thanks!", "yes do it") gets no new recall. */
export const contentWords = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !FILLER.has(w)).length;
/** The marker around notes MyPi adds to another agent's prompt; transcripts drop what is inside. */
export const RECALL_OPEN = '<mypi-recall>';
export const RECALL_CLOSE = '</mypi-recall>';
export const stripRecall = (text: string) =>
  text.replace(/<mypi-recall>[\s\S]*?<\/mypi-recall>\s*/g, '');
/**
 * The last line of a first prompt's notes when the team has rules the session was not given
 * (0.34): "12 more team rules. Search memory when you work in a new area." It is no note.
 */
export const moreRules = (n: number) =>
  `${n} more team rule${n === 1 ? '' : 's'}. Search memory when you work in a new area.`;
export const isMoreRules = (line: string) =>
  /^\d+ more team rules?\. Search memory when you work in a new area\.$/.test(line);
/** ", in Claude Code" for a hit from another agent's session; nothing for Pi's own. */
export const agentNote = (agent: string | undefined) =>
  agent && agent !== 'pi' && agent in AGENT_LABEL ? `, in ${AGENT_LABEL[agent as Agent]}` : '';
