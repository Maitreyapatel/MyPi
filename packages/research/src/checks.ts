/**
 * Which commands count as a check (0.33, STEP1 E5). The classifier itself is in `@mypi/shared`,
 * where memory's session index can use it too; `detectGoals` here gives it the repository's own
 * commands.
 */
export {
  checkKind,
  checksIn,
  hidesResult,
  plainCommand,
  readResult,
  repoChecks,
  sameCommand,
  scriptKind,
  type CheckPlace,
  type CheckTells,
  type CommandCheck,
  type RepoGoals,
} from '@mypi/shared';
