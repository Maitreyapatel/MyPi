export interface LlmUsage {
  input: number;
  output: number;
  cost: number;
}
/** A single-shot model call. The app wires this to the context's Pi login. */
export interface Llm {
  readonly label: string;
  complete(
    system: string,
    user: string,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: LlmUsage }>;
}
/** Find the first balanced JSON object in model output (tolerates prose and code fences). */
export function parseJsonLoose(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) throw new Error('The model did not return JSON.');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error('The model returned incomplete JSON.');
}
/** Call the model for JSON, retrying once with a stricter reminder if parsing fails. */
export async function completeJson<T>(
  llm: Llm,
  system: string,
  user: string,
  check: (value: unknown) => T,
  signal?: AbortSignal,
): Promise<{ value: T; usage: LlmUsage; calls: number }> {
  const usage: LlmUsage = { input: 0, output: 0, cost: 0 };
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await llm.complete(
      system,
      attempt ? `${user}\n\nReturn only one JSON object, with no other text.` : user,
      signal,
    );
    usage.input += response.usage.input;
    usage.output += response.usage.output;
    usage.cost += response.usage.cost;
    try {
      return { value: check(parseJsonLoose(response.text)), usage, calls: attempt + 1 };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('The model returned unusable JSON.');
}
