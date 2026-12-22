// Remote use: a browser the person paired asks one memory on their computer to do something,
// through the server. The server relays and can read what passes, but it cannot sign a call, pose
// as the memory, or learn a pairing secret. Only Web Crypto is used here (no Node modules), so
// the same code runs in the computer's daemon and in the browser.

/** The version of these messages. */
export const REMOTE_VERSION = 1;
/** Per memory, set only at the computer: nothing, reading, or reading and acting. */
export type RemoteMode = 'off' | 'view' | 'full';
/** What an operation may do, as the computer classes it. `view` allows `read`; `full` all but `never`. */
export type OpClass = 'read' | 'change' | 'run' | 'never';
/** Sizes, in bytes of JSON text. */
export const REMOTE_LIMITS = {
  /** One signed call. */
  envelope: 256 * 1024,
  /** A research launch, which carries its spec and up to ten small files. */
  launchEnvelope: 2_600_000,
  /** A reply from the computer. */
  result: 4 * 1024 * 1024,
  /** One batch of feed events from the computer. */
  batch: 256 * 1024,
  /** One feed event (0.18); a larger one reaches the page as `{type: 'trimmed'}`. */
  feedEvent: 192 * 1024,
  label: 80,
} as const;
/**
 * Settings that decide what leaves the computer, when, or where alerts go. Only the person at the
 * computer changes them; a page through the server shows them as text.
 */
export const STANDING_POLICIES = [
  'cloudSyncAll',
  'cloudSyncMe',
  'teamShareRuns',
  'teamPublishDelay',
  // 0.33: whether evidence cards are posted on pull requests, where a project has no answer.
  'evidencePost',
  // 0.34: whether this computer sends how often team rules reached and helped its agents.
  'teamShareUse',
  // 0.35: how many answers your MyPi may send teammates by itself in a day.
  'agentAnswersPerDay',
  'learnClaudeCode',
  'learnCodex',
  'notifyDesktop',
  'ntfyServer',
  'ntfyTopic',
  'ntfyToken',
  'ntfyDetails',
  'uiPort',
] as const;
/** How long a call stays valid, how long a pairing stays open, how long results are kept. */
export const REMOTE_TIMES = {
  callAge: 10 * 60_000,
  pairing: 10 * 60_000,
  resultKept: 2 * 60_000,
} as const;

/**
 * What a browser signs. It writes this as JSON once and signs exactly those bytes, so nothing
 * needs a canonical form: the computer checks the bytes, then reads them.
 */
export interface Envelope {
  v: 1;
  /** The memory this is for. */
  link: string;
  /** The daemon's current nonce: a call made for an earlier daemon process is refused. */
  nonce: string;
  /** Unique per call; a retry sends the same envelope, and the computer runs it once. */
  id: string;
  /** A daemon route without its leading slash (`memory/list`), or `subscribe`. */
  op: string;
  args: Record<string, unknown>;
  /** When it was made, on the computer's clock (the browser corrects by the clock it was shown). */
  at: number;
}
/** A signed call or subscription as the server passes it on. */
export interface SignedCall {
  /** Which paired browser key signed it (`keyId`). */
  key: string;
  envelope: string;
  /** ECDSA P-256 over SHA-256, IEEE P1363 form (64 bytes), base64url. */
  sig: string;
}
export type RemoteResult =
  | { ok: true; value: unknown }
  | { ok: false; error: { message: string; code?: string; fix?: string } };

/** A memory as the dashboard lists it (`GET /app/api/links`). */
export interface LinkView {
  id: string;
  /** The computer's name (its sign-in label) and the memory's name on it. */
  computer: string;
  memory: string;
  online: boolean;
  lastSeen: number | null;
  /** The MyPi release the memory runs, its mode, and the operations it offers in that mode. */
  version: string;
  mode: RemoteMode;
  ops: string[];
  /** While online: the daemon's nonce, and its clock when the server last heard it. */
  nonce: string | null;
  clock: number | null;
  /** The memory's public key (SPKI, base64url). */
  key: string;
}

// Messages on the computer's stream (`GET /v1/links/:link/stream`), as `event: <type>`.
export interface LinkCallFrame extends SignedCall {
  call: string;
}
export interface LinkSubscribeFrame extends SignedCall {
  sub: string;
}
export interface LinkPairFrame {
  lookup: string;
  key: string;
  label: string;
  mac: string;
}

// Messages on the browser's stream (`GET /app/api/stream`), as `event: <type>`.
export interface PresenceFrame {
  link: string;
  online: boolean;
  nonce: string | null;
  clock: number | null;
  mode: RemoteMode;
  version: string;
  ops: string[];
}
export interface FeedFrame {
  sub: string;
  events: Record<string, unknown>[];
}
export interface PairedFrame {
  lookup: string;
  link: string;
  computerKey: string;
  label: string;
  mac: string;
}

