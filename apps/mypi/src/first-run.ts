// The first time MyPi starts in a terminal it asks one thing: sign in to MyPi Cloud, or stay local.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cloudUrl, mypiPaths, writeFileAtomic } from '@mypi/shared';
import type { Contexts } from './context.js';
import { choose, out } from './output.js';
import { COMMAND } from './version.js';

const marker = () => join(mypiPaths().config, 'first-run.json');
/** What was chosen the first time (`cloud` or `local`), or null when nobody was asked yet. */
export async function firstChoice(): Promise<'cloud' | 'local' | null> {
  try {
    return (JSON.parse(await readFile(marker(), 'utf8')) as { choice: 'cloud' | 'local' }).choice;
  } catch {
    return null;
  }
}
export async function saveChoice(choice: 'cloud' | 'local') {
  await mkdir(mypiPaths().config, { recursive: true });
  await writeFileAtomic(marker(), `${JSON.stringify({ choice, at: Date.now() })}\n`);
}
/**
 * Ask once, and only when there is a cloud to sign in to and a person at the terminal. Scripts,
 * hooks and other agents never see the question: they stay local until someone runs `mypi login`.
 */
export async function firstRun(contexts: Contexts) {
  if (!cloudUrl() || !process.stdin.isTTY || !process.stdout.isTTY) return;
  if (await firstChoice()) return;
  const { readLink, WHAT_SYNCS } = await import('@mypi/team');
  // Signed in before anyone was asked, with `mypi login` (0.35.1): asking now would read as signed out.
  const context = await contexts.current().catch(() => null);
  if (context && (await readLink(context.dirs.state).catch(() => null))) return saveChoice('cloud');
  out(
    [
      'Welcome to MyPi.',
      '',
      'MyPi Cloud keeps your notes on all your computers, shows them in a web dashboard, and lets',
      'you work with a team. MyPi also works with no account: everything then stays here.',
      ...WHAT_SYNCS.slice(0, -1).map((line) => `  ${line}`),
      '',
    ].join('\n'),
  );
  const picked = await choose(
    'How do you want to start?',
    ['Sign in to MyPi Cloud', `Stay local (sign in later with \`${COMMAND} login\`)`],
    1,
  );
  await saveChoice(picked === 0 ? 'cloud' : 'local');
  if (picked !== 0) out('Staying local. Nothing leaves this computer.');
  else {
    const { teamCommand } = await import('./commands/team.js');
    await teamCommand(contexts, ['login']).catch((error: unknown) =>
      out(
        `Sign-in did not finish (${(error as Error).message}). Try later with \`${COMMAND} login\`.`,
      ),
    );
  }
  // 0.32: one next step, whichever was chosen.
  out(`Next: in a repository, run \`${COMMAND} try\`.\n`);
}
