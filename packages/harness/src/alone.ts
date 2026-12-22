// Which agent may answer a teammate by itself (0.35, STEP3 A2). Only one whose call holds what MyPi
// gives it and nothing of the person's: `node evals/answers/isolated.mjs` records the whole call of
// the installed Claude Code and Codex, and fails when it finds anything else.
import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { agentHomes } from '@mypi/shared';
import { agentModel } from './detect.js';

/**
 * Said to Codex in place of its base instructions when it answers alone. `instructions` and
 * `model_instructions_file` in the person's config.toml would stand there otherwise.
 */
export const ALONE_BASE =
  'Follow the developer instructions. Answer the message with text only: you have no tools and no files.';
/** The files Codex adds to every call from its own folder. It has no switch for them. */
const CODEX_FILES = ['AGENTS.override.md', 'AGENTS.md'];
/** The file is missing, or a plain file with nothing in it. It is never opened. */
function empty(path: string): boolean {
  try {
    const file = statSync(path);
    return file.isFile() && file.size === 0;
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
  }
}
/**
 * Whether the agent behind this model setting may answer alone. Pi (any model that is not another
 * agent's) and Claude Code may. Codex may only while both of its own files are missing or empty.
 * Ask before the call and again after it: a file may have come meanwhile.
 */
export function answersAlone(
  ref: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const picked = agentModel(ref);
  if (!picked) return true;
  if (picked.agent === 'claude-code') return true;
  if (picked.agent !== 'codex') return false;
  // An empty CODEX_HOME counts as none for Codex. A relative one names another folder there than
  // here, since Codex starts in a folder of its own.
  if (env.CODEX_HOME && !isAbsolute(env.CODEX_HOME)) return false;
  const { home } = agentHomes({ ...env, CODEX_HOME: env.CODEX_HOME || undefined }).codex;
  return CODEX_FILES.every((name) => empty(join(home, name)));
}
