import type { CardStatus, CardWhy } from './evidence-card.js';
import type { Evidence, EvidenceFile, EvidenceRepeat } from './evidence.js';
import type { TeamRecord } from './records.js';
import type { Switches } from './switches.js';

/** What a server says about itself at `GET /v1/info`, before anyone signs in. */
export interface InfoResponse {
  name: string;
  version: string;
  /** The newest and oldest sync API this server answers. */
  api: number;
  oldestApi?: number;
  /** `cloud`: people sign up and get a private workspace. `team`: one organisation, invite-only. */
  mode?: 'cloud' | 'team';
  /** True when every account has a private workspace. */
  personal?: boolean;
  /**
   * What this server offers beyond sync, so a client never links to something that is not there.
   * `docs`: public guides at /docs. From 0.20 (API 3): `keys` (projects without a git remote),
   * `me` (your own project: notes about you, kept notes, session summaries) and `handbook`
   * (a team's notes that are not about one repository). From 0.22: `topics` (each computer's
   * topic names for its notes, `PUT /v1/topics/:project`). Older servers send nothing.
   */
  features?: string[];
  /**
   * The server's data epoch. It changes only when the server's data was restored from a copy, so
   * a client that sees a new value pulls everything again and resends what the server lost.
   */
  epoch?: string;
  /**
   * The MyPi client releases this server knows of (servers from 0.16 on): the newest, the oldest
   * people should still run, and where the signed release list is. A client checks the list's
   * signature itself; these numbers only decide whether to mention an update.
   */
  client?: { latest: string; minimum: string; download: string };
}
export interface TeamUser {
  id: string;
  name: string;
  email: string;
  admin?: boolean;
}
/** A workspace: your private one, or a team you belong to. */
export interface TeamWorkspace {
  id: string;
  slug: string;
  name: string;
  personal: boolean;
  role: 'owner' | 'admin' | 'member';
  /** False when its projects are invite-only: being in the team does not show you a project. */
  open?: boolean;
}
export interface TeamProjectInfo {
  id: string;
  name: string;
  /** The project's key (see `keyKind`): a git address, or from API 3 another kind of key. */
  remote: string;
  role: 'owner' | 'member';
  members: number;
  /** The workspace it belongs to (servers with workspaces only). */
  team?: string;
  /** True in your private workspace: nobody else can see it. */
  personal?: boolean;
  /**
   * 0.25 (feature `merge`): this project was merged into the one with this id. Its notes are
   * there now; a computer merges its own copy the same way. Only sent to `me?merged=1`.
   */
  mergedInto?: string;
}
export interface MeResponse {
  user: TeamUser;
  /** The server's name (kept for 0.13 clients). */
  team: string;
  projects: (TeamProjectInfo | null)[];
  version: string;
  teams?: TeamWorkspace[];
  /** What you said last of each project you switched off, or on again (0.35.8, feature `switches`). */
  switches?: Switches;
}
export interface TokenResponse {
  token: string;
  user: TeamUser;
  team: string;
}
/** RFC 8628 errors while a device code waits for approval. */
export interface TokenError {
  error: string;
}
export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  expiresIn: number;
  interval: number;
  verificationUri: string;
  verificationUriComplete: string;
}
export interface PullResponse {
  records: TeamRecord[];
  /** Per project: the sequence number to send next time. */
  cursors: Record<string, number>;
  more: boolean;
  /** Projects in the request that you are no longer a member of. */
  removed: string[];
  /** Names for the user ids in `records`. */
  users: Record<string, string>;
  projects: (TeamProjectInfo | null)[];
  /** The server's data epoch (see InfoResponse.epoch). */
  epoch?: string;
}
export interface ProjectMember {
  id: string;
  name: string;
  email?: string;
  role: 'owner' | 'member';
  joined: number;
}
export interface OpenInvite {
  id: string;
  role: string;
  created: number;
  expires: number;
  by: string | null;
}
export interface ProjectDetail {
  project: TeamProjectInfo | null;
  members: ProjectMember[];
  invites: OpenInvite[];
}
export interface InviteLink {
  id: string;
  link: string;
  expires: number;
}
/** A research run in progress, kept only while its author's computer keeps sending it. */
export interface LiveCard {
  project: string;
  uid: string;
  author: string;
  card: Record<string, unknown>;
  at: number;
}
export interface ActivityRow {
  seq: number;
  at: number;
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
  actor: string | null;
}
/**
 * Get started's six steps (0.17.4, `GET/POST /v1/progress`). The same ticks show on the dashboard
 * and on each computer: a step is done once the server or any of the person's computers saw it.
 */
export const PROGRESS_STEPS = [
  'install',
  'session',
  'learn',
  'cloud',
  'connect',
  'research',
] as const;
export type ProgressStep = (typeof PROGRESS_STEPS)[number];
export const isProgressStep = (value: unknown): value is ProgressStep =>
  typeof value === 'string' && (PROGRESS_STEPS as readonly string[]).includes(value);
/**
 * A computer's report (`POST /v1/progress`): the steps it saw done. Steps only ever turn on; the
 * server decides `install` (a computer signed in) and `cloud` (a teammate) itself. `hidden`: the
 * person hid Get started there, which hides it everywhere.
 */
export interface ProgressReport {
  done: ProgressStep[];
  hidden?: boolean;
}
/** What the person has done anywhere, and whether they hid Get started. */
export interface ProgressResponse {
  done: ProgressStep[];
  hidden: boolean;
}
/**
 * One computer's topics for notes in one project (`PUT /v1/topics/:project`, 0.22). They are the
 * names this computer groups notes under; the server keeps them per signed-in computer, shows them
 * only to their owner and never sends them in a pull. `name: null` removes a note's topic.
 */
