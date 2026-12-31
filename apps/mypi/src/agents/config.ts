import { accessSync, constants, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { AGENTS, agentHomes, commandName, type OtherAgent } from '@mypi/shared';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** The hook events MyPi listens to, with the timeout (seconds) each agent gives the hook. */
export const HOOK_EVENTS: [string, number][] = [
  ['SessionStart', 5],
  ['UserPromptSubmit', 5],
  ['PreCompact', 10],
  ['Stop', 5],
  ['SessionEnd', 3],
  // 0.34: before an edit, the team rules for its files. The hook gives up by itself after 0.4 s.
  ['PreToolUse', 2],
];
/** The hook events of MyPi 0.33 and older: an upgrade adds only events not in this set. */
export const HOOK_EVENTS_BEFORE_034 = [
  'SessionStart',
  'UserPromptSubmit',
  'PreCompact',
  'Stop',
  'SessionEnd',
];
/** The edit hook's event (0.34). It runs only for the agent's editing tools. */
export const EDIT_HOOK = 'PreToolUse';
/**
 * The agent's editing tools, as its hook matcher names them. Codex's `apply_patch` also answers to
 * the names Edit and Write.
 */
export const EDIT_MATCHER: Record<OtherAgent, string> = {
  'claude-code': 'Edit|Write|MultiEdit|NotebookEdit',
  codex: 'apply_patch|Edit|Write',
};
/** Tools Claude Code may call without asking: reading memory, runs, evidence and threads, and saving a note. */
export const CLAUDE_ALLOWED = [
  'memory_search',
  'memory_brief',
  'memory_recent_work',
  'memory_save',
  'research_status',
  'research_report',
  'research_inbox',
  // 0.33: the evidence card reads only.
  'evidence_show',
  // 0.35: a thread with a teammate, as both read it. `team_ask` sends something, so it asks.
  'team_thread',
  // 0.36: the team's board, and a goal for it that waits for the person on their own computer.
  'team_board',
  'team_propose_goal',
  // 0.38: an expert of this project reads only.
  'memory_expert',
].map((t) => `mcp__mypi__${t}`);
/** Settings MyPi passes on to the agent's MCP server and hooks when they are set here. */
const PASS_ENV = ['MYPI_CONTEXT', 'MYPI_CONFIG_DIR', 'MYPI_DATA_DIR', 'MYPI_COMMAND_NAME'];
export const passEnv = (env: NodeJS.ProcessEnv) =>
  Object.fromEntries(PASS_ENV.filter((k) => env[k]).map((k) => [k, env[k]!]));
const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/** How the agents start MyPi: the installed launcher, else this very node and entry file. */
export function launcher(env: NodeJS.ProcessEnv = process.env): string[] {
  const bin = join(env.HOME ?? homedir(), '.local', 'bin', commandName(env));
  try {
    if (readFileSync(bin, 'utf8').includes('MyPi launcher (install.sh)')) return [bin];
  } catch {
    /* not installed with install.sh */
  }
  return [process.execPath, ...process.execArgv, process.argv[1]!];
}
/** The hook command line an agent runs: `<mypi> hook <agent>`, with any MyPi settings in front. */
export function hookCommand(agent: OtherAgent, env: NodeJS.ProcessEnv = process.env): string {
  const pass = Object.entries(passEnv(env)).map(([k, v]) => `${k}=${quote(v)}`);
  return [...(pass.length ? ['env', ...pass] : []), ...launcher(env), 'hook', agent]
    .map((part, i) => (pass.length && i <= pass.length ? part : quote(part)))
    .join(' ');
}
const ours = (agent: OtherAgent) => (entry: unknown) =>
  isObject(entry) &&
  Array.isArray(entry.hooks) &&
  entry.hooks.some((h) => isObject(h) && String(h.command ?? '').endsWith(` hook ${agent}`));
/** MyPi's entry for one event: the edit hook names the editing tools it runs for. */
const entry = (agent: OtherAgent, event: string, command: string, timeout: number) => ({
  ...(event === EDIT_HOOK ? { matcher: EDIT_MATCHER[agent] } : {}),
  hooks: [{ type: 'command', command, timeout }],
});
/** Settings with MyPi's hooks removed, then added again with `command` (null: removed only). */
export function withHooks(settings: Json, agent: OtherAgent, command: string | null): Json {
  const hooks = isObject(settings.hooks) ? { ...settings.hooks } : {};
  for (const [event, timeout] of HOOK_EVENTS) {
    const kept = (Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []).filter(
      (e) => !ours(agent)(e),
    );
    if (command) kept.push(entry(agent, event, command, timeout));
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  const next = { ...settings };
  if (Object.keys(hooks).length) next.hooks = hooks;
  else delete next.hooks;
  return next;
}
const hasOurs = (settings: Json, agent: OtherAgent, event: string) =>
  isObject(settings.hooks) &&
  Array.isArray(settings.hooks[event]) &&
  (settings.hooks[event] as unknown[]).some(ours(agent));
export const hasHooks = (settings: Json, agent: OtherAgent) =>
  hasOurs(settings, agent, 'UserPromptSubmit');
/** Whether MyPi's edit hook is there (0.34). */
export const hasEditHook = (settings: Json, agent: OtherAgent) =>
  hasOurs(settings, agent, EDIT_HOOK);
/**
 * Hooks a newer MyPi adds, for an agent an older MyPi connected (0.34: the edit hook). `known` is
 * the set of events the older MyPi had. Only events not in it are added, and only where MyPi's
 * hook is missing: a hook of an older set the person took out stays out. Each goes at the end of
 * its event, with the command MyPi's prompt hook already runs. Nothing else moves, so hooks Codex
 * already trusts stay trusted. Null: nothing to add.
 */
export function withNewHooks(
  settings: Json,
  agent: OtherAgent,
  known: readonly string[] = HOOK_EVENTS_BEFORE_034,
): Json | null {
  if (!hasHooks(settings, agent)) return null;
  const prompt = (settings.hooks as Json).UserPromptSubmit as unknown[];
  const command = (prompt.find(ours(agent)) as { hooks: Json[] }).hooks
    .map((h) => String(h.command ?? ''))
    .find((c) => c.endsWith(` hook ${agent}`))!;
  const missing = HOOK_EVENTS.filter(
    ([event]) => !known.includes(event) && !hasOurs(settings, agent, event),
  );
  if (!missing.length) return null;
  const hooks = { ...(settings.hooks as Json) };
  for (const [event, timeout] of missing)
    hooks[event] = [
      ...(Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []),
      entry(agent, event, command, timeout),
    ];
  return { ...settings, hooks };
}
/** Claude Code settings that let MyPi's read and save tools run without a prompt (or not). */
export function withAllowed(settings: Json, on: boolean): Json {
  const permissions = isObject(settings.permissions) ? { ...settings.permissions } : {};
  const allow = (Array.isArray(permissions.allow) ? (permissions.allow as unknown[]) : []).filter(
    (rule) => !CLAUDE_ALLOWED.includes(String(rule)),
  );
  if (on) allow.push(...CLAUDE_ALLOWED);
  if (allow.length) permissions.allow = allow;
  else delete permissions.allow;
  const next = { ...settings };
  if (Object.keys(permissions).length) next.permissions = permissions;
  else delete next.permissions;
  return next;
}
const MCP_TABLE = /^\[mcp_servers\.mypi\]\s*$/m;
/**
 * Codex's config.toml after `codex mcp add mypi`: MyPi's tools run without a prompt, except
 * starting a research run (it spends the person's model budget).
 */
export function codexApprovals(toml: string): string {
  const at = toml.search(MCP_TABLE);
  if (at < 0) return toml;
  const header = toml.indexOf('\n', at);
  const end = toml.slice(header + 1).search(/^\[/m);
  const body = end < 0 ? toml.slice(header + 1) : toml.slice(header + 1, header + 1 + end);
  let next = toml;
  if (!/^default_tools_approval_mode\s*=/m.test(body))
    next = `${next.slice(0, header + 1)}default_tools_approval_mode = "approve"\n${next.slice(header + 1)}`;
  if (!/^\[mcp_servers\.mypi\.tools\.research_start\]/m.test(next))
    next = `${next.replace(/\n*$/, '\n')}\n[mcp_servers.mypi.tools.research_start]\napproval_mode = "prompt"\n`;
  return next;
}
export const codexHasMcp = (toml: string) => MCP_TABLE.test(toml);
/** Codex's config.toml without any [mcp_servers.mypi…] table (what `codex mcp remove` may leave). */
export function withoutCodexMcp(toml: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of toml.split('\n')) {
    if (/^\[/.test(line)) skipping = /^\[mcp_servers\.mypi(\]|\.)/.test(line);
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
/** The agent's command on PATH, if it is installed. */
export function findBinary(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = join(dir, name);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* not here */
    }
  }
  return null;
}
/** The files MyPi changes for each agent. */
export function agentFiles(agent: OtherAgent, env: NodeJS.ProcessEnv = process.env) {
  const homes = agentHomes(env);
  return agent === 'claude-code'
    ? { hooks: join(homes['claude-code'].home, 'settings.json'), mcp: homes['claude-code'].config }
    : { hooks: join(homes.codex.home, 'hooks.json'), mcp: homes.codex.config };
}
const readText = (path: string) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};
export const readJsonFile = (path: string): Json => {
  try {
    const value = JSON.parse(readText(path) || '{}') as unknown;
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
};
export interface AgentConnection {
  agent: OtherAgent;
  installed: string | null;
  mcp: boolean;
  hooks: boolean;
  /** 0.34: MyPi's hook before an edit, which brings the team rules for its files. */
  edits: boolean;
  /**
   * Codex runs a new hook only once the person trusted it there (0.23). Null: not Codex, or no
   * hooks of MyPi's. Read from Codex's own record of trusted hooks; never written by MyPi.
   */
  trusted?: boolean | null;
}
const snake = (event: string) => event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
/** Whether Codex has a trust record for each of MyPi's hooks (by file, event and place). */
export function codexHooksTrusted(env: NodeJS.ProcessEnv = process.env): boolean | null {
  const files = agentFiles('codex', env);
  const hooks = readJsonFile(files.hooks).hooks;
  if (!isObject(hooks)) return null;
  const toml = readText(files.mcp);
  const ours = Object.entries(hooks).flatMap(([event, entries]) =>
    (Array.isArray(entries) ? entries : []).flatMap((entry, i) =>
      isObject(entry) && Array.isArray(entry.hooks)
        ? entry.hooks
            .map((h, j) => ({ h, j }))
            .filter(({ h }) => isObject(h) && String(h.command ?? '').endsWith(' hook codex'))
            .map(({ j }) => `${files.hooks}:${snake(event)}:${i}:${j}`)
        : [],
    ),
  );
  if (!ours.length) return null;
  return ours.every((key) => toml.includes(`[hooks.state.${JSON.stringify(key)}]`));
}
/** Whether an agent is installed and has MyPi's MCP server and hooks (read from its own files). */
export function connection(
  agent: OtherAgent,
  env: NodeJS.ProcessEnv = process.env,
): AgentConnection {
  const files = agentFiles(agent, env);
  const mcp =
    agent === 'claude-code'
      ? isObject(readJsonFile(files.mcp).mcpServers) &&
        'mypi' in (readJsonFile(files.mcp).mcpServers as Json)
      : codexHasMcp(readText(files.mcp));
  const hooks = readJsonFile(files.hooks);
  return {
    agent,
    installed: findBinary(AGENTS[agent].binary, env),
    mcp,
    hooks: hasHooks(hooks, agent),
    edits: hasEditHook(hooks, agent),
    ...(agent === 'codex' ? { trusted: codexHooksTrusted(env) } : {}),
  };
}
