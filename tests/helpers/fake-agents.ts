import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Stand-in `claude` and `codex` commands (0.23) in `<root>/bin`, scripted per test. Each answers
 * `--version` and the sign-in check from the script; `run` (optional) is the body of a Node
 * function `(args, stdin) => void` for everything else (drivers, one-shot calls).
 */
export interface FakeAgent {
  version?: string;
  signedIn?: boolean;
  run?: string;
}
export function fakeAgents(root: string, agents: { claude?: FakeAgent; codex?: FakeAgent }) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const write = (name: string, body: string) => {
    const file = join(bin, name);
    writeFileSync(file, `#!${process.execPath}\n${body}\n`);
    chmodSync(file, 0o755);
  };
  if (agents.claude) {
    const c = agents.claude;
    write(
      'claude',
      `const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('${c.version ?? '2.1.327'} (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: ${c.signedIn !== false}, authMethod: ${c.signedIn !== false ? "'claude.ai'" : 'null'} }));
  process.exit(${c.signedIn !== false ? 0 : 1});
}
${c.run ? `(${c.run})(args);` : 'process.exit(2);'}`,
    );
  }
  if (agents.codex) {
    const c = agents.codex;
    write(
      'codex',
      `const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli ${c.version ?? '0.163.0'}'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') {
  console.error(${c.signedIn !== false ? "'Logged in using ChatGPT'" : "'Not logged in'"});
  process.exit(${c.signedIn !== false ? 0 : 1});
}
${c.run ? `(${c.run})(args);` : 'process.exit(2);'}`,
    );
  }
  return bin;
}
