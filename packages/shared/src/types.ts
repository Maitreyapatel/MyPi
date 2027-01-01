import {
  ITEM_STATUSES,
  ITEM_TYPES,
  type AgentUse,
  type SessionAgent,
  type ThreadKind,
  type ThreadSource,
  type ThreadState,
  type ThreadVia,
} from '@mypi/protocol';
import type { ResearchKind, RunPull, TaskState } from './research-types.js';
import type { StateWord } from './words.js';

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
  /** Times an agent cited the note (0.30; an older service leaves it out). Also in useCount. */
  cited?: number;
  /** Times an agent acted on it: ran its command or edited a file it names (0.30). Also in useCount. */
  applied?: number;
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
  /**
   * Built by code from what a run measured, with its numbers (0.30). Kept on this computer only:
   * copies on others do not say it.
   */
  measured?: boolean;
  /**
   * Where the note applies (0.34): 1 to 8 patterns such as `tests/**`, matched by `pathMatches`.
   * Null: everywhere. An older service leaves it out.
   */
  paths?: string[] | null;
  /**
   * A team rule's three numbers (0.34, STEP2 R9), only on a convention the team shares. An older
   * service leaves it out; null or left out: nothing to show.
   */
  use?: RuleUse | null;
}
/** A note as a save answers with it. */
export interface SavedNote extends MemoryItem {
  /**
   * Its project is a team's, and the team will not get it: it looks personal (0.35, `staysYours`).
   * Left out for any other note.
   */
  looksPersonal?: boolean;
  /** Its team gets it after this many minutes, so that it can still be kept back (0.35.1). */
  teamIn?: number;
}
/** A note in a list on this computer. */
export interface ListedNote extends MemoryItem {
  /** It waits to go to this team, at this time (0.35.1). Null: it waits for your own workspace only. */
  goes?: { to: string; at: number } | null;
}
/**
 * How a team rule was used (0.34): how many agents' sessions it reached, how often an agent cited
 * it, and how often a reviewer said it again. `here` false: the team's sums, from its server.
 * `here` true: this computer's own counts, when the server has given no sums; `again` is null then.
 */
export interface RuleUse {
  reached: number;
  cited: number;
  again: number | null;
  here: boolean;
}
export interface ReviewFlag {
  /**
   * conflict: a newer similar note; stale: long unused; missing: files it names are gone (0.24);
   * unused: recalled often, never used (0.30). Older releases show an unknown reason as stale.
   */
  reason: 'conflict' | 'stale' | 'missing' | 'unused';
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
  /**
   * Where it syncs (0.29): its id on the server, and whether that is your private workspace
   * (`personal`) or a team's (`workspace` is the team). Absent when it stays on this computer.
   */
  sync?: { id: string; personal: boolean; workspace: string | null };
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
    | 'search'
    /** A team rule for where the agent works (0.34): a file or folder it names, edited or is in. */
    | 'here';
  /** For a team rule that came for where the agent works (0.34): the file or folder (`tests/`). */
  where?: string;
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
  /** The notes a line was written from (0.38, an expert's summary): when one is forgotten, the line goes too. */
  from?: string[];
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
  /** 0.35: models or sign-ins that were refused at their last use, until one works again. */
  troubles?: ModelTrouble[];
}
/**
 * A model MyPi could not use the last time it tried (0.35): its provider refused the sign-in, or the
 * account may not use that model. Only the kind and the time are kept, never the provider's words.
 */
export interface ModelTrouble {
  agent: SessionAgent;
  /** `openai` for a sign-in, `codex/default` for one model. */
  ref: string;
  kind: 'login' | 'model';
  at: number;
  /** What is wrong, and the one thing to do. */
  text: string;
  fix: string;
}
export interface DaemonEvent {
  type: string;
  at: number;
  /** Durable research events carry a sequence number (replayable); others don't. */
  seq?: number;
  /**
   * 0.35: only for the page on this computer (a second look, STEP3 A3b). The server could tell from an
   * event in a paired browser's feed that there was something, and every Pi process reads the shared
   * stream: neither gets it.
   */
  here?: true;
  [key: string]: unknown;
}

