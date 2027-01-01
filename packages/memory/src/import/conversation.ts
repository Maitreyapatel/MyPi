// A conversation from a tool whose sessions MyPi reads no other way (0.40, vision/import/PLAN.md): OpenCode's database, and
// the chat exports of ChatGPT and Claude.ai. A reader turns each into a `Conversation`; the import writes that as a transcript
// of its own in the draft, so indexing and learning read it as they read any session file. The copy goes with the draft.
import type { Agent } from '@mypi/shared';
import type { SourceAgent, SourceEntry } from '../sources/types.js';

export type ImportAgent = Exclude<SourceAgent, Agent>;

export interface Conversation {
  /** `opencode:ID`, `chatgpt:ID` or `claudeai:ID`: the same on each read of the same file. */
  id: string;
  agent: ImportAgent;
  /** The file or database it was read from, absolute. */
  from: string;
  title?: string;
  /** The folder it worked in, absolute (OpenCode). Chat exports have none. */
  cwd?: string;
  /** A git remote it names, for when the folder is gone. */
  remote?: string;
  /** Not started by the person (a sub-agent's session): counted, never learned. */
  skip?: boolean;
  /** When its first turn was (ms). */
  started: number;
  /**
   * In order, each with an id unique in the conversation. User and assistant text whole; a tool call condensed as the
   * Claude Code and Pi readers do (`$ cmd`, `(edit path)`, `(tool NAME)`); an error its first line. Never a tool's output.
   */
  entries: SourceEntry[];
}

export interface ConversationReader {
  agent: ImportAgent;
  /**
   * Whether a file is of this kind, from its name and its first bytes, or a database's tables. Never reads it whole.
   * `scratch`: a private folder for a copy it makes to look, as for `read`.
   */
  claims(path: string, scratch?: string): Promise<boolean>;
  /**
   * Each conversation in it. One it cannot read is left out, and `skipped` counts it. `scratch` is a private folder for
   * copies a reader makes, emptied after; by default one in the system's temporary folder.
   */
  read(path: string, skipped?: { count: number }, scratch?: string): AsyncIterable<Conversation>;
}
