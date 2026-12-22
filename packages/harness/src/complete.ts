import { AGENTS, UserError, type OtherAgent } from '@mypi/shared';
import { claudeComplete } from './claude.js';
import { codexComplete } from './codex.js';
import { ALONE_BASE } from './alone.js';
import { agentModel, detect } from './detect.js';

/**
 * A single-shot model call through Claude Code or Codex (0.23), shaped like MyPi's other model
 * calls: learning, the critic, summaries and spec review take it when their model setting names
 * an agent (`claude-code/haiku`, `codex/default`). Null: the ref is not an agent's, or that agent
 * cannot run here (the caller says why from `detect`).
 */
export async function agentLlm(
  ref: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  /** For an answer nobody reads first (0.35): nothing of the person's own setup is in the call. */
  options: { alone?: boolean } = {},
) {
  const picked = agentModel(ref);
  if (!picked) return null;
  const status = await detect(picked.agent, env);
  if (!status.installed || !status.can.run) return null;
  const command = status.installed;
  const agent: OtherAgent = picked.agent;
  return {
    choice: { provider: agent, model: picked.model ?? 'default', reasoning: 'low' },
    label: ref!,
    async complete(system: string, user: string, signal?: AbortSignal) {
      const run = agent === 'claude-code' ? claudeComplete : codexComplete;
      try {
        return await run({
          command,
          model: picked.model,
          system,
          user,
          env,
          ...(options.alone && agent === 'codex' ? { base: ALONE_BASE } : {}),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        throw error instanceof UserError
          ? error
          : new UserError(`${AGENTS[agent].label} failed: ${String(error)}`);
      }
    },
  };
}
