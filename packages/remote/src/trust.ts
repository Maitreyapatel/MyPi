// What a memory trusts for remote use, kept in `v5/remote.json` (mode 0600): its own key pair,
// the link the server registered for it, the mode the person chose here, and the browsers they
// paired. It belongs to one server and one account; another account starts empty.
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyId, writeJsonAtomic, type RemoteMode } from '@mypi/shared';

export interface Browser {
  /** SPKI, base64url, and its short id (what calls name). */
  key: string;
  id: string;
  label: string;
  added: number;
  used: number;
}
export interface TrustFile {
  v: 1;
  server: string;
  user: string;
  link: string | null;
  mode: RemoteMode;
  /** The memory's P-256 key pair: PKCS#8 and SPKI, base64url. */
  privateKey: string;
  publicKey: string;
  browsers: Browser[];
  /** Whether `mypi remote on` set up starting at login. */
  autostart: boolean;
  /**
   * The person's yes, at this computer, to typing into Pi sessions and starting them from a
   * paired browser (0.18). Missing means no. Only `mypi remote sessions on|off` changes it.
   */
  sessions?: boolean;
}
/** A paired browser unused this long is forgotten. */
export const FADE = 90 * 86_400_000;

export function trustPath(state: string) {
  return join(state, 'remote.json');
}
function newKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
}
/** The trust file, or a new one (off, no browsers) for this server and account. */
export function readTrust(state: string, server: string, user: string): TrustFile {
  let file: TrustFile | null = null;
  try {
    file = JSON.parse(readFileSync(trustPath(state), 'utf8')) as TrustFile;
  } catch {
    file = null;
  }
  if (file?.v === 1 && file.server === server && file.user === user) {
    // Browsers fade when unused for 90 days.
    file.browsers = file.browsers.filter((b) => Date.now() - b.used < FADE);
    return file;
  }
  // Another server or account (or nothing yet): a fresh key, nothing trusted, off.
  return {
    v: 1,
    server,
    user,
    link: null,
    mode: 'off',
    ...newKeys(),
    browsers: [],
    autostart: file?.autostart ?? false,
  };
}
export const saveTrust = (state: string, file: TrustFile) =>
  writeJsonAtomic(trustPath(state), file);
/** Trust a browser's key (or refresh its label). */
export async function addBrowser(file: TrustFile, key: string, label: string): Promise<Browser> {
  const id = await keyId(key);
  const existing = file.browsers.find((b) => b.id === id);
  if (existing) {
    existing.label = label || existing.label;
    existing.used = Date.now();
    return existing;
  }
  const browser = { key, id, label: label || 'A browser', added: Date.now(), used: Date.now() };
  file.browsers.push(browser);
  return browser;
}
/** Forget browsers by name, short id, or all of them; returns how many went. */
export function forgetBrowsers(file: TrustFile, which: string): number {
  const before = file.browsers.length;
  const wanted = which.toLowerCase();
  file.browsers =
    wanted === 'all'
      ? []
      : file.browsers.filter(
          (b) => b.id !== which && !b.id.startsWith(which) && b.label.toLowerCase() !== wanted,
        );
  return before - file.browsers.length;
}
