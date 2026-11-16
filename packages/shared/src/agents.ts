import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Coding agents MyPi learns from and works inside. Pi sessions are MyPi's own. */
export type Agent = 'pi' | 'claude-code' | 'codex';
export const OTHER_AGENTS = ['claude-code', 'codex'] as const;
export type OtherAgent = (typeof OTHER_AGENTS)[number];
export const AGENT_LABEL: Record<Agent, string> = {
  pi: 'Pi',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};
const PREFIX: Record<OtherAgent, string> = { 'claude-code': 'claude:', codex: 'codex:' };
export const isOtherAgent = (value: unknown): value is OtherAgent =>
  OTHER_AGENTS.includes(value as OtherAgent);
/** A session id for another agent's session (`claude:<uuid>`, `codex:<uuid>`). */
export const agentSessionId = (agent: OtherAgent, id: string) => `${PREFIX[agent]}${id}`;
/** Which agent a session id, or a note source (`session:<id>`, `tool:<agent>`), came from. */
export function agentOf(ref: string | null | undefined): Agent | null {
  if (!ref) return null;
  const id = ref.replace(/^session:/, '');
  if (id.startsWith('claude:') || ref === 'tool:claude-code') return 'claude-code';
  if (id.startsWith('codex:') || ref === 'tool:codex') return 'codex';
  return ref.startsWith('session:') ? 'pi' : null;
}
/** Where each agent keeps its own files (its config home) and its session transcripts. */
export function agentHomes(env: NodeJS.ProcessEnv = process.env) {
  const home = env.HOME ?? homedir();
  const claude = resolve(env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  const codex = resolve(env.CODEX_HOME ?? join(home, '.codex'));
  return {
    'claude-code': { home: claude, sessions: join(claude, 'projects') },
    codex: { home: codex, sessions: join(codex, 'sessions') },
  } satisfies Record<OtherAgent, { home: string; sessions: string }>;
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
/** Words that carry meaning; a short follow-up ("thanks!", "yes do it") gets no new recall. */
export const contentWords = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !FILLER.has(w)).length;
/** The marker around notes MyPi adds to another agent's prompt; transcripts drop what is inside. */
export const RECALL_OPEN = '<mypi-recall>';
export const RECALL_CLOSE = '</mypi-recall>';
export const stripRecall = (text: string) =>
  text.replace(/<mypi-recall>[\s\S]*?<\/mypi-recall>\s*/g, '');
/** ", in Claude Code" for a hit from another agent's session; nothing for Pi's own. */
export const agentNote = (agent: string | undefined) =>
  agent && agent !== 'pi' && agent in AGENT_LABEL ? `, in ${AGENT_LABEL[agent as Agent]}` : '';
