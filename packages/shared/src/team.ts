import { sha256 } from './digest.js';

/** The sync protocol lives in @mypi/protocol; it is re-exported here for the client's packages. */
export {
  API_HEADER,
  CLIENT_HEADER,
  compareVersions,
  LIMITS,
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
  type TokenResponse,
  isProgressStep,
  PROGRESS_STEPS,
  type ProgressReport,
  type ProgressResponse,
  type ProgressStep,
} from '@mypi/protocol';
/** The local project id for a normalized git remote (the same rule as projectIdentity). */
export const localProjectId = (remote: string) => `git:${sha256(remote).slice(0, 16)}`;
