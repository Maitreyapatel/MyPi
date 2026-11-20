#!/usr/bin/env node
// The `mypi` entry. Hooks (every prompt) and the MCP server, used by Claude Code and Codex, skip the
// CLI; so does the relay to MyPi's tools in runs MyPi itself starts (0.23).
const [command, ...rest] = process.argv.slice(2);
if (command === 'hook') {
  const { runHook } = await import('@mypi/mcp/hook');
  await runHook(rest[0] ?? '');
} else if (command === 'mcp-server') {
  const { serveMcp } = await import('@mypi/mcp');
  await serveMcp(rest);
  process.exit(0);
} else if (command === 'mcp-relay') {
  const { relay } = await import('@mypi/harness/relay');
  await relay(rest[0] ?? '');
  process.exit(0);
} else await import('./index.js');
