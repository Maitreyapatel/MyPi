import { execFile } from 'node:child_process';
import { childEnv } from '@mypi/shared';

/**
 * A command's output, or null when it is missing, takes too long or prints nothing. A program
 * that exits with an error still says why (`claude auth status` when signed out). Never throws.
 */
export function output(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 10_000,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { env: childEnv(env, { MYPI_HARNESS: '1' }), timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        // Some say it on stderr (`codex login status`).
        const text = String(stdout ?? '') || String(stderr ?? '');
        const ran = !error || typeof (error as { code?: unknown }).code === 'number';
        resolve(ran && !(error as { killed?: boolean } | null)?.killed && text ? text : null);
      },
    );
  });
}
