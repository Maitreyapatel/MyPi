// A run's transcript in Pi's session format (0.23), so MyPi's live research viewer and chat reader
// show a Claude Code or Codex run the same way as a Pi run. Written as it happens; never resumed.
import { randomBytes } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';

export class PiTranscript {
  private last: string | null = null;
  constructor(
    readonly file: string,
    cwd: string,
  ) {
    writeFileSync(
      file,
      `${JSON.stringify({ type: 'session', version: 3, id: randomBytes(8).toString('hex'), timestamp: new Date().toISOString(), cwd })}\n`,
      { mode: 0o600 },
    );
  }
  private add(message: Record<string, unknown>) {
    const id = randomBytes(4).toString('hex');
    const entry = {
      type: 'message',
      id,
      parentId: this.last,
      timestamp: new Date().toISOString(),
      message: { timestamp: Date.now(), ...message },
    };
    this.last = id;
    try {
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
    } catch {
      /* the folder went away: the run goes on without its transcript */
    }
  }
  user(text: string) {
    this.add({ role: 'user', content: [{ type: 'text', text }] });
  }
  assistant(text: string) {
    this.add({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' });
  }
  toolCall(id: string, name: string, args: Record<string, unknown>) {
    this.add({
      role: 'assistant',
      content: [{ type: 'toolCall', id, name, arguments: args }],
      stopReason: 'toolUse',
    });
  }
  toolResult(id: string, name: string, text: string, isError: boolean, details?: unknown) {
    this.add({
      role: 'toolResult',
      toolCallId: id,
      toolName: name,
      content: [{ type: 'text', text }],
      isError,
      ...(details === undefined ? {} : { details }),
    });
  }
}
