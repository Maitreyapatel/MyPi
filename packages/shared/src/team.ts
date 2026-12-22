import { keyKind, pathsProblem as notePathsProblem } from '@mypi/protocol';
import { sha256 } from './digest.js';
import { UserError } from './errors.js';

/** The sync protocol lives in @mypi/protocol; it is re-exported here for the client's packages. */
export {
  API_HEADER,
  CLIENT_HEADER,
  compareVersions,
  keptUid,
  keyKind,
  type KeyKind,
  LIMITS,
  looksPersonal,
  nameWords,
  OWN_KEYS,
  PERSONAL_KEYS,
  SYNC_FEATURES,
  unkeptUid,
  readReleaseList,
  RELEASE_KEY,
  type ReleaseList,
  type SignedReleaseList,
  TEAM_API,
  UPDATE_REQUIRED,
  versionProblem,
  type DeviceStart,
  type InfoResponse,
  type LiveCard,
  type MeResponse,
  type ProjectDetail,
  type PullResponse,
  type PushOp,
  type PushResult,
  type RecordKind,
  type TeamProjectInfo,
  type OpenInvite,
  type ProjectMember,
  type TeamRecord,
  type TeamUser,
  type TeamWorkspace,
  type TopicsBody,
  type TopicsResult,
  type NoteUseAnswer,
  type NoteUseBody,
  type NoteUseCount,
  type NoteUseSum,
  noteUseProblem,
  type TokenResponse,
  isProgressStep,
  PROGRESS_STEPS,
  type ProgressReport,
  type ProgressResponse,
  type ProgressStep,
  HOST_CHANNEL,
  LIVE_CHANNEL,
  LIVE_CHANNEL_VERSION,
  plainText,
  SESSION_ID,
  SESSION_LIMITS,
  SESSIONS_VERSION,
  type LiveHello,
  type SessionAgent,
  type SessionAgentChoice,
  type SessionCan,
  type LiveStateFrame,
  type SessionState,
  type SessionVia,
  type SessionView,
  type SessionWaiting,
  type SessionItem,
  type SessionLive,
  type SessionOutput,
  toolLabel,
  EVIDENCE_CHECK_KINDS,
  EVIDENCE_LIMITS,
  EVIDENCE_VERSION,
  EVIDENCE_VERSION_2,
  evidenceProblem,
  evidenceV1,
  fitEvidence,
  hasHidden,
  pullLink,
  serverText,
  showHidden,
  withoutHidden,
  type EvidenceCheck,
  type EvidenceCheckKind,
  type EvidenceFile,
  type EvidenceGap,
  type EvidenceMeasure,
  type EvidenceNote,
  type EvidenceOpinion,
  type EvidenceRepeat,
  type EvidenceTried,
  type EvidenceV1,
  type Evidence,
  type EvidenceKnows,
  type EvidenceRule,
  type EvidenceV2,
  CARD_LIMIT,
  CARD_MARKER,
  cardDate,
  cardNumber,
  cardNumbers,
  cardStatus,
  cardSummary,
  cardText,
  readCard,
  renderCard,
  uncoveredFiles,
  type CardNow,
  type CardStatus,
  type CardVerdict,
  type CardView,
  type CardWhy,
  EVIDENCE_NOT_PUSHED,
  type EvidenceEvent,
  type EvidencePostAnswer,
  type EvidencePostBody,
  type EvidenceRepeatBody,
  type EvidenceStateAnswer,
  AGENT_USES,
  type AgentAllow,
  type AgentDraft,
  type AgentPage,
  type AgentProject,
  type AgentRecord,
  type AgentTeam,
  agentUid,
  agentUidWhat,
  type AgentUse,
  type AgentWhat,
  cleanLines,
  EVERYONE,
  isAgentTime,
  isPlainId,
  isRuleProject,
  patchProblem,
  rulesPrint,
  type MatchWork,
  pathMatcher,
  type PathMatcher,
  pathMatches,
  pathsProblem,
  patternUnder,
} from '@mypi/protocol';
/**
 * The local project id for a project key (the same rule as projectIdentity): `git:<hash>` for a
 * git address, `root:<hash>` for a first commit, and the key itself for folders, home, your own
 * project and handbooks.
 */
export function localProjectId(key: string) {
  const kind = keyKind(key);
  if (kind === 'gitroot') return `root:${sha256(key).slice(0, 16)}`;
  if (kind && kind !== 'address') return key;
  return `git:${sha256(key).slice(0, 16)}`;
}
/**
 * A route's optional `paths` (0.34): where a note applies. Undefined when the request gives none;
 * null for an empty list, which clears them; else the patterns, trimmed, that `pathsProblem` takes.
 */
export function pathsField(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string'))
    throw new UserError('Give the paths as a list, like ["tests/**"].', undefined, 'BAD_REQUEST');
  const list = (value as string[]).map((p) => p.trim()).filter(Boolean);
  if (!list.length) return null;
  const problem = notePathsProblem(list);
  if (problem)
    throw new UserError(problem, 'Write paths like tests/** or src/db/*.ts.', 'BAD_REQUEST');
  return list;
}