/** v0.7: chats with the assistant (global), a run's lead (run) or a new run's setup (setup). */
export type ChatScope = 'global' | 'run' | 'setup';
/** A tab of a project's page (0.29). Its Overview has no name: it is the page itself. */
export type ProjectTab = 'work' | 'knowledge' | 'settings';
/**
 * What the Work list shows (0.29): every run, the runs of one kind, or the sessions. From 0.31
 * also the watches, which "All runs" leaves out.
 */
export type WorkKind = 'runs' | ResearchKind | 'sessions' | 'watches';
/**
 * The Work list's filters (0.29), as its address holds them. One that is left out filters
 * nothing. `state` is one of the words of `words.ts`: running, needs you, done or stopped.
 */
export interface WorkFilter {
  kind?: WorkKind;
  agent?: SessionAgent;
  state?: StateWord;
  /** Until 0.36, teammates' runs in place of this computer's own. The page's `href` leads it to the board now. */
  who?: 'team';
}
/**
 * What a project's Knowledge tab shows (0.30): notes on how the project works (preferences,
 * conventions, decisions), what its runs tried, commands, or notes that need a look.
 */
export type KnowledgeShow = 'how' | 'tried' | 'commands' | 'review';
/**
 * The Knowledge tab's filters (0.30), as its address holds them. One that is left out filters
 * nothing. `from` is whose it is: yours (from any of your computers) or teammates'.
 */
export interface KnowledgeFilter {
  show?: KnowledgeShow;
  from?: 'you' | 'team';
}
/** A tab of Your MyPi (0.35). The page about you has no name: it is the page itself. */
export type MyPiTab = 'team' | 'projects' | 'did';
/**
 * A page of the browser UI (the route table as data); the assistant can open one. `kit` shows the
 * app's own buttons, badges and charts (0.27); no menu leads to it. `handbook` (0.29) is the
 * team's part of Knowledge: the handbook and who knows about what.
 *
 * Three pages of 0.28 moved in 0.29 and left this list: `research` and `sessions` are the Work
 * list with a kind chosen, and `inbox` is Today. In 0.30 `memories` became `knowledge`, the
 * Knowledge place's own page. A chat from before may still name them, and the page's `href` leads
 * each to its new place.
 */
