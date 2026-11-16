import { createHash } from 'node:crypto';

export const sha256 = (value: string | Uint8Array): string =>
  createHash('sha256').update(value).digest('hex');
/** The PKCE S256 challenge for a verifier (RFC 7636). */
export const pkceChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');
