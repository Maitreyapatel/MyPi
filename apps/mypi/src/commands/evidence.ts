import { UserError } from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import type { EvidenceAnswer } from '../daemon/evidence-route.js';
import { flag, out, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';

/**
 * `mypi evidence` (0.33, STEP1 E2): the card of the work on this branch, as markdown. With
 * `--json`, the word, its reasons and the record. Nothing leaves the computer.
 */
export async function evidenceCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['print']);
  const usage = `Usage: ${COMMAND} evidence [--print] [--json] [--run NAME] [--session ID]`;
  const run = flag(flags, 'run');
  const session = flag(flags, 'session');
  if (
    flags.positionals.length ||
    (flags.values.has('run') && !run) ||
    (flags.values.has('session') && !session)
  )
    throw new UserError(usage);
  if (run && session) throw new UserError('Name a run or a session, not both.', usage);
  const context = await contexts.require(flag(flags, 'context'));
  const answer = await call<EvidenceAnswer>(
    context,
    '/evidence/get',
    { cwd: process.cwd(), ...(run ? { run } : {}), ...(session ? { session } : {}) },
    60_000,
  );
  if (flags.json)
    return out(
      JSON.stringify(
        { status: answer.status, why: answer.why, evidence: answer.evidence },
        null,
        2,
      ),
    );
  // Nothing to show is no error: say why, and what makes evidence.
  if (!answer.evidence || !answer.card) return out(answer.summary.join(' '));
  // Both print the card for now; posting it on the pull request comes with the GitHub App.
  out(answer.card.trimEnd());
}