// Encoding: base64url without padding, through btoa/atob (in Node and in browsers).
export function toB64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(text: string): Uint8Array {
  if (!/^[\w-]*$/.test(text)) throw new Error('Not base64url.');
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) bytes[i] = plain.charCodeAt(i);
  return bytes;
}
const utf8 = (text: string) => new TextEncoder().encode(text);
async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text)));
}
async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toB64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(message))));
}
/** A key's short name: the start of the SHA-256 of its SPKI bytes. */
export async function keyId(spki: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', fromB64url(spki));
  return toB64url(new Uint8Array(digest)).slice(0, 22);
}

// Signing. Browser keys and memory keys are ECDSA P-256; signatures are IEEE P1363 (r‖s).
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
export async function importVerifyKey(spki: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('spki', fromB64url(spki), ECDSA, false, ['verify']);
}
/** Sign `text` (its UTF-8 bytes) with a P-256 private key. */
export async function signText(key: CryptoKey, text: string): Promise<string> {
  return toB64url(new Uint8Array(await crypto.subtle.sign(SIGN, key, utf8(text))));
}
/** Whether `sig` is a signature of exactly `text` by the key `spki`. */
export async function verifyText(spki: string, text: string, sig: string): Promise<boolean> {
  try {
    const signature = fromB64url(sig);
    if (signature.length !== 64) return false;
    return await crypto.subtle.verify(SIGN, await importVerifyKey(spki), signature, utf8(text));
  } catch {
    return false;
  }
}
/** A new P-256 key pair (the browser keeps its private key unextractable). */
export async function newKeyPair(extractable = false): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA, extractable, ['sign', 'verify']);
}
export async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toB64url(new Uint8Array(await crypto.subtle.exportKey('spki', key)));
}

/** The envelope, checked for shape (after its signature checked out). */
export function readEnvelope(text: string): Envelope {
  const value = JSON.parse(text) as Partial<Envelope> | null;
  if (
    !value ||
    value.v !== 1 ||
    typeof value.link !== 'string' ||
    typeof value.nonce !== 'string' ||
    typeof value.id !== 'string' ||
    !/^[\w-]{8,64}$/.test(value.id) ||
    typeof value.op !== 'string' ||
    !/^[a-z][a-z0-9/-]{0,80}$/.test(value.op) ||
    !value.args ||
    typeof value.args !== 'object' ||
    Array.isArray(value.args) ||
    typeof value.at !== 'number'
  )
    throw new Error('Not a MyPi remote call.');
  return value as Envelope;
}
/** A fresh call id. */
export function newCallId(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(16)));
}

// A memory proves it holds its key: it signs a fresh challenge from the server, bound to what the
// proof is for. The challenge is single use and tied to the sign-in that asked for it.
/** What a memory signs to register (or update) its link. */
export const registerProofText = (challenge: string) => `mypi-link|register|${challenge}`;
/** What a memory signs to open its stream, for one daemon process (its nonce). */
export const streamProofText = (challenge: string, link: string, nonce: string) =>
  `mypi-link|stream|${challenge}|${link}|${nonce}`;

// Pairing. Both ways revolve around a secret only the person carries from one screen to the other.
// The server sees `lookup` (to route the pairing) and the two proofs, never the secret.
/** Where the server files a pairing. */
export async function pairLookup(secret: string): Promise<string> {
  return toB64url(await sha256(`mypi-pair-lookup|${secret}`));
}
/** The browser's proof that it holds the secret, bound to its key. */
export const browserProof = (secret: string, lookup: string, browserKey: string) =>
  hmac(secret, `browser|${lookup}|${browserKey}`);
/** The memory's answer: it saw the same secret, and this is its key and its link. */
export const computerProof = (
  secret: string,
  lookup: string,
  browserKey: string,
  computerKey: string,
  link: string,
) => hmac(secret, `computer|${lookup}|${browserKey}|${computerKey}|${link}`);
/** Compare two proofs in time that does not depend on where they differ. */
export function sameProof(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
// A code a person types: 12 Crockford base32 characters (60 bits), shown as XXXX-XXXX-XXXX.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newPairCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => CROCKFORD[b % 32]).join('');
}
export const formatPairCode = (code: string) =>
  `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8, 12)}`;
/** The code as typed, made canonical (case, dashes, spaces, I/L and O read as 1 and 0), or null. */
export function readPairCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return code.length === 12 && [...code].every((c) => CROCKFORD.includes(c)) ? code : null;
}
/** A secret for the one-click pairing on this computer's own browser (32 bytes). */
export function newPairSecret(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(32)));
}
/** The part after `#` in a one-click pairing address: the memory, the secret, the memory's key. */
export const pairFragment = (link: string, secret: string, key: string) =>
  `${link}.${secret}.${key}`;
export function readPairFragment(fragment: string) {
  const parts = fragment.replace(/^#/, '').split('.');
  if (parts.length !== 3 || !parts.every((part) => /^[\w-]{8,}$/.test(part))) return null;
  const [link, secret, key] = parts as [string, string, string];
  return { link, secret, key };
}
