import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ResourceLoader,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { commandName, redact, truncate, UserError } from '@mypi/shared';

export interface ModelChoice {
  provider: string;
  model: string;
  reasoning: string;
}
export interface AgentUsage {
  input: number;
  output: number;
  cost: number;
}
export interface ProviderLimit {
  /** True when the provider refused outright (usage limit, quota); false for a retried 429. */
  hard: boolean;
  resetAt: number | null;
  message: string;
}
/** Recognize rate and usage limits (incl. ChatGPT's "Try again in ~N min") and when they reset. */
export function providerLimit(message: string, now = Date.now()): ProviderLimit | null {
  if (
    !/usage.?limit|rate.?limit|\b429\b|too many requests|quota|resource.?exhausted/i.test(message)
  )
    return null;
  const minutes = /try again in ~?\s*(\d+(?:\.\d+)?)\s*(min|minute|h|hour|s|sec)/i.exec(message);
  let resetAt: number | null = null;
  if (minutes) {
    const n = Number(minutes[1]);
    const unit = minutes[2]!.toLowerCase();
    resetAt = now + n * (unit.startsWith('h') ? 3_600_000 : unit.startsWith('s') ? 1000 : 60_000);
  }
  return { hard: true, resetAt, message: message.slice(0, 300) };
}
export interface AgentActivity {
  kind: 'tool' | 'writing' | 'thinking' | 'said' | 'retry' | 'compacting' | 'quiet';
  text: string;
}
export interface AgentHandle {
  /** Deliver a message after the current tool calls finish (before the next model call). */
  steer(text: string): void;
  abort(): void;
  /** Where the transcript is being written (for live viewing). */
  sessionFile?: string | null;
}
export interface AgentResult {
  usage: AgentUsage;
  log: string[];
  error: string | null;
  timedOut: boolean;
  rateLimited: boolean;
  limit: ProviderLimit | null;
  /** Provider retries Pi made on rate limits (an early warning). */
  softLimits: number;
  stuck: boolean;
  toolCalls: number;
  sessionFile: string | null;
}
export interface AgentOptions {
  agentDir: string;
  scratch: string;
  model: ModelChoice;
  cwd: string;
  system: string;
  prompt: string;
  /** Sent once if the agent stops without finishing (e.g. without submitting). */
  nudge?: string | undefined;
  done?: () => boolean;
  tools: ToolDefinition[];
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  onLog?: (line: string) => void;
  /** Keep the transcript as a Pi session file here (for viewing; never resumed). */
  sessionDir?: string | undefined;
  onActivity?: (activity: AgentActivity) => void;
  onStart?: (handle: AgentHandle) => void;
  /** No model or tool activity for this long: nudge once, abort 3 minutes later. */
  quietMs?: number | undefined;
  maxToolCalls?: number | undefined;
}
export async function modelRuntime(agentDir: string) {
  return ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
    modelsStorePath: join(agentDir, 'models-store.json'),
    allowModelNetwork: false,
  });
}
function loader(system: string): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => system,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}
const argSummary = (args: unknown) => {
  const a = (args ?? {}) as Record<string, unknown>;
  return truncate(String(a.command ?? a.path ?? a.query ?? a.hypothesis ?? ''), 160).replace(
    /\s+/g,
    ' ',
  );
};
const retries = () => {
  const value = Number(process.env.MYPI_AGENT_RETRIES ?? 3);
  return Number.isInteger(value) && value >= 0 ? value : 3;
};
/** Run one Pi agent session in the worktree with the given tools. Uses the context's own login. */
export interface SessionOptions {
  agentDir: string;
  scratch: string;
  model: ModelChoice;
  cwd: string;
  system: string;
  tools: ToolDefinition[];
  /** New transcript file in this folder (default: in memory only). */
  sessionDir?: string | undefined;
  /** Reopen this transcript file instead (multi-turn chats). */
  sessionFile?: string | undefined;
}
/** A Pi agent session with only the given tools, on the context's own login. */
export async function createSession(options: SessionOptions) {
  const runtime = await modelRuntime(options.agentDir);
  const model = runtime.getModel(options.model.provider, options.model.model);
  if (!model)
    throw new UserError(
      `Model ${options.model.provider}/${options.model.model} is not available.`,
      'Check /login and /model in mypi.',
    );
  if (!runtime.hasConfiguredAuth(model.provider))
    throw new UserError(
      `Not logged in to ${model.provider}.`,
      `Start ${commandName()} and type /login.`,
    );
  await mkdir(options.scratch, { recursive: true, mode: 0o700 });
  if (options.sessionDir) await mkdir(options.sessionDir, { recursive: true, mode: 0o700 });
  const maxRetries = retries();
  const { session } = await createAgentSession({
    cwd: options.cwd,
    agentDir: options.scratch,
    model,
    modelRuntime: runtime,
    thinkingLevel: (['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(
      options.model.reasoning,
    )
      ? options.model.reasoning
      : 'medium') as 'medium',
    resourceLoader: loader(options.system),
    tools: options.tools.map((tool) => tool.name),
    noTools: 'builtin',
    customTools: options.tools,
    sessionManager: options.sessionFile
      ? SessionManager.open(options.sessionFile, options.sessionDir)
      : options.sessionDir
        ? SessionManager.create(options.cwd, options.sessionDir)
        : SessionManager.inMemory(options.cwd),
    settingsManager: SettingsManager.inMemory({
      compaction: { enabled: true },
      retry: { enabled: maxRetries > 0, maxRetries: Math.max(1, maxRetries) },
    }),
  });
  return session;
}
export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const session = await createSession(options);
  const result: AgentResult = {
    usage: { input: 0, output: 0, cost: 0 },
    log: [],
    error: null,
    timedOut: false,
    rateLimited: false,
    limit: null,
    softLimits: 0,
    stuck: false,
    toolCalls: 0,
    sessionFile: session.sessionFile ?? null,
  };
  const note = (line: string) => {
    const clean = redact(line);
    result.log.push(clean);
    options.onLog?.(clean);
  };
  let lastEvent = Date.now();
  let toolsRunning = 0;
  let lastWriting = 0;
  const activity = (kind: AgentActivity['kind'], text: string) =>
    options.onActivity?.({ kind, text: redact(text) });
  const stop = () => void session.abort().catch(() => {});
  const unsubscribe = session.subscribe((event) => {
    lastEvent = Date.now();
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const message = event.message;
      result.usage.input += message.usage.input;
      result.usage.output += message.usage.output;
      result.usage.cost += message.usage.cost.total;
      const text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => (part as { text: string }).text)
        .join('')
        .trim();
      if (text) {
        note(`agent: ${truncate(text, 1200)}`);
        activity('said', truncate(text.replace(/\s+/g, ' '), 200));
      }
      if (message.stopReason === 'error') {
        result.error = message.errorMessage ?? 'model error';
        result.limit = providerLimit(result.error);
        if (result.limit) result.rateLimited = true;
      }
    } else if (event.type === 'message_update') {
      const inner = event.assistantMessageEvent;
      if (Date.now() - lastWriting > 1500) {
        if (inner.type === 'thinking_delta') activity('thinking', 'thinking…');
        else if (inner.type === 'text_delta') activity('writing', 'writing a reply…');
        lastWriting = Date.now();
      }
    } else if (event.type === 'tool_execution_start') {
      toolsRunning++;
      result.toolCalls++;
      const args = argSummary(event.args);
      note(`tool ${event.toolName}: ${args}`);
      activity('tool', `${event.toolName}${args ? `: ${args}` : ''}`);
      if (options.maxToolCalls && result.toolCalls > options.maxToolCalls) {
        note(`stopped: more than ${options.maxToolCalls} tool calls`);
        stop();
      }
    } else if (event.type === 'tool_execution_end') {
      toolsRunning = Math.max(0, toolsRunning - 1);
      if (event.isError) note(`  ✗ ${event.toolName} failed`);
    } else if (event.type === 'auto_retry_start') {
      if (providerLimit(event.errorMessage)) result.softLimits++;
      activity('retry', `provider busy; retrying in ${Math.round(event.delayMs / 1000)}s`);
    } else if (event.type === 'compaction_start') activity('compacting', 'compacting context');
  });
  const timer = setTimeout(() => {
    result.timedOut = true;
    stop();
  }, options.timeoutMs);
  let nudgedQuiet = 0;
  const quiet = options.quietMs
    ? setInterval(() => {
        if (toolsRunning > 0) return (lastEvent = Date.now());
        const idle = Date.now() - lastEvent;
        if (!nudgedQuiet && idle > options.quietMs!) {
          nudgedQuiet = Date.now();
          activity('quiet', 'quiet for a while; nudged');
          void session
            .steer('You have been quiet for a while. Finish now with what you have.')
            .catch(() => {});
        } else if (nudgedQuiet && Date.now() - nudgedQuiet > 180_000 && idle > options.quietMs!) {
          result.stuck = true;
          note('stopped: no activity after a nudge');
          stop();
        }
      }, 15_000)
    : undefined;
  options.signal?.addEventListener('abort', stop, { once: true });
  options.onStart?.({
    steer: (text) => void session.steer(text).catch(() => {}),
    abort: stop,
    sessionFile: session.sessionFile ?? null,
  });
  try {
    await session.prompt(options.prompt);
    if (
      options.nudge &&
      options.done &&
      !options.done() &&
      !result.timedOut &&
      !result.stuck &&
      !options.signal?.aborted &&
      !result.error
    )
      await session.prompt(options.nudge);
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    result.limit ??= providerLimit(result.error);
    if (result.limit) result.rateLimited = true;
  } finally {
    clearTimeout(timer);
    if (quiet) clearInterval(quiet);
    options.signal?.removeEventListener('abort', stop);
    unsubscribe();
    result.sessionFile = session.sessionFile ?? result.sessionFile;
    session.dispose();
  }
  return result;
}
