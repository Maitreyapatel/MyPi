import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { AGENTS, UserError, writeFileAtomic, type OtherAgent } from '@mypi/shared';
import {
  agentFiles,
  codexApprovals,
  withoutCodexMcp,
  connection,
  hookCommand,
  launcher,
  passEnv,
  readJsonFile,
  withAllowed,
  withHooks,
  withNewHooks,
} from './config.js';

/** One change `mypi connect` makes: run the agent's own command, or rewrite one of its files. */
export interface Step {
  what: string;
  run?: string[];
  file?: { path: string; next: () => string };
  /** Files this step changes, backed up first as <file>.before-mypi. */
  touches: string[];
}
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
/** The steps that connect an agent to MyPi, or (remove) take MyPi out of it again. */
export function planConnect(
  agent: OtherAgent,
  remove: boolean,
  env: NodeJS.ProcessEnv = process.env,
): Step[] {
  const files = agentFiles(agent, env);
  const now = connection(agent, env);
  const bin = now.installed ?? AGENTS[agent].binary;
  const server = [...launcher(env), 'mcp-server', '--agent', agent];
  const pass = Object.entries(passEnv(env)).map(([k, v]) => `${k}=${v}`);
  const steps: Step[] = [];
  const scope = agent === 'claude-code' ? ['--scope', 'user'] : [];
  if (now.mcp || remove)
    steps.push({
      what: `remove MyPi's MCP server from ${files.mcp}`,
      run: [bin, 'mcp', 'remove', ...scope, 'mypi'],
      touches: [files.mcp],
    });
  if (!remove)
    steps.push({
      what: `add MyPi's MCP server (${server.join(' ')})`,
      run:
        agent === 'claude-code'
          ? [
              bin,
              'mcp',
              'add',
              ...scope,
              // The name before `-e`: from Claude Code 2.1.352, `-e` takes every word after it,
              // so a name after it is read as a variable and the add fails.
              'mypi',
              ...pass.flatMap((p) => ['-e', p]),
              '--',
              ...server,
            ]
          : [bin, 'mcp', 'add', 'mypi', ...pass.flatMap((p) => ['--env', p]), '--', ...server],
      touches: [files.mcp],
    });
  if (remove && agent === 'codex')
    steps.push({
      what: `remove MyPi's tool settings from ${files.mcp}`,
      file: { path: files.mcp, next: () => withoutCodexMcp(read(files.mcp)) },
      touches: [files.mcp],
    });
  if (!remove && agent === 'codex')
    steps.push({
      what: `let MyPi's tools run without a prompt, except starting a research run (${files.mcp})`,
      file: { path: files.mcp, next: () => codexApprovals(read(files.mcp)) },
      touches: [files.mcp],
    });
  const hooks = remove ? null : hookCommand(agent, env);
  steps.push({
    what: remove
      ? `remove MyPi's hooks from ${files.hooks}`
      : `add hooks that bring your notes to each prompt and team rules to each edit (${files.hooks})`,
    file: {
      path: files.hooks,
      next: () => {
        const base = withHooks(readJsonFile(files.hooks), agent, hooks);
        return json(agent === 'claude-code' ? withAllowed(base, !remove) : base);
      },
    },
    touches: [files.hooks],
  });
  return steps;
}
/** Run the steps, backing up each file the first time MyPi changes it. */
export async function applySteps(steps: Step[], say: (line: string) => void = () => {}) {
  for (const step of steps) {
    for (const path of step.touches)
      if (existsSync(path) && !existsSync(`${path}.before-mypi`))
        copyFileSync(path, `${path}.before-mypi`);
    if (step.run) {
      const result = spawnSync(step.run[0]!, step.run.slice(1), {
        encoding: 'utf8',
        timeout: 60_000,
      });
      // Removing a server that isn't there is fine.
      if (result.status !== 0 && !step.run.includes('remove'))
        throw new UserError(
          `${step.run.slice(0, 3).join(' ')} failed: ${(result.stderr || result.stdout || String(result.error ?? '')).trim().slice(0, 300)}`,
          'Check that the agent works on its own, then run mypi connect again.',
        );
    }
    if (step.file) {
      const mode = existsSync(step.file.path) ? statSync(step.file.path).mode & 0o777 : 0o600;
      await writeFileAtomic(step.file.path, step.file.next(), mode);
    }
    say(`  ${step.what}`);
  }
}
/**
 * After an upgrade (0.34): the hooks this MyPi adds, for an agent an older one connected. Only
 * hooks of events not in `known` (the older MyPi's set) are added, where they are missing; the
 * person's own and MyPi's others stay as they are. The file is backed up first, as `mypi connect`
 * does. True when something was added.
 */
export async function addNewHooks(
  agent: OtherAgent,
  known: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const { hooks: path } = agentFiles(agent, env);
  if (!existsSync(path)) return false;
  const next = withNewHooks(readJsonFile(path), agent, known);
  if (!next) return false;
  if (!existsSync(`${path}.before-mypi`)) copyFileSync(path, `${path}.before-mypi`);
  await writeFileAtomic(path, json(next), statSync(path).mode & 0o777);
  return true;
}
