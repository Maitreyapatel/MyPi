// Who gives the second opinion on a teammate's request (0.35, STEP3 A9). MyPi takes one by itself, so it takes
// only one that can answer: signed in here, and not refused at its last call. It is never the model that
// does the work. When there is none, the plan says so before Start.
import type { DatabaseSync } from 'node:sqlite';
import { agentModel, agentModels, detect } from '@mypi/harness';
import { isOtherAgent, OTHER_AGENTS } from '@mypi/shared';
import { modelTroubles, troubleOf } from '../model-health.js';
import { contextDefaultModel, contextLlm, parseModelRef, readSettings } from '../models.js';

export interface CheckerInput {
  db: DatabaseSync;
  /** Pi's folder, for its model and sign-in. */
  agentDir: string;
  /** The model that does the work: `claude-code/sonnet`, `openai/gpt-6.1-sol`. */
  doer: string;
  /** The `checker-model` setting: a person who set it chose that one, and gets no other. */
  set?: string | null | undefined;
  /** Tests give their own: whether a model can run here, and the models there are. */
  runs?: (ref: string) => Promise<boolean>;
  models?: (agent: 'claude-code' | 'codex' | 'pi') => string[];
}
/** A Claude Code model worth asking, by the name its own command knows. */
const CLAUDE = ['claude-code/opus', 'claude-code/sonnet'];
/** The models of the agent that does the work, by name: only what the person has there anyway. */
const modelsHere =
  (agentDir: string): NonNullable<CheckerInput['models']> =>
  (agent) =>
    agent === 'claude-code'
      ? CLAUDE
      : agent === 'codex'
        ? agentModels('codex').map((model) => model.id)
        : (readSettings(agentDir).enabledModels ?? []).filter((ref) => /^[^/*]+\/[^*]+$/.test(ref));
/** Whether two names are of one model: `sonnet` is what `claude-sonnet-5-5` is called too. */
const sameModel = (a: string, b: string) => {
  const [x, y] = [a, b].map((ref) => parseModelRef(ref)?.model ?? ref);
  return x!.includes(y!) || y!.includes(x!);
};

/** The checker for a run of MyPi's own choosing (`codex/default`, `pi`, `claude-code/opus`), or null. */
export async function chooseChecker(input: CheckerInput): Promise<string | null> {
  const { db, agentDir, doer, set } = input;
  const troubles = modelTroubles(db);
  const runs =
    input.runs ??
    (async (ref: string) => {
      const other = agentModel(ref);
      return other
        ? (await detect(other.agent)).can.run
        : !!(await contextLlm(agentDir, ref === 'pi' ? null : ref).catch(() => null));
    });
  /** It can run here, and its last call was not refused. */
  const answers = async (ref: string) => {
    const model = ref === 'pi' ? contextDefaultModel(readSettings(agentDir)) : parseModelRef(ref);
    return !troubleOf(troubles, model) && (await runs(ref));
  };
  if (set) {
    const ref = isOtherAgent(set) ? `${set}/default` : set;
    return (await answers(ref)) ? ref : null;
  }
  const agent = agentModel(doer)?.agent ?? 'pi';
  const others = [
    ...OTHER_AGENTS.filter((other) => other !== agent).map((other) => `${other}/default`),
    ...(agent === 'pi' ? [] : ['pi']),
  ];
  // Another model of the same agent, when its own is known by name: "default" may be any of them.
  const named = parseModelRef(doer)?.model !== 'default';
  const siblings = named
    ? (input.models ?? modelsHere(agentDir))(agent)
        .filter((ref) => !ref.endsWith('/default') && !sameModel(ref, doer))
        .slice(0, 4)
    : [];
  for (const ref of [...others, ...siblings]) if (await answers(ref)) return ref;
  return null;
}
