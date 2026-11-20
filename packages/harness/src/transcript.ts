// A run's transcript in Pi's session format (0.23), so MyPi's live research viewer and chat reader
// show a Claude Code or Codex run the same way as a Pi run. Written as it happens; never resumed.
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

export class PiTranscript {
  private last: string | null = null;
  /** Go on writing a transcript (a chat opened again): after its last entry. */
  static append(file: string) {
    const t = Object.create(PiTranscript.prototype) as PiTranscript;
    Object.assign(t, { file, last: null });
    try {
      const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
      for (let i = lines.length - 1; i >= 0 && !t.last; i--) {
        const entry = JSON.parse(lines[i]!) as { id?: unknown; type?: string };
        if (entry.type === 'message' && typeof entry.id === 'string') t.last = entry.id;
      }
    } catch {
      /* unreadable: new entries start a branch of their own */
    }
    return t;
  }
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
