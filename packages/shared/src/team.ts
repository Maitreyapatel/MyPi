import { keyKind } from '@mypi/protocol';
import { sha256 } from './digest.js';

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
