import { readFileSync } from 'node:fs';
import { ipc, isOtherAgent, UserError, type OtherAgent } from '@mypi/shared';
import { findDaemon, wakeDaemon } from './daemon.js';
import { McpServer, ToolError } from './server.js';
import { instructions, mcpSession, memoryTools, ROUTES, type Call } from './tools.js';

const VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;
const guessAgent = (env: NodeJS.ProcessEnv): OtherAgent =>
  env.CLAUDECODE || env.CLAUDE_CODE_SESSION_ID ? 'claude-code' : 'codex';
/**
 * `mypi mcp-server --agent claude-code|codex`: MyPi's memory and research as MCP tools over stdio.
 * Stdout carries only protocol messages; anything else printed goes to stderr.
 */
export async function serveMcp(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const flag = args.indexOf('--agent');
  const named = flag >= 0 ? args[flag + 1] : undefined;
  const agent = isOtherAgent(named) ? named : guessAgent(env);
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  console.log = console.info = console.debug = console.error;
  process.stdout.on('error', () => process.exit(0));
  // A run MyPi itself started gets its own tools; it never reaches back into the daemon.
  const handle = env.MYPI_HARNESS ? null : findDaemon(env);
  const call: Call = async (route, body, options = {}) => {
    if (!ROUTES.has(route)) throw new ToolError(`MyPi does not offer ${route} here.`);
    if (!handle)
      throw new ToolError('MyPi has no memory set up yet. Run `mypi` once in a terminal.');
    const send = () =>
      ipc<never>(handle.socket, route, body, {
        timeout: options.timeout ?? 10_000,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    try {
      return await send();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ECONNREFUSED') {
        if (error instanceof UserError && error.fix)
          throw new ToolError(`${error.message} ${error.fix}`);
        throw error;
      }
      await wakeDaemon(handle);
      return send();
    }
  };
  const server = new McpServer({
    name: 'mypi',
    version: VERSION,
    instructions: instructions(agent),
    tools: memoryTools(agent, call, mcpSession(agent, env)),
    send: (line) => void write(`${line}\n`),
  });
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      server.receive(line);
    }
  });
  await new Promise<void>((resolve) => process.stdin.on('end', resolve));
}
