// Shared by the memory eval tools: MyPi's built code, the local search model, the command line,
// and what a result says about the code that made it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const built = (path) => pathToFileURL(join(root, path)).href;

/** `--name VALUE`, or the fallback. */
export function opt(args, name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith('--')
    ? args[i + 1]
    : fallback;
}
export const has = (args, name) => args.includes(`--${name}`);

/** The memory file to read: `--vault` (or MYPI_EVAL_VAULT) names its folder, or the file itself. */
export function vaultFile(vault = process.env.MYPI_EVAL_VAULT) {
  if (!vault) throw new Error('Give --vault DIR (a copy of a memory folder) or MYPI_EVAL_VAULT.');
  const path = resolve(vault);
  const file = existsSync(path) && statSync(path).isFile() ? path : join(path, 'mypi.sqlite');
  if (!existsSync(file)) throw new Error(`There is no mypi.sqlite in ${path}.`);
  return file;
}

/** MyPi's memory code and its shared helpers, as built (`pnpm build`). */
export async function loadMyPi() {
  try {
    const [memory, shared] = await Promise.all([
      import(built('packages/memory/dist/index.js')),
      import(built('packages/shared/dist/index.js')),
    ]);
    return { memory, shared };
  } catch (error) {
    throw new Error(`Build MyPi first (pnpm build). ${error.message}`, { cause: error });
  }
}
/** The model MyPi itself would ask, on the person's own login. Null when there is none. */
export async function loadLlm(shared, override = null) {
  const { contextLlm } = await import(built('apps/mypi/dist/models.js'));
  return contextLlm(shared.piAgentDir(), override);
}
/** The local search model, when it is installed where MyPi keeps it (`mypi memory install-search`). */
export async function localEmbedder({ memory, shared }) {
  const models = join(shared.mypiPaths().data, 'models');
  try {
    await memory.verifyEmbeddingModel(models);
    return new memory.LocalEmbedder(models);
  } catch {
    return undefined;
  }
}
/** Which code made a result: the commit, whether the checkout had changes, and the version. */
export function stamp() {
  const git = (...args) => {
    try {
      return execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  };
  const commit = git('rev-parse', 'HEAD');
  return {
    commit,
    dirty: commit === null ? null : git('status', '--porcelain') !== '',
    version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
  };
}
