import { promptFile } from '@mypi/shared';

const cache = new Map<string, string>();
/** Load a memory prompt once (src/prompts in dev, dist/prompts when built). */
export function prompt(name: string): string {
  let text = cache.get(name);
  if (text === undefined) cache.set(name, (text = promptFile(import.meta.url, name)));
  return text;
}
