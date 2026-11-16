import type { Agent } from '@mypi/shared';

/** One thing that happened in a session, in the form learning and the archive use. */
export interface SourceEntry {
  /** Stable within the session (Pi's entry id, Claude's uuid, Codex's item id). */
  id: string;
  at: number;
  kind: 'user' | 'assistant' | 'tool' | 'error' | 'summary';
  /** For tools: condensed (`$ cmd`, `(edit path)`); for errors: the first line only. */
  text: string;
}
/** What one JSONL line says: a session header, the working folder, entries, or nothing. */
export interface ParsedLine {
  /** The session this file belongs to (from a header line), and when it started. */
  session?: string;
  at?: number;
  cwd?: string;
  /** A git remote the agent recorded, for when the folder is gone. */
  remote?: string;
  /** The session was not started by the person (a sub-agent, a review): keep it out of learning. */
  skip?: boolean;
  entries?: SourceEntry[];
}
/** Reads one agent's session files. */
export interface SessionSource {
  agent: Agent;
  /** Session files under `root` changed at or after `since` (ms). */
  files(root: string, since: number): Promise<string[]>;
  /** The session id for a file, when lines carry no header (Claude Code). */
  sessionOf?(file: string): string | null;
  parse(value: unknown): ParsedLine;
}
export const time = (value: unknown) =>
  typeof value === 'string' ? Date.parse(value) || Date.now() : Date.now();
export const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const string = (value: unknown) => (typeof value === 'string' ? value : '');
export const firstLine = (text: string) =>
  text
    .split('\n')
    .find((line) => line.trim())
    ?.trim() ?? '';
