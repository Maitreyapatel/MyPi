#!/usr/bin/env node
// The `mypi` entry. Hooks (every prompt) and the MCP server, used by Claude Code and Codex, skip the CLI.
const [command, ...rest] = process.argv.slice(2);
if (command === 'hook') {
  const { runHook } = await import('@mypi/mcp/hook');
  await runHook(rest[0] ?? '');
} else if (command === 'mcp-server') {
  const { serveMcp } = await import('@mypi/mcp');
  await serveMcp(rest);
  process.exit(0);
} else await import('./index.js');
