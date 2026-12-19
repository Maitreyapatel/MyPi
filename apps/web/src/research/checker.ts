// A run's second opinion (0.31), as the new-run form and Settings offer it: off, Pi, or an agent
// that can run here. A choice is '' (off), `pi`, `claude-code`, `codex`, or a model as it is.
import { AGENT_NAME } from '../sessions/agents.js';

/** The choice a stored checker is (`claude-code/default` → `claude-code`; null → off). */
export const checkerChoice = (ref: string | null | undefined): string =>
  !ref
    ? ''
    : ref === 'claude-code/default'
      ? 'claude-code'
      : ref === 'codex/default'
        ? 'codex'
        : ref;
/** What the checker-model setting stores for a choice (null: off). */
export const checkerSetting = (choice: string): string | null =>
  !choice ? null : choice === 'claude-code' || choice === 'codex' ? `${choice}/default` : choice;
/** Which agent answers for a choice, a run's model or a checker: a Pi model is Pi. */
export const agentFor = (ref: string): keyof typeof AGENT_NAME =>
  ref === 'claude-code' || ref.startsWith('claude-code/')
    ? 'claude-code'
    : ref === 'codex' || ref.startsWith('codex/')
      ? 'codex'
      : 'pi';
/** A checker as people read it: Claude Code, Codex, Pi, or a model as it is. */
export function checkerLabel(ref: string): string {
  const choice = checkerChoice(ref);
  if (choice === 'pi' || choice === 'claude-code' || choice === 'codex') return AGENT_NAME[choice];
  const [agent, ...model] = choice.split('/');
  return agent === 'claude-code' || agent === 'codex'
    ? `${AGENT_NAME[agent]} ${model.join('/')}`
    : choice;
}
/**
 * The select's options: Off, Pi, each agent that can run, and the current choice if it is none of
 * those (a model, or an agent that cannot run now).
 */
export function checkerOptions(
  agents: { agent: string; label: string }[],
  current: string,
): { value: string; label: string }[] {
  const options = [
    { value: '', label: 'Off' },
    { value: 'pi', label: AGENT_NAME.pi },
    ...agents.map((a) => ({ value: a.agent, label: a.label })),
  ];
  return options.some((o) => o.value === current)
    ? options
    : [...options, { value: current, label: checkerLabel(current) }];
}
/** Said after the form's select when the checker is the same agent as the one doing the work. */
export const SAME_AGENT = 'A different agent catches more.';
/** Said under it for a Build scored by exit code only, while the second opinion is off. */
export const SUGGEST =
  'A second opinion can catch a change that passes the test but misses the goal.';
/**
 * The one line after the form's select, or ''. `doer` is the form's "Agents are" ('' for the
 * research-model setting, `model`); `exitCode` says the spec is a Build scored by exit code only.
 */
export function checkerHint(form: {
  checker: string;
  doer: string;
  model: string | null | undefined;
  exitCode: boolean;
}): string {
  if (!form.checker) return form.exitCode ? SUGGEST : '';
  return agentFor(form.checker) === agentFor(form.doer || form.model || 'pi') ? SAME_AGENT : '';
}
