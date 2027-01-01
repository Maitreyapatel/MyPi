import type { Agent } from '@mypi/shared';

/** Whose sessions MyPi reads: the agents it works with, and what an import reads (0.40). */
export type SourceAgent = Agent | 'opencode' | 'chatgpt' | 'claudeai';

/** One thing that happened in a session, in the form learning and the archive use. */
export interface SourceEntry {
  /** Stable within the session (Pi's entry id, Claude's uuid, Codex's item id). */
  id: string;
  at: number;
  kind: 'user' | 'assistant' | 'tool' | 'error' | 'summary';
  /** For tools: condensed (`$ cmd`, `(edit path)`); for errors: the first line only. */
  text: string;
}
/**
 * A shell command or an edit an agent started (0.33): what `session_checks` keeps of it. Its
 * result comes with it when the agent writes both in one line (`ok` is set), or later as a
 * `ParsedResult` with the same `call`.
 */
export interface ParsedCall {
  /** The tool call's id, by which its result is found; null when the agent gives none. */
  call: string | null;
  at: number;
  tool: 'shell' | 'edit';
  /** A shell call's command, whole. */
  command?: string;
  /** An edit's files. */
  paths?: string[];
  /** The folder it ran in, when the agent says so for each call. */
  cwd?: string;
  /** How it ended, when this line says: true, false, or null when nobody can know. */
  ok?: boolean | null;
  /** 'refused': it never ran, or the person stopped it. Then `ok` is null. */
  why?: 'refused' | null;
  /** What it printed (0.36), to read an exit code from that its line printed itself. It is never kept. */
  printed?: string;
}
/** How a call ended. Parsers read one line at a time, so this may be for any tool's call. */
export interface ParsedResult {
  call: string;
  at: number;
  ok: boolean | null;
  why?: 'refused' | null;
  /** As in `ParsedCall`. */
  printed?: string;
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
  /** The shell commands and edits this line starts, and the results it holds (0.33). */
  calls?: ParsedCall[];
  results?: ParsedResult[];
  /** The git branch the agent says the session is on. */
  branch?: string;
}
/** Reads one agent's session files. */
export interface SessionSource {
  agent: SourceAgent;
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
