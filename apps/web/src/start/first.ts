// What the first-run page decides (0.32, STEP6 R5): which agent does the work, what Start names it
// by, the first budget in words, and the name a goal starts under. Pure, as `mypi try` decides it.
import type { SessionAgentChoice } from '@mypi/shared';
import { freeGoalName } from '../../../../packages/shared/src/research-types.js';

export type AgentName = 'pi' | 'claude-code' | 'codex';
type Agents = Pick<SessionAgentChoice, 'agent' | 'ready' | 'models' | 'default'>[];
/** The order a ready agent is picked in when the research-model setting names none. */
const ORDER: AgentName[] = ['claude-code', 'codex', 'pi'];
/** The agent the research-model setting names: `claude-code/…`, `codex/…`, else Pi's model. */
export function settingAgent(setting: string | null | undefined): AgentName | null {
  if (!setting) return null;
  if (setting.startsWith('claude-code/')) return 'claude-code';
  return setting.startsWith('codex/') ? 'codex' : 'pi';
}
/** The setting's agent when it is ready, else the first ready of Claude Code, Codex and Pi. */
export function preselect(agents: Agents, setting: string | null | undefined): AgentName | null {
  const ready = (name: AgentName) => agents.some((a) => a.agent === name && a.ready);
  const named = settingAgent(setting);
  if (named && ready(named)) return named;
  return ORDER.find(ready) ?? null;
}
const readyHere = (agents: Agents, name: AgentName) =>
  agents.some((a) => a.agent === name && a.ready);
/**
 * The New run form's agent when nobody chose one (0.32). '' is the research-model setting, Pi by
 * default. When Pi has no model and the setting names no agent that can run, it is the first ready
 * of Claude Code and Codex, as `mypi try` picks.
 */
export function formAgent(
  agents: Agents,
  setting: string | null | undefined,
): '' | 'claude-code' | 'codex' {
  if (readyHere(agents, 'pi')) return '';
  const pick = preselect(agents, setting);
  return pick && pick !== 'pi' && settingAgent(setting) !== pick ? pick : '';
}
/**
 * Whether a spec can be drafted here (0.32). The setup chat runs on the chat-model setting's agent,
 * else the research-model one's, else on Pi: false when that one cannot run.
 */
export function draftsHere(
  agents: Agents,
  settings: { chatModel?: string | null; researchModel?: string | null },
): boolean {
  return readyHere(agents, settingAgent(settings.chatModel || settings.researchModel) ?? 'pi');
}
/** What drafting says when Pi, which runs it, has no model here (0.32). */
export const NO_PI_DRAFT =
  'Drafting runs on Pi, which has no model here: run `mypi` and type /login.';
/**
 * What the launch names as `agent`: nothing when the setting names this agent (its model decides),
 * Pi by a model it can use here (its default when it can), else the agent itself.
 */
export function agentToSend(
  agents: Agents,
  name: AgentName,
  setting: string | null | undefined,
): string | undefined {
  if (settingAgent(setting) === name) return undefined;
  if (name !== 'pi') return name;
  const pi = agents.find((a) => a.agent === 'pi');
  const ids = pi?.models.map((m) => m.id) ?? [];
  return pi?.default && ids.includes(pi.default) ? pi.default : ids[0];
}
/** "Up to 10 attempts or 30 minutes, 2 agents, using Claude Code.", from the spec's budget. */
export function budgetWords(text: string, agents: number, label: string): string {
  const experiments = /\bexperiments:\s*(\d+)/.exec(text)?.[1];
  const hours = Number(/\bhours:\s*([\d.]+)/.exec(text)?.[1] ?? NaN);
  const minutes = Math.round(hours * 60);
  const time =
    minutes > 0 && minutes < 120
      ? `${minutes} minutes`
      : minutes >= 120
        ? `${Number(hours.toFixed(1))} hours`
        : '';
  const limits = [experiments && `${experiments} attempts`, time].filter(Boolean).join(' or ');
  const many = `${agents} agent${agents === 1 ? '' : 's'}`;
  return `${limits ? `Up to ${limits}, ` : ''}${many}, using ${label}.`;
}
/**
 * The name to start a goal under, from the specs the repository has: as `mypi try`, a spec of that
 * name that says something else gets the goal `-2`, `-3`. This page sees the specs, not their
 * helper files. Null: no free name.
 */
export function goalName<
  G extends { name: string; text: string; files: { path: string; content: string }[] },
>(goal: G, specs: { name: string; text: string }[]) {
  return freeGoalName(goal, (path, content) => {
    const named = /^\.mypi\/research\/([^/]+)\.md$/.exec(path)?.[1];
    const spec = named ? specs.find((s) => s.name === named) : undefined;
    return !!spec && spec.text !== content;
  });
}
