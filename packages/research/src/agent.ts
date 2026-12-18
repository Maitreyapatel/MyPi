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
import {
  AGENT_LABEL,
  commandName,
  isOtherAgent,
  redact,
  truncate,
  UserError,
  type Agent,
} from '@mypi/shared';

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
/** The agent cannot run here at all (0.32): its sign-in or its model, whatever the attempt does. */
export interface CannotRun {
  /** `model`: the model cannot be used; `login`: the sign-in, the key or the account. */
  kind: 'login' | 'model';
  /** The provider's own words, short: a JSON body unwrapped to its `message`. */
  message: string;
}
// A model's name as providers quote it: 'gpt-6.1-sol', `gpt-5`, or provider/model.
const MODEL_NAME = String.raw`(?:['"\`][^'"\`\n]{1,80}['"\`]|[\w.-]+\/[\w.:/-]+)`;
const UNUSABLE = String.raw`(?:is\s+)?(?:not\s+supported|not\s+available|does\s+not\s+exist)`;
const MODEL_ERRORS = [
  /\bmodel_not_found\b/i,
  new RegExp(String.raw`\bmodel\s+${MODEL_NAME}\s+${UNUSABLE}`, 'i'),
  new RegExp(String.raw`${MODEL_NAME}\s+model\s+${UNUSABLE}`, 'i'),
  /\bno model is selected\b/i,
  /\bissue with the selected model\b/i,
];
const LOGIN_ERRORS = [
  /\boauth\b.{0,60}\b(?:refresh|token)\b.{0,60}\b(?:failed|expired|revoked)\b/i,
  /^\W*not (?:logged|signed) in\b/i,
  /\b(?:run|type)\s+\/login\b/i,
  /\b(?:login|log-?in|sign-?in|authentication)\s+(?:is\s+)?required\b/i,
  /\b(?:invalid|incorrect)\s+(?:x-)?api[\s_-]?key\b/i,
  /\bauthentication[_ ]error\b/i,
  /\bfailed to authenticate\b/i,
  /^\W*unauthori[sz]ed\b/i,
  /\b401\W{0,3}unauthori[sz]ed\b/i,
  /(?:^|\b(?:HTTP\S*|status(?:\s*code)?|code|error))\W{0,5}401\b/i,
  /\(401\)/,
  /\bcredit balance is too low\b/i,
];
// A network hiccup passes (a sign-in that could not be refreshed for it is not refused), and so
// does a model that is busy for now.
const NETWORK =
  /\b(?:fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network error|timed out)\b/i;
const BUSY = /\b(?:temporar\w*|overloaded|try again|high demand|capacity)\b/i;
/** Where a provider's JSON error keeps its words: `message`, `error.message`, … */
function messageIn(body: unknown, depth = 0): string | null {
  if (!body || typeof body !== 'object' || depth > 3) return null;
  const b = body as Record<string, unknown>;
  for (const key of ['message', 'error_description'])
    if (typeof b[key] === 'string' && (b[key] as string).trim()) return b[key] as string;
  return messageIn(b.error, depth + 1);
}
/** A provider's error in its own words, on one line: a JSON body unwrapped to its `message`. */
export function providerMessage(text: string, max = 200): string {
  let words = text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start)
    try {
      words = messageIn(JSON.parse(text.slice(start, end + 1))) ?? text;
    } catch {
      /* not JSON */
    }
  return truncate(words.replace(/\s+/g, ' ').trim(), max);
}
/**
 * Recognise an agent's error that no attempt can get past (0.32): an expired or refused sign-in, a
 * bad key, an account out of credit, or a model the account cannot use. Only the agent's own error
 * is read; a test that failed or a crash in the repository says none of these.
 */
export function agentCannotRun(message: string): CannotRun | null {
  if (!message || NETWORK.test(message)) return null;
  const kind =
    !BUSY.test(message) && MODEL_ERRORS.some((re) => re.test(message))
      ? 'model'
      : LOGIN_ERRORS.some((re) => re.test(message))
        ? 'login'
        : null;
  return kind && { kind, message: providerMessage(message) };
}
/** The people-facing name of the agent behind a run's model: Pi, Claude Code or Codex. */
export const agentOfModel = (provider: string): Agent => (isOtherAgent(provider) ? provider : 'pi');
/**
 * Why a run ended at once (0.32): "<Agent> could not run:", the provider's words, then the one
 * thing to do. `command` is how the person starts MyPi.
 */
export function cannotRunError(provider: string, problem: CannotRun, command = 'mypi'): string {
  const agent = agentOfModel(provider);
  const fix =
    agent === 'pi'
      ? `Run \`${command}\`, type /login and sign in again, then run it again.`
      : agent === 'claude-code'
        ? 'Run `claude auth login`, then run it again.'
        : problem.kind === 'model'
          ? "Codex's model is not available to your account: change `model` in ~/.codex/config.toml, or pick another model when you start, then run it again."
          : 'Run `codex login`, then run it again.';
  const said = problem.message.trim();
  return `${AGENT_LABEL[agent]} could not run: ${said}${/[.!?…]$/.test(said) ? '' : '.'} ${fix}`;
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
