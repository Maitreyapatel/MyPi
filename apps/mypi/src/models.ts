import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ModelRuntime, parseArgs, SettingsManager } from '@earendil-works/pi-coding-agent';
import { commandName, errorMessage, UserError } from '@mypi/shared';
import { agentLlm, agentModel } from '@mypi/harness';
import type { Llm } from '@mypi/memory';
import type { HeardModel } from './model-health.js';

export type ContextSettings = ReturnType<SettingsManager['getGlobalSettings']>;
export interface ModelChoice {
  provider: string;
  model: string;
  reasoning: string;
}
/** Read the context's own Pi settings (never repository settings). */
export function readSettings(agentDir: string, cwd = process.cwd()): ContextSettings {
  try {
    return SettingsManager.create(cwd, agentDir, { projectTrusted: false }).getGlobalSettings();
  } catch {
    return {} as ContextSettings;
  }
}
/** MyPi's default chat model when the user hasn't chosen one. */
export function modelDefaultArgs(args: string[], settings: ContextSettings): string[] {
  const parsed = parseArgs(args);
  if (
    parsed.model ||
    parsed.provider ||
    parsed.models ||
    settings.enabledModels?.length ||
    parsed.continue ||
    parsed.resume ||
    parsed.session ||
    parsed.fork
  )
    return args;
  const provider = settings.defaultProvider ?? 'openai';
  if (!['openai', 'openai-codex'].includes(provider)) return args;
  // Pi settings written before gpt-6.1-sol say gpt-5.5; they mean "MyPi's default", not that model.
  const legacy = settings.defaultModel === 'gpt-5.5';
  const useDefault = !settings.defaultModel || legacy;
  if (!useDefault && settings.defaultModel !== 'gpt-6.1-sol') return args;
  const reasoning =
    parsed.thinking ||
    (!legacy &&
      (settings.modelThinkingLevels?.[`${provider}/gpt-6.1-sol`] ?? settings.defaultThinkingLevel));
  return [
    ...(useDefault ? ['--model', `${provider}/gpt-6.1-sol`] : []),
    ...(reasoning ? [] : ['--thinking', 'high']),
    ...args,
  ];
}
export function contextDefaultModel(settings: ContextSettings): ModelChoice | null {
  // With a model list in Pi's settings, use the default model, or the first exact one listed.
  if (settings.enabledModels?.length) {
    const first = settings.enabledModels.find((m) => /^[^/*]+\/[^*]+$/.test(m));
    const ref =
      settings.defaultModel && settings.defaultProvider
        ? `${settings.defaultProvider}/${settings.defaultModel}`
        : first;
    const choice = parseModelRef(ref);
    return choice ? { ...choice, reasoning: settings.defaultThinkingLevel ?? 'off' } : null;
  }
  const provider = settings.defaultProvider ?? 'openai';
  const args = parseArgs(modelDefaultArgs([], settings));
  const selected = args.model;
  const model = selected?.startsWith(`${provider}/`)
    ? selected.slice(provider.length + 1)
    : settings.defaultModel;
  if (!model) return null;
  const reasoning =
    args.thinking ??
    settings.modelThinkingLevels?.[`${provider}/${model}`] ??
    settings.defaultThinkingLevel ??
    'off';
  return { provider, model, reasoning };
}
export function parseModelRef(ref: string | undefined): ModelChoice | null {
  if (!ref) return null;
  const [provider, ...rest] = ref.split('/');
  return provider && rest.length ? { provider, model: rest.join('/'), reasoning: 'low' } : null;
}
export interface ModelSettings {
  chatModel?: string;
  researchModel?: string;
}
/** The model setting Ask MyPi answers with: the chat's, else research's. Null: Pi's own default. */
export const chatModelRef = (settings: ModelSettings) =>
  [settings.chatModel, settings.researchModel].find((ref) => parseModelRef(ref)) ?? null;
/** The model Ask MyPi answers with, or null when none is chosen. */
export const chatModel = (agentDir: string, settings: ModelSettings): ModelChoice | null =>
  parseModelRef(chatModelRef(settings) ?? undefined) ?? contextDefaultModel(readSettings(agentDir));
export function createRuntime(agentDir: string): Promise<ModelRuntime> {
  return ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
    modelsStorePath: join(agentDir, 'models-store.json'),
    allowModelNetwork: false,
  });
}
type ChosenLlm = Llm & { choice: ModelChoice };
/**
 * A JSON-friendly single-shot model call using the context's Pi login. Works with ChatGPT
 * subscriptions: no output-token cap is sent where the provider rejects one. `heard` (0.35) hears
 * what came of each call, for `model-health.ts`.
 */
export async function contextLlm(
  agentDir: string,
  override?: string | null,
  options: { alone?: boolean; heard?: HeardModel } = {},
): Promise<ChosenLlm | null> {
  const { heard } = options;
  const llm = await findLlm(agentDir, override, options);
  if (!llm || !heard) return llm;
  return {
    ...llm,
    async complete(system, user, signal) {
      try {
        const answer = await llm.complete(system, user, signal);
        heard(llm.choice, null);
        return answer;
      } catch (error) {
        // Judged without the name MyPi puts before the provider's own words.
        const said = errorMessage(error);
        heard(llm.choice, said.replace(/^(?:Claude Code|Codex|The model call failed): /, ''));
        throw error;
      }
    },
  };
}
async function findLlm(
  agentDir: string,
  override: string | null | undefined,
  options: { alone?: boolean },
): Promise<ChosenLlm | null> {
  // A model setting may name Claude Code or Codex (0.23): their own program answers.
  if (agentModel(override)) return agentLlm(override, process.env, options);
  const choice =
    parseModelRef(override ?? undefined) ?? contextDefaultModel(readSettings(agentDir));
  if (!choice) return null;
  const runtime = await createRuntime(agentDir);
  const model = runtime.getModel(choice.provider, choice.model);
  if (!model || !runtime.hasConfiguredAuth(model.provider)) return null;
  const subscription =
    runtime.isUsingSubscription(model.provider) || String(model.api).includes('codex');
  return {
    choice,
    label: `${choice.provider}/${choice.model}`,
    async complete(system, user, signal) {
      const response = await runtime.completeSimple(
        model,
        {
          systemPrompt: system,
          messages: [{ role: 'user', content: user, timestamp: Date.now() }],
        },
        {
          maxRetries: 1,
          ...(signal ? { signal } : {}),
          ...(subscription ? {} : { maxTokens: Math.min(4000, model.maxTokens || 4000) }),
          ...(model.reasoning ? { reasoning: 'low' as const } : {}),
        },
      );
      if (response.stopReason === 'error' || response.stopReason === 'aborted')
        throw new UserError(
          `The model call failed: ${response.errorMessage ?? response.stopReason}.`,
        );
      const text = response.content
        .filter((part) => part.type === 'text')
        .map((part) => (part as { text: string }).text)
        .join('');
      return {
        text,
        usage: {
          input: response.usage.input,
          output: response.usage.output,
          cost: response.usage.cost.total,
        },
      };
    },
  };
}

/** Whether MyPi can use a model, and if not, the one thing to do (doctor, Home and first run). */
export async function modelStatus(
  agentDir: string,
): Promise<{ ok: boolean; label: string; fix: string }> {
  const llm = await contextLlm(agentDir).catch(() => null);
  if (llm) return { ok: true, label: `Model: ${llm.label}`, fix: '' };
  const choice = contextDefaultModel(readSettings(agentDir));
  let logins: string[] = [];
  try {
    logins = Object.keys(JSON.parse(readFileSync(join(agentDir, 'auth.json'), 'utf8')) as object);
  } catch {
    /* no logins yet */
  }
  const login = `Start \`${commandName()}\` and type /login (OpenAI → Sign in with ChatGPT, or another provider).`;
  if (!logins.length) return { ok: false, label: 'Model login', fix: login };
  if (choice && !logins.includes(choice.provider))
    return {
      ok: false,
      label: `Model ${choice.provider}/${choice.model}`,
      fix: `You are logged in to ${logins.join(', ')}. In \`${commandName()}\`, type /model to pick one of its models, or /login to ${choice.provider}.`,
    };
  return {
    ok: false,
    label: 'Model',
    fix: `In \`${commandName()}\`, type /model to choose a model.`,
  };
}
