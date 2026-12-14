import { ITEM_STATUSES, ITEM_TYPES } from '@mypi/protocol';
import type { ResearchKind, TaskState } from './research-types.js';

export const ITEM_KINDS = ['profile', 'project'] as const;
export { ITEM_STATUSES, ITEM_TYPES };
export type ItemKind = (typeof ITEM_KINDS)[number];
export type ItemType = (typeof ITEM_TYPES)[number];
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export interface MemoryItem {
  id: number;
  kind: ItemKind;
  type: ItemType;
  project: string | null;
  projectName?: string | null;
  text: string;
  quote: string | null;
  source: string;
  status: ItemStatus;
  supersededBy: number | null;
  confidence: number;
  created: number;
  updated: number;
  lastUsed: number | null;
  useCount: number;
  injected: number;
  helpful: number;
  unhelpful: number;
  topic?: number | null;
  /** Team sync: a stable id, the teammate who wrote it (null: written here), sharing state. */
  uid?: string;
  author?: string | null;
  authorName?: string | null;
  share?: ShareState;
  held?: boolean;
  hidden?: boolean;
  votes?: number;
  /**
   * 'me': kept to your own computers, never sent to a team (0.20). With share 'private' and no
   * value, the note stays on this computer only.
   */
  privateTo?: 'me' | null;
  /** Flagged for a look (v0.13): it may conflict with a newer note, or has gone unused. */
  review?: ReviewFlag | null;
}
export interface ReviewFlag {
  /** conflict: a newer similar note; stale: long unused; missing: files it names are gone (0.24). */
  reason: 'conflict' | 'stale' | 'missing';
  /** The newer, similar note it may conflict with. */
  with?: number;
  /** The repository paths the note names that no longer exist. */
  paths?: string[];
  at: number;
}
/** local: not in a team project; pending: waiting for the publish delay; blocked: has a secret. */
export type ShareState = 'local' | 'pending' | 'shared' | 'private' | 'blocked';
export interface TopicView {
  id: number;
  scope: string;
  name: string;
  summary: string;
  count: number;
  locked: boolean;
}
/** A summary bullet and the notes it cites. */
export interface Cited {
  text: string;
  cites: number[];
}
export interface ScopeView {
  /** 'profile' or a project id. */
  scope: string;
  /** What people see: a rename, or the folder name told apart from others ("api · disk2"). */
  name: string;
  root: string | null;
  remote: string | null;
  /** The folder is gone (moved or deleted). */
  missing: boolean;
  lastSeen: number | null;
  notes: number;
  summary: Cited[];
  topics: TopicView[];
  curatedAt: number | null;
  runs: number;
}
export interface MemoryMap {
  profile: ScopeView;
  projects: ScopeView[];
  /** Projects in temporary folders, or with research runs but no notes. */
  hidden: ScopeView[];
  suggestions: ProjectSuggestion[];
}
/** Two projects that look like one, and which one to keep. */
export interface ProjectSuggestion {
  from: string;
  into: string;
  why: string;
  /** Why they can't be merged here yet (0.24): both sync with a server. */
  blocked?: string;
  /** Both sync, and the server merges them too (0.25): it can't be undone. */
  synced?: boolean;
}
export interface ProjectHub extends ScopeView {
  groups: { topic: TopicView | null; notes: MemoryItem[] }[];
  episodes: Episode[];
  research: {
    id: string;
    name: string;
    kind: string;
    state: string;
    metricName: string | null;
    baseline: number | null;
    best: number | null;
    created: number;
  }[];
  findings: { task: string; text: string; sources: string[] }[];
}
export interface Episode {
  id: number;
  project: string | null;
  session: string;
  source: 'compaction' | 'extract' | 'research' | 'import';
  started: number | null;
  ended: number | null;
  goal: string | null;
  summary: string;
  decisions: string[];
  openThreads: string[];
  nextStep: string | null;
}
export interface JournalEntry {
  id: number;
  batch: string;
  at: number;
  op: string;
  item: number;
  before: Partial<MemoryItem> | null;
  after: Partial<MemoryItem> | null;
  cause: string;
  undone: boolean;
}
export interface ProjectRef {
  id: string;
  name: string;
}
export interface RecallRequest {
  session: string;
  cwd: string;
  prompt: string;
  recent?: string;
  /** Refs (e.g. "m:42") the model can already see in this session. */
  exclude?: string[];
  /** First prompt of the session: include the session brief. */
  first?: boolean;
  /** The full brief even with no prompt (an explicit ask, such as MCP memory_brief). */
  fullBrief?: boolean;
}
/** Why one recalled line came (v0.13). */
export interface RecallWhy {
  ref: string;
  via:
    | 'about you'
    | 'pinned'
    | 'standing'
    | 'brief'
    | 'handbook'
    | 'match'
    | 'last session'
    | 'earlier session'
    /** Work a teammate handed you in this project (0.26). */
    | 'handoff'
    /** The agent searched for it (0.27): logged so a citation has a row to credit, never shown unasked. */
    | 'search';
  /** Words of the message found in it, of how many. */
  matched?: number;
  terms?: number;
  /** Similarity in meaning (0–1), when the search model is installed. */
  similarity?: number;
  score?: number;
  ageDays?: number | undefined;
}
export interface RecallLine {
  ref: string;
  label: string;
  text: string;
}
export interface RecallResponse {
  text: string;
  lines: RecallLine[];
  tokens: number;
  project: ProjectRef;
  /** For team projects, a short status line ("team api · 2 to share in 7 min"). */
  team?: string;
}
export interface MemoryStatus {
  /** The command MyPi was started as, for instructions shown in the browser. */
  command: string;
  context: string;
  vault: string;
  items: { active: number; pinned: number; retired: number; superseded: number };
  episodes: number;
  sessions: number;
  archived: number;
  extraction: {
    enabled: boolean;
    model: string | null;
    callsToday: number;
    dailyLimit: number;
    pending: number;
  };
  embeddings: 'on' | 'off' | 'missing';
  lastRecall: { at: number; refs: string[] } | null;
}
export interface DaemonEvent {
  type: string;
  at: number;
  /** Durable research events carry a sequence number (replayable); others don't. */
  seq?: number;
  [key: string]: unknown;
}

