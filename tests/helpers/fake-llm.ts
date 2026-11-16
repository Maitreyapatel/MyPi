import type { Llm } from '@mypi/memory';

/** A scripted Llm: each call returns the next response (string or function of the prompt). */
export function fakeLlm(
  responses: (string | ((system: string, user: string) => string))[],
): Llm & { calls: { system: string; user: string }[] } {
  const calls: { system: string; user: string }[] = [];
  return {
    label: 'fake/model',
    calls,
    async complete(system, user) {
      calls.push({ system, user });
      const next = responses[Math.min(calls.length - 1, responses.length - 1)];
      const text = typeof next === 'function' ? next(system, user) : (next ?? '{}');
      return {
        text,
        usage: { input: Math.ceil(user.length / 4), output: Math.ceil(text.length / 4), cost: 0 },
      };
    },
  };
}
