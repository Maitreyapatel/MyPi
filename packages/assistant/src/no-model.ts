// What a chat says when Pi, which runs it, has no model here (0.32): plainly, with the way
// forward, not the provider's own words ("Not logged in to openai.").
import { commandName, UserError } from '@mypi/shared';

/** How MyPi, Pi and its providers say there is no model or no login for it. */
const NO_MODEL =
  /^(No model is selected for this context|Not logged in to |No API key found for |Model \S+ is not available)/;
export const saysNoModel = (text: string) => NO_MODEL.test(text.trim());
/** A message that asks for a draft, as Today's "Ask MyPi to draft it" sends one. */
export const asksDraft = (text: string) => /^draft this for me:/i.test(text.trim());
/** The error a chat ends with when Pi has no model: drafting a spec, or Ask MyPi. */
export function noModelError(drafting: boolean): UserError {
  const login = `run \`${commandName()}\` and type /login.`;
  return drafting
    ? new UserError(
        `Drafting runs on Pi, which has no model here: ${login}`,
        'Or write the spec yourself: New run, then Write a spec.',
      )
    : new UserError(`Ask MyPi runs on Pi, which has no model here: ${login}`);
}
/** The line a chat shows for an error: its own words, unless they say Pi has no model. */
export function chatErrorLine(text: string, drafting = false): string {
  if (!saysNoModel(text)) return text;
  const error = noModelError(drafting);
  return `${error.message}${error.fix ? ` ${error.fix}` : ''}`;
}