/** v0.7: chats with the assistant (global), a run's lead (run) or a new run's setup (setup). */
export type ChatScope = 'global' | 'run' | 'setup';
/**
 * A page of the browser UI (the route table as data); the assistant can open one. `kit` shows the
 * app's own buttons, badges and charts (0.27); no menu leads to it.
 */
export type PageTarget =
  | {
      page:
        | 'home'
        | 'memories'
        | 'all'
        | 'research'
        | 'inbox'
        | 'new'
        | 'team'
        | 'settings'
        | 'kit';
    }
  | { page: 'project'; scope: string; topic?: number }
  | { page: 'note'; id: number }
  | { page: 'search'; query: string }
  | { page: 'history'; tab?: string }
  | { page: 'run'; run: string; tab?: string; item?: string }
  | { page: 'setup'; chat: string }
  | { page: 'team-run'; uid: string }
  | { page: 'help'; doc?: string; anchor?: string }
  // 0.18: the Pi coding sessions on this computer.
  | { page: 'sessions' }
  | { page: 'new-session' }
  | { page: 'session'; id: string };
/** What the owner is looking at when they send a message; the selection is data, never instructions. */
export type PageContext = PageTarget & { selection?: string };
/** The assistant brought a page up in the main area (and maybe handed the rail to another chat). */
export interface OpenSpec {
  to: PageTarget;
  label: string;
  chat?: string;
}
export interface ChatView {
  id: string;
  scope: ChatScope;
  ref: string | null;
  title: string;
  state: 'idle' | 'working' | 'queued' | 'error';
  turns: number;
  tokensIn: number;
  tokensOut: number;
  created: number;
  updated: number;
}
export interface ChartSeries {
  name: string;
  points: [number, number][];
  /** Override the chart's mark for this series (e.g. a best-so-far step over dots). */
  style?: 'line' | 'dots' | 'step';
  /** Text per point for the tooltip. */
  tips?: string[];
}
export interface ChartSpec {
  kind: 'line' | 'bar' | 'scatter' | 'area' | 'histogram';
  title: string;
  x: string;
  y: string;
  /** Category names when x is an index (bar charts). */
  labels?: string[];
  series: ChartSeries[];
  /** A shaded band, such as the baseline's noise. */
  band?: { lo: number; hi: number; label: string } | null;
  log?: boolean;
}
export interface TableSpec {
  columns: string[];
  rows: (string | number | null)[][];
}
/** What the assistant's `show` tool rendered (kept in the tool result so it survives reloads). */
export interface ShowSpec {
  source: string;
  title: string;
  chart?: ChartSpec;
  table?: TableSpec;
  note?: string;
}
export interface ChatMessage {
  at: number;
  turn: number;
  role: 'user' | 'assistant' | 'tool' | 'error';
  text: string;
  tool?: string;
  show?: ShowSpec;
  open?: OpenSpec;
}
export type ActionStatus = 'done' | 'proposed' | 'undone' | 'failed' | 'dismissed';
export interface ActionView {
  id: number;
  chat: string | null;
  turn: number;
  at: number;
  kind: string;
  summary: string;
  status: ActionStatus;
  undoable: boolean;
  /** More to read before applying a proposal (e.g. the spec and its review). */
  detail: string | null;
}
export interface ChatDetail {
  chat: ChatView;
  messages: ChatMessage[];
  actions: ActionView[];
  /** The turn in progress: text so far and tools used. */
  live: { turn: number; text: string; tools: string[] } | null;
  queued: number;
}
/** v0.7 Home: what changed while you were away. */
export interface HomeRun {
  id: string;
  name: string;
  kind: ResearchKind;
  state: TaskState;
  metricName: string | null;
  direction: 'minimize' | 'maximize' | null;
  baseline: number | null;
  best: number | null;
  experiments: number;
  kept: number;
  maxExperiments: number | null;
  openQuestions: number;
  verdict: string | null;
  focus: string | null;
  /** Best value after each experiment, for a sparkline. */
  spark: number[];
}
/** The Get started steps on Home (they tick off on their own). */
export interface GetStarted {
  dismissed: boolean;
  /** Since 0.17.4: the six steps of quickstart(), with commands to copy (older: no commands). */
  steps: {
    id: string;
    done: boolean;
    label: string;
    how: string;
    href?: string;
    commands?: { command: string; where?: string }[];
    doc?: string;
  }[];
  /** Worth doing later, not part of the six steps. */
  more?: { id: string; done: boolean; label: string; command?: string; href?: string }[];
}
export interface HomeView {
  summary: { text: string; at: number } | null;
  runs: HomeRun[];
  questions: { id: number; task: string; name: string; text: string }[];
  findings: { task: string; name: string; text: string; created: number }[];
  memory: { added: number; changed: number; forgot: number; topics: number };
  since: number;
  start?: GetStarted;
}
