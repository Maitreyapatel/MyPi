// Models that MyPi could not use at their last call (0.35): an expired sign-in, or a name the account
// may not use. Being signed in once and having a model chosen says nothing of either, so `mypi doctor`,
// Settings and Your MyPi read this too. It holds the kind of failure and when, never a provider's words,
// and goes as soon as a call works again. MyPi never leaves a model out because of it.
import type { DatabaseSync } from 'node:sqlite';
import { getMeta, setMeta, transaction } from '@mypi/memory';
import { agentCannotRun, agentOfModel, type AgentResult, type CannotRun } from '@mypi/research';
import { AGENT_LABEL, type ModelTrouble } from '@mypi/shared';
import { COMMAND } from './version.js';

/** A model as its call names it: `openai` and `gpt-6.1-sol`, or `codex` and `default`. */
export interface UsedModel {
  provider: string;
  model: string;
}
/** Hears what came of each call: the error's words, or null when the model answered. */
export type HeardModel = (model: UsedModel, error: string | null) => void;
/** Tell what came of a session's calls. One that was stopped before the model answered tells nothing. */
export function hearSession(
  heard: HeardModel | undefined,
  model: UsedModel,
  { error, toolCalls, usage }: Pick<AgentResult, 'error' | 'toolCalls' | 'usage'>,
) {
  if (error || toolCalls || usage.output) heard?.(model, error);
}
/** A refused sign-in is kept for the provider (`openai`), a refused name for that model alone. */
type Kept = Record<string, { kind: CannotRun['kind']; at: number }>;
const REFUSED = 'models.refused';
const read = (db: DatabaseSync): Kept => getMeta<Kept>(db, REFUSED) ?? {};
const keyOf = ({ provider, model }: UsedModel, kind: CannotRun['kind']) =>
  kind === 'login' ? provider : `${provider}/${model}`;

/**
 * Remember what came of a call. An error that says neither (a limit, the network, a timeout, a stop)
 * changes nothing: it is no sign that the model works, or that it does not.
 */
export function noteModel(db: DatabaseSync, model: UsedModel, error: string | null) {
  const refused = error === null ? null : agentCannotRun(error);
  if (error !== null && !refused) return;
  const mine = [keyOf(model, 'login'), keyOf(model, 'model')];
  if (!refused && !mine.some((key) => key in read(db))) return;
  transaction(db, () => {
    const kept = Object.fromEntries(
      Object.entries(read(db)).filter(([key]) => !mine.includes(key)),
    );
    if (refused) kept[keyOf(model, refused.kind)] = { kind: refused.kind, at: Date.now() };
    setMeta(db, REFUSED, kept);
  });
}
/** What to read about one refusal, and the one thing to do. */
function troubleWords(provider: string, model: string | null): Pick<ModelTrouble, 'text' | 'fix'> {
  const agent = agentOfModel(provider);
  const label = AGENT_LABEL[agent];
  if (agent === 'pi')
    return model === null
      ? {
          text: `${provider} refused Pi's sign-in.`,
          fix: `Start \`${COMMAND}\` and type /login to sign in again.`,
        }
      : {
          text: `Pi may not use the model ${provider}/${model}.`,
          fix: `Start \`${COMMAND}\` and type /model to choose another.`,
        };
  if (model === null)
    return {
      text: `${label}'s sign-in was refused.`,
      fix: `Run \`${agent === 'codex' ? 'codex login' : 'claude auth login'}\`.`,
    };
  if (model !== 'default')
    return {
      text: `Your account may not use ${label}'s model ${model}.`,
      fix: `Choose another in Settings, such as \`${agent}/default\`.`,
    };
  return {
    text: `Your account may not use ${label}'s default model.`,
    fix:
      agent === 'codex'
        ? 'Change `model` in ~/.codex/config.toml to one your account has.'
        : 'Choose another in Settings, such as `claude-code/sonnet`.',
  };
}
/** Every model or sign-in that was refused at its last use, the newest first. */
export const modelTroubles = (db: DatabaseSync): ModelTrouble[] =>
  Object.entries(read(db))
    .map(([key, { kind, at }]) => {
      const cut = key.indexOf('/');
      const provider = cut < 0 ? key : key.slice(0, cut);
      const model = cut < 0 ? null : key.slice(cut + 1);
      return {
        agent: agentOfModel(provider),
        ref: key,
        kind,
        at,
        ...troubleWords(provider, model),
      };
    })
    .sort((a, b) => b.at - a.at);
/** The refusal that stops this model, if any: its provider's sign-in, or its own name. */
export const troubleOf = <T extends { ref: string }>(troubles: T[], model: UsedModel | null) =>
  model
    ? troubles.find((t) => t.ref === model.provider || t.ref === `${model.provider}/${model.model}`)
    : undefined;
