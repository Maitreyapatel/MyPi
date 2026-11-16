import { AGENT_LABEL, isOtherAgent, OTHER_AGENTS, UserError, type OtherAgent } from '@mypi/shared';
import { connection } from '../agents/config.js';
import { applySteps, planConnect } from '../agents/connect.js';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, out, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';

const SETTING: Record<OtherAgent, string> = {
  'claude-code': 'learn-from-claude-code',
  codex: 'learn-from-codex',
};
const AFTER: Record<OtherAgent, string> = {
  'claude-code': 'Start a new Claude Code session to use it.',
  codex:
    'Codex asks you to review new hooks before they run: start codex and trust MyPi’s hooks when it says hooks need review.',
};
interface Preview {
  sessions: number;
  turns: number;
  calls: number;
  perDay: number;
  days: number | null;
}
/**
 * `mypi connect [claude-code|codex|all]`: MyPi's MCP tools, notes with each prompt (hooks) and
 * learning from that agent's sessions. `--remove` takes it all out again.
 */
export async function connectCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['remove', 'dry-run', 'backfill', 'no-backfill']);
  const [which = 'all'] = flags.positionals;
  const remove = flags.values.has('remove');
  const dry = flags.values.has('dry-run');
  if (which !== 'all' && !isOtherAgent(which))
    throw new UserError(`Connect to claude-code, codex or all (not "${which}").`);
  const agents = (which === 'all' ? [...OTHER_AGENTS] : [which]).filter(
    (agent) => which !== 'all' || connection(agent).installed || remove,
  );
  if (!agents.length)
    return out(
      'Neither Claude Code (claude) nor Codex (codex) is on your PATH. Install one first.',
    );
  for (const agent of agents) {
    const label = AGENT_LABEL[agent];
    if (!connection(agent).installed && !remove)
      throw new UserError(
        `${label} is not installed (no ${agent === 'codex' ? 'codex' : 'claude'} on your PATH).`,
      );
    const steps = planConnect(agent, remove);
    out(`${label}${dry ? ' (dry run, nothing changes)' : ''}:`);
    if (dry) {
      for (const step of steps) out(`  would ${step.what}`);
      out(`  would turn ${remove ? 'off' : 'on'} ${SETTING[agent]}`);
      continue;
    }
    await applySteps(steps, out);
    const context = await contexts.require();
    await call(context, '/memory/settings', { patch: { [SETTING[agent]]: !remove } });
    out(`  turned ${remove ? 'off' : 'on'} learning from ${label} sessions (${SETTING[agent]})`);
    if (remove) {
      out(`  Your notes stay. Backups of the agent's files: *.before-mypi.`);
      continue;
    }
    await history(contexts, agent, flags);
    out(`  ${AFTER[agent]}`);
  }
}
async function history(
  contexts: Contexts,
  agent: OtherAgent,
  flags: ReturnType<typeof parseFlags>,
) {
  const context = await contexts.require();
  if (flags.values.has('no-backfill')) return;
  const p = await call<Preview>(context, '/sources/preview', { agent }, 120_000);
  if (!p.sessions)
    return out(
      '  No earlier sessions from the last 30 days to learn from; new ones are learned as they end.',
    );
  out(
    `  History: ${p.sessions} session${p.sessions === 1 ? '' : 's'} from the 30 days before, about ${p.calls} learning call${p.calls === 1 ? '' : 's'}${p.days ? `, ${p.days} day${p.days === 1 ? '' : 's'} at ${p.perDay} a day` : ''}.`,
  );
  out(
    '  Learning sends a condensed transcript (what was said, commands, errors) to your learning model.',
  );
  const yes =
    flags.values.has('backfill') || (await confirm('  Learn from them in the background?', false));
  if (!yes)
    return out(
      `  Skipped. Later: \`${COMMAND} connect ${agent} --backfill\`, or in mypi ui → Settings.`,
    );
  await call(context, '/sources/backfill', { agent, on: true });
  out(`  Learning from the history, ${p.perDay} calls a day (backfill-calls-per-day).`);
}