export interface TopicsBody {
  topics: { uid: string; name: string | null; position?: number }[];
}
export interface TopicsResult {
  /** Topic assignments the server now holds for this computer and project. */
  stored: number;
}
/**
 * One computer's counts for one shared note (0.34, feature `note-use`, STEP2 R9): how many of its
 * agents' sessions the note reached, and how often an agent cited it. Each is that computer's own
 * total so far, never an increase: the server keeps the latest per signed-in computer and note,
 * in place of the one before. Only notes in a team's project or handbook are sent.
 */
export interface NoteUseCount {
  uid: string;
  reached: number;
  cited: number;
}
/**
 * `POST /v1/notes/use`: only the counts that changed since this computer last sent them, at most
 * `LIMITS.noteUsePerCall` (500), each from 0 to `LIMITS.noteUseCount`. `noteUseProblem` checks
 * it. A server ignores a uid that is not a live note in a team project the caller can read.
 */
export interface NoteUseBody {
  counts: NoteUseCount[];
}
/**
 * A note's sums: `reached` and `cited` added up over every computer that sent counts, and `again`,
 * how often a reviewer said it again (STEP2 R5). Never a computer's or a person's own counts.
 */
export interface NoteUseSum {
  uid: string;
  reached: number;
  cited: number;
  again: number;
}
/**
 * The answer to `POST /v1/notes/use`: sums for the notes sent, and for any other note with sums in
 * the same projects. `GET /v1/projects/:id/notes/use` answers the same for one project's notes and
 * takes nothing, so a computer that sends no counts still reads the team's.
 */
export interface NoteUseAnswer {
  sums: NoteUseSum[];
}
/**
 * Every failed call answers with this body. `code` (0.33) says what a client may do about it:
 * `not-pushed` (`EVIDENCE_NOT_PUSHED`) is a refusal that passes by itself.
 */
export interface ErrorBody {
  error: { message: string; fix?: string; code?: string };
}

/**
 * Posting a person's evidence card on a pull request (0.33, feature `evidence-post`, STEP1 E3):
 * `POST /v1/projects/:id/evidence`, by a member of the project, from the computer that built the
 * record. `now` is the code on that computer: the commit checked out (null before the first one)
 * and every file changed against the base with its content id (200 at most; `total` counts all).
 * `pr` names the pull request when the person gave one; else the server finds the one open for
 * `evidence.branch`. The server renders the card itself, with `renderCard`. The record is an
 * `EvidenceV2` (0.34) only where the server lists `evidence-2`, else an `EvidenceV1`.
 */
export interface EvidencePostBody {
  evidence: Evidence;
  now: { head: string | null; files: EvidenceFile[]; total: number };
  pr?: number;
}
/**
 * The answer to a post. `posted`: the card is on the pull request now, with its word as the
 * server judged it. `waiting`: the branch has no pull request yet; the server keeps the card and
 * posts it when one opens. A refusal is an `ErrorBody` with one plain sentence.
 */
export type EvidencePostAnswer =
  | { state: 'posted'; status: CardStatus; pr: number; url: string }
  | { state: 'waiting' };
/**
 * `GET /v1/projects/:id/evidence?branch=NAME`: the card the server holds for this person and
 * branch. `none`: it holds none. `head` is the pull request's newest commit. `marked`: the server
 * turned the card partial by itself after a push (STEP1 E12), and no computer sent it since.
 */
export interface EvidenceStateAnswer {
  state: 'posted' | 'waiting' | 'none';
  status: CardStatus | null;
  why: CardWhy[];
  pr: number | null;
  url: string | null;
  head: string | null;
  marked: boolean;
  /**
   * Only with `?pr=N` (0.33, for a repeat on a second computer, STEP1 E7): the card's record as
   * the server keeps it, whoever sent it (null with no card). A repeat takes its command and its
   * base commit from here, never from the pull request.
   */
  evidence?: Evidence | null;
  /** Only with `?pr=N`: this sign-in sent the card's evidence, so it may not repeat it. */
  mine?: boolean;
}
/**
 * A teammate's computer repeated a card's check (0.33, STEP1 E7):
 * `POST /v1/projects/:id/evidence/repeat`, by a member, from another sign-in than the one that
 * sent the card. `head` is the commit measured, which must be in the pull request. `repeat` has
 * exactly these five keys: the server names the person and sets `at` itself. The answer is the
 * `posted` form of `EvidencePostAnswer`; a refusal is an `ErrorBody` with one plain sentence.
 */
export interface EvidenceRepeatBody {
  pr: number;
  head: string;
  repeat: Omit<EvidenceRepeat, 'by'>;
}
/**
 * The live event `evidence` (on `GET /v1/events`), sent when a card of `author` changed on the
 * server: it was posted when a pull request opened, or marked partial after a push. A computer
 * acts only on its own person's cards.
 */
export interface EvidenceEvent {
  /** The server's project id. */
  project: string;
  author: string;
  branch: string;
  state: 'posted' | 'waiting';
  status: CardStatus | null;
  pr: number | null;
  url: string | null;
  head: string | null;
  marked: boolean;
}
/**
 * The `code` of a refusal to post because the commit the evidence covers is not in the pull request
 * yet. It passes once the branch is pushed, so a client tries again at its next refresh, quietly.
 */
export const EVIDENCE_NOT_PUSHED = 'not-pushed';