export type PageTarget =
  | { page: 'home' | 'knowledge' | 'handbook' | 'team' | 'settings' | 'kit' }
  // 0.40: past conversations into a draft first.
  | { page: 'import' }
  // 0.28: only the notes flagged for a look; a new run of one kind (Today's start box), from 0.32
  // in a repository already chosen (a finished run's "Write your own goal").
  | { page: 'all'; review?: boolean }
  | { page: 'new'; kind?: ResearchKind; repo?: string }
  // 0.29: every project in a list; one project's page (its Overview, or a tab; `topic` is one
  // topic of its Knowledge, and the filters are those of its Work, or from 0.30 its Knowledge);
  // one list of runs and sessions.
  | { page: 'projects' }
  | ({ page: 'project-page'; scope: string; tab?: ProjectTab; topic?: number } & WorkFilter &
      KnowledgeFilter)
  | ({ page: 'work'; project?: string } & WorkFilter)
  // The notes about you (`scope: 'profile'`). With a project's id it is the 0.28 name of that
  // project's Knowledge tab, and its address is that tab's.
  | { page: 'project'; scope: string; topic?: number }
  | { page: 'note'; id: number }
  | { page: 'search'; query: string }
  | { page: 'history'; tab?: string }
  // 0.32: `first` is the first run, started from the first-run page; Overview says what happens.
  | { page: 'run'; run: string; tab?: string; item?: string; first?: boolean }
  // 0.31: a watch of this computer, by its id.
  | { page: 'watch'; watch: string }
  | { page: 'setup'; chat: string }
  // 0.32: the first-run page: an agent, a repository (`repo` chosen already), a measured goal.
  | { page: 'start'; repo?: string }
  | { page: 'team-run'; uid: string }
  // 0.36 (STEP4): the board of your teams, or what is not on it (goals set aside and done ones, and results that were
  // shared); and one goal.
  | { page: 'board'; show?: 'older' | 'results' }
  | { page: 'goal'; goal: string }
  // 0.35 (STEP3 A8): the people of your teams, one of them, a thread with one, and Your MyPi: the
  // page about you, or what it does in your teams, what it may use, and what it did.
  | { page: 'people' }
  | { page: 'person'; person: string }
  | { page: 'thread'; thread: string }
  | { page: 'your-mypi'; tab?: MyPiTab }
  // 0.38 (experts, STEP2 in the plans): Agents, with Your MyPi on top and the experts of one project or of all; and one expert.
  | { page: 'agents'; project?: string }
  | { page: 'expert'; id: number }
  | { page: 'help'; doc?: string; anchor?: string }
  // 0.18: a coding session on this computer, and the form that starts one.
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
  /**
   * A chat that sets up a run in a team's project (0.35): the run is private, so the chat may read all
   * your notes. Absent or false: it reads what the team has.
   */
  private?: boolean;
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
  /** Paused by its provider's limit, it goes on by itself then (0.32). */
  resumeAt?: number | null;
}
/** The Get started steps on Today (they tick off on their own). */
export interface GetStarted {
  dismissed: boolean;
  /**
   * Since 0.17.4: the steps of quickstart(), with commands to copy (older: no commands). Six until
   * 0.31, three since 0.32.
   */
  steps: {
    id: string;
    done: boolean;
    label: string;
    how: string;
    href?: string;
    /** The words of the `href` link (0.32): "Find a goal". Older computers send none: "Open". */
    hrefLabel?: string;
    commands?: { command: string; where?: string }[];
    doc?: string;
  }[];
  /** Worth doing later, not part of the steps. */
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

// Today (0.28, ADR 0008): what needs the person, what is running, and what happened since they
// left. A computer answers the `today` route; MyPi Cloud answers `GET today` with its own items.
// The cloud's page merges both and shows an item once, by its `id`.

/** The kinds of thing that need the person. */
export type TodayKind =
  | 'question'
  | 'approval'
  | 'handoff'
  | 'held'
  | 'conflict'
  | 'comment'
  | 'failed'
  | 'review'
  // 0.31: a watch that got worse or could not measure (ADR 0010).
  | 'watch'
  // 0.33 (STEP1 E4, E9): evidence on pull requests. The one question for a project, a card the
  // server turned partial after a push, a card ready for the person's yes, a card it refused.
  | 'evidence-question'
  | 'evidence-partial'
  | 'evidence-ready'
  | 'evidence-refused'
  // 0.35 (STEP3 A7): a teammate's question or request that waits for you, and an answer you got.
  | 'ask'
  | 'answer'
  // 0.35: a rule of Your MyPi that opens more, made on another computer. Only at this computer.
  | 'opened'
  // 0.36 (STEP4): a goal on a team's board that is offered to you, that you are to look at, that is quiet or done, or
  // that an agent proposes. The id says which: `goal:<what>:<goal>`.
  | 'goal';
/** A project as Today names it, and its scope on the computer that sent it, when known. */
export interface TodayProject {
  name: string;
  scope?: string;
}
/**
 * One thing to do from Today: a route the computer already has, and its body. A page offers it
 * only where its host allows the route, so a browser that may only watch gets Open alone.
 */
export interface TodayAction {
  label: string;
  route: string;
  body: Record<string, unknown>;
  /**
   * Asked before it runs. Set on every action that changes data: an answer, an OK, a choice.
   * Dismissing only hides the item here, so it asks nothing.
   */
  confirm?: string;
  /** Said once it is done. */
  done?: string;
}
/**
 * One thing that needs the person. `id` is the same from every source: `<kind>:<uid>` for a team
 * record (held, conflict, comment, handoff), a thread (ask, answer) and a goal (`goal:<what>:<id>`), else an id of the
 * computer's own (`question:<id>`, `approval:<session>`, `failed:<task>`, `review:all`, `watch:<id>`).
 */
export interface TodayItem {
  id: string;
  kind: TodayKind;
  project?: TodayProject;
  /** What to decide or know, in a line. */
  title: string;
  detail?: string;
  /** When it arrived or last changed. */
  at: number;
  /** The page that has it: Open. */
  href: string;
  actions: TodayAction[];
  /**
   * 0.33: a command for the person to run at the computer, shown to copy (`where` says where),
   * such as the one that checks a branch again.
   */
  command?: { line: string; where?: string };
  /**
   * 0.33: where its actions are taken when this page may take none of them, said in their place.
   * The one question on evidence is answered only at the computer (`evidence/choose`).
   */
  atComputer?: string;
  /** 0.35: only for the pages at this computer. A paired browser's Today comes without it. */
  here?: boolean;
  /**
   * 0.36: words the person may change before they go (a goal that an agent proposes). An action with `text` in its body
   * sends them as they are then.
   */
  words?: string;
}
/** A run at work or a live session. The page says its state in the words of `words.ts`. */
export interface TodayRunning {
  /** `run:<task>` or `session:<id>`. */
  id: string;
  kind: 'run' | 'session';
  title: string;
  project?: TodayProject;
  /** The stored state (`running`, `paused`, `thinking`, `waiting`, …). */
  state: string;
  /** When it started (a run) or last did something (a session). */
  at: number;
  href: string;
  /** A research run's numbers. */
  run?: HomeRun;
  /** A session: the tool it runs now, and what it waits for. */
  tool?: string;
  waiting?: { kind: string; title: string };
}
/** What happened since the person left. */
export interface TodaySince {
  /** Since when: the last visit, or a day ago when the last visit was later. */
  at: number;
  /** The morning summary. */
  summary: { text: string; at: number } | null;
  /** Runs that ended since then. A run that failed is under `needs` instead. */
  runs: HomeRun[];
  /**
   * Attempts measured since then: kept ones, and dead ends (no real gain, worse, broke). Missing
   * where nobody counted them (a computer before 0.28).
   */
  attempts?: { kept: number; deadEnds: number };
  findings: { task: string; name: string; text: string; created: number }[];
  memory: { added: number; changed: number; forgot: number; topics: number };
}
/** The Today page's data: the `today` route of a computer, or MyPi Cloud's `GET today`. */
export interface TodayFeed {
  needs: TodayItem[];
  running: TodayRunning[];
  since: TodaySince;
  /** Get started, until a first run has finished; null after that. */
  start: GetStarted | null;
  /** MyPi Cloud: the person's computers that did not answer, by name. */
  offline?: string[];
}

/** Your MyPi for teammates (0.35, STEP3 A1), as the route `team/agent` gives it. */
export interface MyPiView {
  /** The page about you, or null when there is none. */
  page: { text: string; at: number } | null;
  /** Your page and rules reach your other computers. False: they stay on this one. */
  synced: boolean;
  /** When your page or any rule last changed, one taken back included; 0 with none. */
  stamp: number;
  /** Your last change did not reach your server: why, and what to do. The others go by older rules. */
  unsent?: { text: string; fix: string } | null;
  teams: MyPiTeamView[];
  /** The projects of your private workspace. */
  own: MyPiProjectView[];
  /** Whether it can answer from this computer, while it is on in any team; null when it is off. */
  ready?: MyPiReady | null;
  /** MyPi starts when you log in here, so it can answer while nobody is at this computer. */
  atLogin?: boolean;
}
/** A rule that opens more, made on another computer of yours: for Today on this computer only. */
export interface MyPiOpenedView {
  /** The rule's id, to dismiss it by. */
  uid: string;
  /** When it came to this computer. */
  at: number;
  /** `id`: the project's scope here, when this computer has it. */
  project: { key: string; name: string; id: string | null };
  /** The team's name, when it is known here. */
  team: string | null;
  /** Who gets more, by name; `people` for everyone in the project; null: anyone in the team. */
  person: string | null;
}
/** One team's switch, the rules that hold there, and its other people. */
export interface MyPiTeamView {
  id: string;
  name: string;
  slug: string;
  on: boolean;
  answers: boolean;
  code: boolean;
  work: boolean;
  /** Its projects here, its handbook included. */
  projects: MyPiProjectView[];
  /** "Who gets more". */
  allow: MyPiAllowView[];
  /** By name. As last known when the server cannot be asked. */
  people: { id: string; name: string }[];
}
export interface MyPiProjectView {
  /** Its key, as rules name it (`github.com/acme/web`). */
  key: string;
  name: string;
  use: AgentUse;
  /** You chose this. False: it is how a project starts. */
  chosen: boolean;
}
export interface MyPiAllowView {
  /** A person's id, or `people` for everyone in the project. */
  person: string;
  name: string;
  project: string;
  projectName: string;
  /** Your private notes and the session summaries of the project. */
  notes: boolean;
  /** Notes about you. */
  about: boolean;
  /** It opens something as things are: not for a project set to never, or one that is gone. */
  holds: boolean;
  at: number;
}
/** What a "who gets more" rule opens, for the person to read before they say yes. */
export interface MyPiOpens {
  /** Your private notes of the project. */
  notes: MyPiOpenNote[];
  summaries: MyPiOpenSummary[];
  /** Notes about you. */
  about: MyPiOpenNote[];
  /**
   * Your private notes of the project that look personal, left out because the rule does not open
   * notes about you. They open with those (`about`).
   */
  personal: number;
  /**
   * The notes you shared in the project, which the rule gives too, also to someone who is not in
   * it. Only counted: its people have them. In your private workspace nothing is shared: 0.
   */
  shared: number;
}
export interface MyPiOpenNote {
  id: number;
  type: ItemType;
  text: string;
  created: number;
}
export interface MyPiOpenSummary {
  id: number;
  at: number | null;
  goal: string | null;
  summary: string;
  decisions: string[];
  openThreads: string[];
  nextStep: string | null;
}

/** A person or a team, by id and name. */
export interface Named {
  id: string;
  name: string;
}
/**
 * A thread between you and a teammate (0.35, STEP3 A5, A8), as a list shows it. It holds what both of
 * you may read. What only you may (a draft) is in `ThreadItem` and `ThreadPage`.
 */
export interface ThreadLine {
  id: string;
  kind: ThreadKind;
  state: ThreadState;
  title: string;
  team: Named;
  /** The project it is about: its key, and its name here (the key when it is not here). */
  project: { key: string; name: string } | null;
  /** You asked. False: you were asked. */
  mine: boolean;
  /** The teammate. */
  with: Named;
  created: number;
  updated: number;
  /** Where it is, in words (`threadWords`). */
  words: string;
  /** It waits for you to answer or decide. */
  needsYou: boolean;
  /** There is news for you since you looked. */
  unread: boolean;
  /** Something you wrote here has not reached the server yet. It goes by itself. */
  sending: boolean;
  /**
   * Something you wrote that the server refused after you had left, with why. It is not tried again.
   * `whole`: the thread itself never reached the server, so all there is to do is delete it.
   */
  notSent: { text: string; why: string; at: number; whole: boolean } | null;
}
export interface ThreadMessageView {
  id: string;
  /** You wrote it, or your MyPi did. */
  mine: boolean;
  /** "Ben", or "Ben's MyPi"; "You", or "Your MyPi". */
  by: string;
  via: ThreadVia;
  text: string;
  sources: ThreadSource[];
  at: number;
  /** It has not reached the server yet. */
  sending: boolean;
  /** You may take it back: it is yours, and not the first of the thread. */
  canTakeBack: boolean;
}
/** A note a teammate shared, word for word, that may answer what you asked them. */
export interface QuotedNote {
  id: number;
  text: string;
  project: string;
  at: number;
}
/** A whole thread, as either of the two may read it. This is what an agent's tool gets. */
export interface ThreadView extends ThreadLine {
  messages: ThreadMessageView[];
  /**
   * While nobody has taken your question up: up to 3 notes that person shared in projects you are both
   * in, found by a search on this computer.
   */
  quotes: QuotedNote[];
}
/**
 * A thread in your own list: `draft` says whether your MyPi writes one for you now, or has one ready.
 * It is about you alone, and never reaches the teammate, the server or an agent. `ready` on a thread
 * that is `answered` is a second look (STEP3 A3b, `hasLook`): your MyPi answered, and you may want to add
 * something.
 */
export interface ThreadItem extends ThreadLine {
  draft: 'writing' | 'ready' | null;
}
/** What a draft was made from, for you to see before you send it. */
export interface DraftSource {
  kind: 'note' | 'summary';
  id: number;
  text: string;
  project: string | null;
  at: number | null;
  /** Your team does not have it. */
  private: boolean;
  /** The draft comes from it. The others were only read. */
  cited: boolean;
}
/** A draft of your answer. It is on this computer only, until you send it. */
export interface ThreadDraft {
  text: string;
  at: number;
  used: DraftSource[];
  /** Your page was read. */
  page: boolean;
  /** Files it read, by their paths in `project`. */
  files: string[];
  project: { key: string; name: string } | null;
  /** Runs of 3 or more lines in the draft that are copied from a file it read. */
  copied: { path: string; text: string }[];
  /** Something it read is private, so "Keep this for the project" starts off. */
  private: boolean;
  /**
   * What the teammate would read under the draft as it is: shared notes they may read already, and
   * files its own words name. A private note is never named.
   */
  names: ThreadSource[];
  /** The team's project the answer would be kept in, unless you name another. */
  keepIn: { key: string; name: string } | null;
}
/** A whole thread as you read it: with your draft, when you were asked. */
export interface ThreadPage extends ThreadView {
  draft: { state: 'writing' } | ({ state: 'ready' } & ThreadDraft) | null;
  /** Where your answer can be kept for others: the team's projects here. Empty when you asked. */
  keep?: { key: string; name: string }[];
  /** Your own name, for the mark beside your words. */
  you?: string;
}
/** The parts of a plan that its person may change (0.35, STEP3 A9). Together they are what is started. */
export interface PlanFields {
  /** What should work when it is done, in one paragraph. */
  goal: string;
  /** The title of the pull request and of its commit. Empty: the first sentence of the goal (`workTitle`). */
  title: string;
  /** The command that fails today and passes when the work is done. */
  check: string;
  /** A small test that command runs, when the project has none for it: its file's name and its text. */
  test: { name: string; text: string } | null;
  /** Patterns of the files the work may change, from the top of the project. */
  files: string[];
  /** The project's own tests: a command every change must pass too. Null: none. */
  tests: string | null;
  /** What you ask of the work, for its agents only. Empty: nothing. */
  condition: string;
  /** The work may use the network. */
  network: boolean;
  /** Open the pull request when it passes. */
  pr: boolean;
}
/** Where the words of a plan's part come from a private note: it would end in a commit and a report. */
export interface PlanMark {
  part: 'goal' | 'title' | 'check' | 'test' | 'files' | 'tests';
  /** The note or summary, as you read it here. */
  source: DraftSource;
}
/** What the one trial of the check said (`fails` is what it should say). */
export interface PlanTrial {
  /**
   * `later`: it is tried when you press Start, since that needs your yes first: there is no sandbox here,
   * or it needs the network you allowed.
   */
  state: 'fails' | 'passes' | 'cannot' | 'later';
  text: string;
  /** The last lines it printed. */
  tail: string;
}
/** A plan for a teammate's request. It is on this computer only, and what you start is this one. */
export interface PlanView extends PlanFields {
  at: number;
  /** Stands for all of it: `threads/start` takes only the plan you read. */
  print: string;
  project: { key: string; name: string };
  /** The branch and the commit it was made from, and when that commit was made. */
  base: { branch: string; commit: string; at: number } | null;
  /** Why this way, and what you should decide: your MyPi's words, for you only. */
  why: string;
  unsure: string;
  /** Null while it is being tried. */
  trial: PlanTrial | null;
  /** Why Start is off as the plan stands, or null. */
  stops: string | null;
  marks: PlanMark[];
  /** The goal says a sentence of the request again. Then it cannot be started: others read the goal. */
  repeatsRequest: boolean;
  /** Files the check runs, which the work may not change. */
  keeps: string[];
  used: DraftSource[];
  /** The files it read. */
  read: string[];
}
/** The run of a request, as far as its thread's page needs it. */
export interface RequestRun {
  id: string;
  name: string;
  /** Where it is or how it ended, in one plain line. */
  line: string;
  ended: boolean;
  /** Its check passed each time in the end: a pull request can be opened of it. */
  passed: boolean;
  pull: RunPull | null;
}
/** A teammate's request to you as `threads/plan` gives it: for you alone, on this computer. */
export interface RequestView {
  /**
   * `writing`: the plan is being written. `none`: there is none, with `why`. `ready`: it waits for you.
   * `starting`: you pressed Start. `started`: it has a run.
   */
  state: 'writing' | 'none' | 'ready' | 'starting' | 'started';
  plan: PlanView | null;
  why: string | null;
  run: RequestRun | null;
  /** Your own standards, from the page about you: the agents get them, and nobody else. */
  standards: string[];
  limits: { attempts: number; minutes: number; attemptMinutes: number };
  /** Commands run in a sandbox here. False: they would run as you. */
  sandbox: boolean;
  /** Who would read the result besides the check, by name. Null: nobody here can. */
  opinion: string | null;
  /** The team's projects with a folder here: a plan can be made in each. */
  projects: { key: string; name: string }[];
}
/** What `threads/start` answers: the run, or what the work could start from instead. */
export type StartAnswer =
  | { started: true; run: string }
  | {
      started: false;
      /** The project's remote could not be asked: this is the last commit that is here. */
      offer: { branch: string; commit: string; at: number; why: string };
    };
/** What a teammate's MyPi takes, for the People page. */
export interface ThreadPerson extends Named {
  you: boolean;
  /** Their MyPi is on in this team. */
  on: boolean;
  answers: boolean;
  work: boolean;
}
export interface ThreadPeople {
  team: Named;
  people: ThreadPerson[];
}
/** A project of a team, with its scope on this computer. */
export interface TeamProjectView {
  key: string;
  name: string;
  scope: string;
}
/** A place in a project's code that a teammate wrote about: a rule for it, or a note that names it. */
export interface KnownArea {
  path: string;
  project: TeamProjectView;
  /** A team rule applies there. False: a note names it. */
  rule: boolean;
  note: number;
  text: string;
}
/** A teammate's page (0.35, STEP3 A8): what you may know of them from what your teams share. */
export interface PersonView extends Named {
  /** It is you: Your MyPi has a page of its own. */
  you: boolean;
  /** The teams you share, what their MyPi takes there, and the projects you are both in. */
  teams: {
    team: Named;
    on: boolean;
    answers: boolean;
    work: boolean;
    projects: TeamProjectView[];
  }[];
  /** Notes they shared in projects you both read, newest first; `more`: there are others. */
  shared: { id: number; type: ItemType; text: string; at: number; project: TeamProjectView }[];
  more: boolean;
  /** By path. */
  areas: KnownArea[];
}
/** One answer your MyPi sent by itself ("What it did"). */
export interface AnswerDone {
  thread: string;
  message: string;
  asker: Named;
  team: Named;
  question: string;
  answer: string;
  at: number;
  /** What it was made from. Null on your other computers: only the one that answered knows. */
  used: (DraftSource | { kind: 'page' })[] | null;
}
/** Whether your MyPi can answer from this computer now: a line for each thing it needs. */
export interface MyPiReady {
  /** Every line is fine. False: teammates' questions come to you, or wait. */
  ok: boolean;
  lines: { ok: boolean; text: string; fix?: string }[];
}
