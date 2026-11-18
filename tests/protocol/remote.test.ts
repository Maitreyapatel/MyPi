import { describe, expect, it } from 'vitest';
import {
  createHash,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import {
  browserProof,
  computerProof,
  exportPublicKey,
  formatPairCode,
  fromB64url,
  keyId,
  newCallId,
  newKeyPair,
  newPairCode,
  pairFragment,
  pairLookup,
  readEnvelope,
  readPairCode,
  readPairFragment,
  sameProof,
  signText,
  toB64url,
  verifyText,
} from '@mypi/protocol';

// A call signed once with Node (ieee-p1363). Every side must accept exactly these bytes.
const VECTOR = {
  key: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEOgwp1rQ-kf5Qky9rSwgDt9JKMeFtgHVlxvpEm2OOcFizMX1-7xH0iv_Mn85DsWjnrh_smt8drbXs_Q0jGhq51A',
  text: '{"v":1,"link":"L1nk0000example","nonce":"n0nce0000000","id":"call0000000000aa","op":"memory/list","args":{"limit":5},"at":1794900000000}',
  sig: '3MatvKOPSKr3NsRFLjjcWruCZv2b5-wJ7lhJui-FnBOnBA_at2WPREcqa3_27hZGgqiIYgi75_feeeSdh1eM6g',
};
const nodeKey = (spki: string) =>
  createPublicKey({ key: Buffer.from(spki, 'base64url'), format: 'der', type: 'spki' });

describe('signed calls', () => {
  it('accepts the fixed vector, and refuses it with any byte changed', async () => {
    expect(await verifyText(VECTOR.key, VECTOR.text, VECTOR.sig)).toBe(true);
    expect(
      await verifyText(VECTOR.key, VECTOR.text.replace('"limit":5', '"limit":6'), VECTOR.sig),
    ).toBe(false);
    const sig = fromB64url(VECTOR.sig);
    sig[10] = sig[10]! ^ 1;
    expect(await verifyText(VECTOR.key, VECTOR.text, toB64url(sig))).toBe(false);
    expect(await verifyText(VECTOR.key, VECTOR.text, 'short')).toBe(false);
    expect(await verifyText('not-a-key', VECTOR.text, VECTOR.sig)).toBe(false);
  });

  it('a Web Crypto signature checks out with node:crypto, and the other way round', async () => {
    const pair = await newKeyPair();
    const spki = await exportPublicKey(pair.publicKey);
    const text = JSON.stringify({ v: 1, op: 'research/list', args: {} });
    const sig = await signText(pair.privateKey, text);
    expect(
      verify(
        'sha256',
        Buffer.from(text),
        { key: nodeKey(spki), dsaEncoding: 'ieee-p1363' },
        Buffer.from(sig, 'base64url'),
      ),
    ).toBe(true);
    const node = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const nodeSpki = node.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
    const nodeSig = sign('sha256', Buffer.from(text), {
      key: node.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    expect(await verifyText(nodeSpki, text, nodeSig)).toBe(true);
    expect(await verifyText(spki, text, nodeSig)).toBe(false);
  });

  it('a browser key cannot be read out', async () => {
    const pair = await newKeyPair();
    await expect(crypto.subtle.exportKey('pkcs8', pair.privateKey)).rejects.toThrow();
  });

  it('reads only well-formed envelopes', () => {
    expect(readEnvelope(VECTOR.text).op).toBe('memory/list');
    const bad = (change: Record<string, unknown>) =>
      JSON.stringify({ ...(JSON.parse(VECTOR.text) as object), ...change });
    expect(() => readEnvelope(bad({ v: 2 }))).toThrow();
    expect(() => readEnvelope(bad({ op: '/memory/list' }))).toThrow();
    expect(() => readEnvelope(bad({ op: '../x' }))).toThrow();
    expect(() => readEnvelope(bad({ args: [] }))).toThrow();
    expect(() => readEnvelope(bad({ id: 'x' }))).toThrow();
    expect(() => readEnvelope('null')).toThrow();
    expect(newCallId()).toMatch(/^[\w-]{22}$/);
  });

  it('names a key by a digest of it', async () => {
    const digest = createHash('sha256')
      .update(Buffer.from(VECTOR.key, 'base64url'))
      .digest('base64url');
    expect(await keyId(VECTOR.key)).toBe(digest.slice(0, 22));
  });
});

describe('pairing', () => {
  it('proofs are HMAC-SHA256 over fixed texts, so both sides compute the same', async () => {
    const secret = 'ABCD2345WXYZ';
    const lookup = await pairLookup(secret);
    expect(lookup).toBe(
      createHash('sha256').update(`mypi-pair-lookup|${secret}`).digest('base64url'),
    );
    const mac = (text: string) => createHmac('sha256', secret).update(text).digest('base64url');
    expect(await browserProof(secret, lookup, VECTOR.key)).toBe(
      mac(`browser|${lookup}|${VECTOR.key}`),
    );
    expect(await computerProof(secret, lookup, 'B', 'C', 'L')).toBe(
      mac(`computer|${lookup}|B|C|L`),
    );
    // A different browser key, or a different secret, gives a different proof.
    expect(await browserProof(secret, lookup, 'other')).not.toBe(
      await browserProof(secret, lookup, VECTOR.key),
    );
    expect(await browserProof('ABCD2345WXYY', lookup, VECTOR.key)).not.toBe(
      await browserProof(secret, lookup, VECTOR.key),
    );
    expect(sameProof('abc', 'abc')).toBe(true);
    expect(sameProof('abc', 'abd')).toBe(false);
    expect(sameProof('abc', 'abcd')).toBe(false);
  });

  it('codes are 12 characters people can type, read forgivingly', () => {
    const code = newPairCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
    expect(formatPairCode(code)).toMatch(/^.{4}-.{4}-.{4}$/);
    expect(readPairCode(` ${formatPairCode(code).toLowerCase()} `)).toBe(code);
    expect(readPairCode('ABCD-2345-WXYO')).toBe('ABCD2345WXY0');
    expect(readPairCode('abcd-2345-wxyl')).toBe('ABCD2345WXY1');
    expect(readPairCode('ABCD-2345-WXY')).toBeNull();
    expect(readPairCode('ABCD-2345-WXYU')).toBeNull();
    const seen = new Set(Array.from({ length: 200 }, () => newPairCode()));
    expect(seen.size).toBe(200);
  });

  it('a one-click address carries the memory, the secret and the key after #', () => {
    const fragment = pairFragment('L1nk0000example', 'c2VjcmV0c2VjcmV0', VECTOR.key);
    expect(readPairFragment(`#${fragment}`)).toEqual({
      link: 'L1nk0000example',
      secret: 'c2VjcmV0c2VjcmV0',
      key: VECTOR.key,
    });
    expect(readPairFragment('#a.b')).toBeNull();
    expect(readPairFragment('#ab<cdefgh.ijklmnop.qrstuvwx')).toBeNull();
  });
});
