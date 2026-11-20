import { connect } from 'node:net';

/**
 * `mypi mcp-relay <socket>`: the MCP server an agent MyPi runs is told to start. It passes lines
 * between the agent (stdin, stdout) and MyPi's tool bridge (the socket), and nothing else.
 */
export function relay(socketPath: string): Promise<void> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    const done = () => {
      socket.destroy();
      resolve();
    };
    socket.on('error', done);
    socket.on('close', done);
    process.stdin.on('end', () => socket.end());
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
}
