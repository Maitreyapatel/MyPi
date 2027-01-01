// What an import of past conversations shows (0.40, vision/import/PLAN.md): the service's answers, read by the page and
// the command alike.
import type { SourceAgent } from './agents.js';

export type ImportState = 'looking' | 'ready' | 'learning' | 'paused' | 'done';
export interface ImportFolder {
  path: string;
  /** Only the files at its top (OpenCode's data folder). */
  top?: boolean;
}
export interface AgentCount {
  sessions: number;
  projects: number;
  since: number | null;
}
export interface ImportInfo {
  id: string;
  created: number;
  folders: ImportFolder[];
  state: ImportState;
  /** What looking found: sessions new to the memory, by agent, and what it left out. */
  found: {
    sessions: number;
    byAgent: Partial<Record<SourceAgent, AgentCount>>;
    /** Already in the memory, by id. */
    known: number;
    /** Nothing anyone said: counted, never learned. */
    empty: number;
    /** A sub-agent's run: counted, never learned. */
    subagents: number;
    /** Files or conversations no reader could read. */
    unreadable: number;
    projects: number;
    since: number | null;
  };
  /** Model calls learning would take, about: one for each window of about 80,000 characters. */
  calls: number;
  /** Learning so far: sessions learned to their end, calls made, notes in the draft, time the calls took. */
  learned: { sessions: number; calls: number; notes: number; ms: number };
  /** When the draft's topics and experts were made, after learning ended. */
  organized?: number;
  /** Learning waits until then: the model said its limit is reached, or it failed. */
  waitUntil?: number;
  /** Why it waits, in the model's words, short. */
  why?: string;
}
/** A note of the draft as the preview shows it. `v` says which words were shown: Keep refuses others. */
export interface PreviewNote {
  id: number;
  v: string;
  text: string;
  type: string;
  session: string;
  agent: SourceAgent;
  at: number | null;
}
export interface PreviewGroup {
  /** The draft's project, or null for notes about no project. */
  project: string | null;
  name: string;
  /** The memory has no such project yet. */
  isNew: boolean;
  /** It syncs with a team: what is kept stays on this computer until shared. */
  team: boolean;
  sessions: number;
  /** Binds the sessions counted: Keep of the whole project refuses another set (a later look found more). */
  v: string;
  notes: PreviewNote[];
  /** How the draft groups them, once learning ended: each topic's name and notes not kept. */
  topics: { name: string; notes: number }[];
  /** Topics big enough for an expert, in the draft. The memory makes its own from what is kept. */
  experts: string[];
}
export interface ImportPreview {
  groups: PreviewGroup[];
  /** Notes about the person. */
  about: PreviewNote[];
  kept: number;
}
export interface KeepChoice {
  notes: { id: number; v: string }[];
  /** Projects kept whole, as shown: all their sessions join search in past sessions, with or without notes. */
  projects?: { id: string; v: string }[];
}
/** An import that brought notes or sessions into the memory: Forget takes it back. */
export interface PastImport {
  id: string;
  at: number;
  notes: number;
  sessions: number;
}
export interface KeepResult {
  notes: number;
  sessions: number;
  batch: string | null;
  /** Notes chosen that the memory had already, in other words: not added twice. */
  had?: number;
}
/** What Forget took back, and what stays because the person changed it or went on with it since. */
export interface ForgetResult {
  notes: number;
  notesStayed: number;
  sessions: number;
  stayed: number;
  /** Undo takes the Forget back. */
  batch: string | null;
}

const count = (n: number, one: string) =>
  `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
/** What Keep did, in words: the page and `mypi import keep` say the same. */
export function keptWords(k: KeepResult): string {
  const had = k.had ? ` ${count(k.had, 'note')} you had already.` : '';
  return `Kept ${count(k.notes, 'note')} and ${count(k.sessions, 'session')} for search in past sessions.${had}`;
}
/** What Forget did, in words. */
export function forgetWords(f: ForgetResult): string {
  const stay = [
    f.notesStayed ? count(f.notesStayed, 'note') : '',
    f.stayed ? count(f.stayed, 'session') : '',
  ].filter(Boolean);
  return `Took back ${count(f.notes, 'note')} and ${count(f.sessions, 'session')}.${stay.length ? ` ${stay.join(' and ')} you changed or went on with since stay.` : ''}`;
}
