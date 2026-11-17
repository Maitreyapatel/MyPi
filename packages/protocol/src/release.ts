// The list of MyPi releases a client can upgrade to: `/download/latest.json`, signed with the
// release key. The client trusts it only when the signature checks out with the key built in
// here, so a download server (or anyone between) cannot hand out other code.
import { createPublicKey, verify } from 'node:crypto';

/** The public half of the MyPi release key (Ed25519, SPKI, base64). */
export const RELEASE_KEY = 'MCowBQYDK2VwAyEAuR3UthWLm5uz3J3cqaZKJQ7A8Fd8/XD369znxf4UuDo=';
/** A file of a release, by its path next to latest.json and its sha256. */
export interface ReleaseFile {
  file: string;
  sha256: string;
}
export interface ReleaseList {
  format: 1;
  /** The newest release, and the oldest one people should still run. */
  version: string;
  minimum: string;
  /** The newest sync API this release speaks, and the oldest. */
  api: number;
  oldestApi: number;
  published: string;
  /** What changed, a line each. */
  notes: string[];
  /** Per platform (`linux-x64`, `darwin-arm64`, `darwin-x64`): the archive and its installer. */
  platforms: Record<string, { archive: ReleaseFile; installer: ReleaseFile }>;
}
/** latest.json on the wire: the list as text, and an Ed25519 signature of exactly that text. */
export interface SignedReleaseList {
  payload: string;
  signature: string;
}
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const FILE = /^v\d{1,4}\.\d{1,4}\.\d{1,4}\/[A-Za-z0-9._-]{1,120}$/;
const SHA = /^[0-9a-f]{64}$/;
/** -1, 0 or 1, comparing `X.Y.Z` versions by number. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}
/**
 * The release list in `signed`, or an error saying what is wrong: a signature that does not check
 * out with `key`, or a list that is not shaped as a release list.
 */
export function readReleaseList(signed: unknown, key: string = RELEASE_KEY): ReleaseList {
  const wire = signed as Partial<SignedReleaseList> | null;
  if (!wire || typeof wire.payload !== 'string' || typeof wire.signature !== 'string')
    throw new Error('The release list is not signed.');
  const publicKey = createPublicKey({
    key: Buffer.from(key, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const good = verify(
    null,
    Buffer.from(wire.payload, 'utf8'),
    publicKey,
    Buffer.from(wire.signature, 'base64'),
  );
  if (!good)
    throw new Error('The release list has a signature that does not match the MyPi release key.');
  const list = JSON.parse(wire.payload) as ReleaseList;
  const ok =
    list?.format === 1 &&
    VERSION.test(list.version) &&
    VERSION.test(list.minimum) &&
    Number.isInteger(list.api) &&
    Number.isInteger(list.oldestApi) &&
    Array.isArray(list.notes) &&
    list.notes.every((line) => typeof line === 'string') &&
    !!list.platforms &&
    typeof list.platforms === 'object' &&
    Object.values(list.platforms).every(
      (p) =>
        FILE.test(p?.archive?.file ?? '') &&
        SHA.test(p?.archive?.sha256 ?? '') &&
        FILE.test(p?.installer?.file ?? '') &&
        SHA.test(p?.installer?.sha256 ?? ''),
    );
  if (!ok) throw new Error('The release list is signed but not shaped as one.');
  return list;
}
