// What MyPi knows about each agent on this computer (0.23): installed, which version, signed in,
// and what MyPi can do with it. Memory (hooks, tools, learning) works with any version; running
// sessions, research and chats needs the version MyPi was tested with (AGENTS[agent].floor) or
// newer. MyPi only asks the programs themselves; it never reads their sign-in files.
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { AGENTS, agentHomes, OTHER_AGENTS, type OtherAgent } from '@mypi/shared';
import { output } from './run.js';

export interface AgentStatus {
  agent: OtherAgent;
  label: string;
  /** Its command, when it is on PATH. */
  installed: string | null;
  version: string | null;
  /** Null when the program did not say. */
  signedIn: boolean | null;
  /** How it signs in: `claude.ai`, `api key`, `ChatGPT`, … */
  auth: string | null;
  can: { memory: boolean; watch: boolean; run: boolean };
  /** The one thing to do before MyPi can run it (null: nothing). */
  why: string | null;
}
/** The agent's command on PATH, if it is installed. */
export function findCommand(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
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
/** `2.1.327 (Claude Code)`, `codex-cli 0.163.0` → `2.1.327`, `0.163.0`. */
export const versionIn = (text: string | null) => /(\d+\.\d+\.\d+)/.exec(text ?? '')?.[1] ?? null;
/** Whether version `a` is at least `b` (numbers compared part by part). */
export function atLeast(a: string, b: string) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return true;
}
const SIGN_IN: Record<OtherAgent, string> = {
  'claude-code': 'claude auth login',
  codex: 'codex login',
};
const UPDATE: Record<OtherAgent, string> = {
  'claude-code': 'claude update',
  codex: 'codex update',
};
async function signedIn(agent: OtherAgent, command: string, env: NodeJS.ProcessEnv) {
  if (agent === 'claude-code') {
    const text = await output(command, ['auth', 'status'], env);
    try {
      const status = JSON.parse(text ?? '') as { loggedIn?: boolean; authMethod?: string };
      const key = env.ANTHROPIC_API_KEY ? 'api key' : null;
      return {
        signedIn: status.loggedIn === true || !!key,
        auth: key ?? status.authMethod ?? null,
      };
    } catch {
      return { signedIn: null, auth: null };
    }
  }
  const text = (await output(command, ['login', 'status'], env)) ?? '';
  const using = /logged in using (.+)/i.exec(text);
  if (using) return { signedIn: true, auth: using[1]!.trim() };
  return { signedIn: /not logged in/i.test(text) ? false : null, auth: null };
}
const cache = new Map<string, { at: number; status: AgentStatus }>();
const FRESH = 10 * 60_000;
/** What MyPi can do with one agent here. Cached per command and its version on disk. */
export async function detect(
  agent: OtherAgent,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AgentStatus> {
  const info = AGENTS[agent];
  const installed = findCommand(info.binary, env);
  const base = { agent, label: info.label, installed };
  if (!installed)
    return {
      ...base,
      version: null,
      signedIn: null,
      auth: null,
      can: { memory: false, watch: false, run: false },
      why: `Install ${info.label}.`,
    };
  let stamp = installed;
  try {
    stamp += `:${statSync(installed).mtimeMs}`;
  } catch {
    /* gone since */
  }
  const seen = cache.get(stamp);
  if (seen && Date.now() - seen.at < FRESH) return seen.status;
  const version = versionIn(await output(installed, ['--version'], env));
  const sign = await signedIn(agent, installed, env);
  const recent = !!version && atLeast(version, info.floor);
  const why = !recent
    ? `Update ${info.label} to ${info.floor} or newer: \`${UPDATE[agent]}\`.`
    : sign.signedIn === false
      ? `Sign in to ${info.label}: \`${SIGN_IN[agent]}\`.`
      : null;
  const status: AgentStatus = {
    ...base,
    version,
    ...sign,
    can: { memory: true, watch: true, run: recent && sign.signedIn !== false },
    why,
  };
  cache.set(stamp, { at: Date.now(), status });
  return status;
}
export const detectAll = (env: NodeJS.ProcessEnv = process.env) =>
  Promise.all(OTHER_AGENTS.map((agent) => detect(agent, env)));
/** Forget what detect found (after `mypi connect`, an update or a sign-in). */
export const forgetDetected = () => cache.clear();

export interface AgentModel {
  /** `claude-code/opus`, `codex/gpt-6.2-sol`; `…/default` is the agent's own choice. */
  id: string;
  name: string;
}
const CLAUDE_MODELS: [string, string][] = [
  ['default', 'its default model'],
  ['fable', 'Fable'],
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
];
/** The models an agent offers here: Claude Code's names, and the models Codex lists for you. */
export function agentModels(agent: OtherAgent, env: NodeJS.ProcessEnv = process.env): AgentModel[] {
  const label = AGENTS[agent].label;
  const own = { id: `${agent}/default`, name: `${label} (its default model)` };
  if (agent === 'claude-code')
    return CLAUDE_MODELS.map(([id, name]) =>
      id === 'default' ? own : { id: `${agent}/${id}`, name: `${label} · ${name}` },
    );
  try {
    const file = join(agentHomes(env).codex.home, 'models_cache.json');
    const cached = JSON.parse(readFileSync(file, 'utf8')) as { models?: unknown };
    const listed = (Array.isArray(cached.models) ? cached.models : [])
      .filter(
        (m): m is { slug: string; display_name?: string; visibility?: string; priority?: number } =>
          typeof m === 'object' && m !== null && typeof (m as { slug?: unknown }).slug === 'string',
      )
      .filter((m) => m.visibility !== 'hide' && /^[\w.:-]+$/.test(m.slug))
      .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
      .map((m) => ({ id: `${agent}/${m.slug}`, name: `${label} · ${m.display_name ?? m.slug}` }));
    return [own, ...listed];
  } catch {
    return [own];
  }
}
/** `claude-code/opus` → the agent and its model (null: a Pi model, or not a model ref). */
export function agentModel(
  ref: string | null | undefined,
): { agent: OtherAgent; model: string | null } | null {
  const m = /^(claude-code|codex)\/(.+)$/.exec(ref ?? '');
  if (!m) return null;
  return { agent: m[1] as OtherAgent, model: m[2] === 'default' ? null : m[2]! };
}
