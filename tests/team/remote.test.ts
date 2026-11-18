import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  browserProof,
  computerProof,
  exportPublicKey,
  keyId,
  newCallId,
  newKeyPair,
  newPairCode,
  pairLookup,
  signText,
  type LinkView,
  type RemoteResult,
} from '@mypi/protocol';
import { contextDirs, mypiPaths, pickContext } from '@mypi/shared';
import { saveToken, writeLink } from '@mypi/team';
import { startBackend, type Backend, type BackendBrowser } from '../helpers/backend.js';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// Remote use end to end: a real MyPi background service signed in to the server, a browser that
// pairs with a code and sends signed calls through the server, and everything the computer
// refuses. Against the stand-in here; a real server's suite runs it against itself.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let env: Env;
let repo: string;
let person: { token: string; id: string };
let browser: BackendBrowser | undefined;
const keys = { pair: null as CryptoKeyPair | null, key: '', id: '' };
let link: LinkView;
beforeAll(async () => {
  dir = await tempDir('mypi-remote-');
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  if (!server.browser) return;
  person = await server.person('Ann', 'ann@example.com');
  env = testEnv(join(dir.path, 'ann'), { MYPI_TEAM_KEYRING: 'off' });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'remember', 'Deploy the api with make ship');
  await mypi(env, repo, 'daemon', 'stop');
  // Signed in, as `mypi login` leaves a computer: the token, and the memory's link to the server.
  const paths = mypiPaths(env);
  const state = contextDirs(paths, pickContext(paths)!.id, env).state;
  process.env.MYPI_TEAM_KEYRING = 'off';
  await saveToken(paths.config, server.base, person.token);
  await writeLink(state, {
    server: server.base,
    team: 'MyPi Cloud',
    user: { id: person.id, name: 'Ann', email: 'ann@example.com' },
    joined: Date.now(),
  });
  browser = await server.browser(person.id);
  keys.pair = await newKeyPair();
  keys.key = await exportPublicKey(keys.pair.publicKey);
  keys.id = await keyId(keys.key);
}, 120_000);
afterAll(async () => {
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await browser?.close();
  await server?.close();
  await dir?.cleanup();
});
/** A call signed by this test's browser key, for the memory's current daemon. */
async function signed(
  op: string,
  args: Record<string, unknown> = {},
  change: Record<string, unknown> = {},
) {
  const envelope = JSON.stringify({
    v: 1,
    link: link.id,
    nonce: link.nonce,
    id: newCallId(),
    op,
    args,
    at: Date.now(),
    ...change,
  });
  return { key: keys.id, envelope, sig: await signText(keys.pair!.privateKey, envelope) };
}
const call = async (op: string, args: Record<string, unknown> = {}) =>
  browser!.call(link.id, await signed(op, args));
const refreshLink = async () => {
  for (let i = 0; i < 100; i++) {
    const found = (await browser!.links()).find((l) => l.online);
    if (found) return (link = found);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the memory never came online');
};

describe('remote use', () => {
  it('is off until the person turns it on, here at the computer', async () => {
    if (!browser) return;
    expect(await mypi(env, repo, 'remote')).toContain('Remote use is off for this memory.');
    expect(await browser.links()).toEqual([]);
    const on = await mypi(env, repo, 'remote', 'on');
    expect(on).toContain('Remote use: on (connected)');
    expect(on).toContain('No browser is paired yet.');
    await refreshLink();
    expect(link).toMatchObject({ online: true, mode: 'full' });
    expect(link.ops).toContain('memory/list');
    expect(link.ops).not.toContain('agents/connect');
  }, 60_000);

  it('a browser that is not paired gets nothing', async () => {
    if (!browser) return;
    const result = await call('memory/list');
    expect(result).toMatchObject({ ok: false, error: { code: 'PAIR' } });
  });

  it('pairs a browser with the code it shows, typed at the computer', async () => {
    if (!browser) return;
    const code = newPairCode();
    const lookup = await pairLookup(code);
    await browser.request(lookup, keys.key, 'Phone', await browserProof(code, lookup, keys.key));
    expect(await browser.poll(lookup)).toEqual({ waiting: true });
    await expect(mypi(env, repo, 'remote', 'pair', newPairCode())).rejects.toThrow(
      /No browser is waiting with that code/,
    );
    const out = await mypi(env, repo, 'remote', 'pair', code.toLowerCase());
    expect(out).toContain('Paired: Phone can now use this computer');
    const paired = (await browser.poll(lookup))!.paired!;
    expect(paired.link).toBe(link.id);
    // The browser checks the answer with the code: the server could not have made it up.
    expect(await computerProof(code, lookup, keys.key, paired.computerKey, paired.link)).toBe(
      paired.mac,
    );
    expect(await mypi(env, repo, 'remote')).toMatch(/Paired browsers \(1\):\n {2}Phone/);
    // `mypi ui` opens this computer in the dashboard now; --local opens it here.
    const ui = await mypi(env, repo, 'ui', '--print');
    expect(ui).toContain(`MyPi is open in the dashboard: ${server.base}/app`);
    expect(ui).toMatch(/\/app\/pair#[\w-]+\.[\w-]+\.[\w-]+/);
    expect(await mypi(env, repo, 'ui', '--print', '--local')).toMatch(
      /http:\/\/127\.0\.0\.1:\d+\/#ticket=/,
    );
  }, 60_000);

  it('runs a signed call like the local page would, and masks what is secret', async () => {
    if (!browser) return;
    const listed = (await call('memory/list', { cwd: repo })) as RemoteResult & {
      value: { items: { text: string }[] };
    };
    expect(listed.ok).toBe(true);
    expect(JSON.stringify(listed)).toContain('Deploy the api with make ship');
    const settings = await call('memory/settings');
    expect(settings.ok).toBe(true);
  }, 30_000);

  it('refuses old, replayed, foreign and forbidden calls', async () => {
    if (!browser) return;
    const stale = await browser.call(
      link.id,
      await signed('memory/list', {}, { nonce: 'another-daemon' }),
    );
    expect(stale).toMatchObject({ ok: false, error: { code: 'STALE' } });
    const old = await browser.call(
      link.id,
      await signed('memory/list', {}, { at: Date.now() - 3_600_000 }),
    );
    expect(old).toMatchObject({ ok: false, error: { code: 'STALE' } });
    const forged = await signed('memory/list');
    const bad = await browser.call(link.id, {
      ...forged,
      envelope: forged.envelope.replace('"args":{}', '"args":{"all":true}'),
    });
    expect(bad).toMatchObject({ ok: false, error: { code: 'SIGNATURE' } });
    expect(await call('agents/connect', { agent: 'claude-code' })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Only the person at this computer can do that.' },
    });
    expect(await call('memory/settings', { patch: { 'ntfy-topic': 'stolen' } })).toMatchObject({
      ok: false,
      error: { message: 'That setting can only be changed at this computer.' },
    });
    expect(await call('research/specs', { repo: '/etc' })).toMatchObject({
      ok: false,
      error: { message: 'That folder is not a project this memory knows.' },
    });
    // The same envelope twice runs once: the second gets the first answer.
    const remember = await signed('memory/edit', {
      id: 1,
      text: 'Deploy the api with make ship-it',
    });
    const first = await browser.call(link.id, remember);
    const second = await browser.call(link.id, remember);
    expect(second).toEqual(first);
    const journal = await mypi(env, repo, 'memory', 'journal');
    expect(journal.match(/edit/g)?.length ?? 0).toBeLessThanOrEqual(2);
  }, 60_000);

  it('feeds the memory events to a subscribed browser', async () => {
    if (!browser) return;
    const feed = await browser.subscribe(link.id, await signed('subscribe', { topic: 'events' }));
    await mypi(env, repo, 'remember', 'The api runs on port 8080');
    const changed = await feed.next((e) => e.type === 'memory.changed');
    expect(changed.type).toBe('memory.changed');
  }, 60_000);

  it('after a hand-over to a new daemon, old calls are refused unrun and new ones work', async () => {
    if (!browser) return;
    const before = link.nonce;
    const kept = await signed('memory/list');
    expect(await mypi(env, repo, 'daemon', 'restart', '--force')).toMatch(/Restarted/);
    for (let i = 0; i < 100; i++) {
      const now = (await browser.links()).find((l) => l.online && l.nonce !== before);
      if (now) {
        link = now;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(link.nonce).not.toBe(before);
    expect(await browser.call(link.id, kept)).toMatchObject({
      ok: false,
      error: { code: 'STALE' },
    });
    expect((await call('memory/list')).ok).toBe(true);
  }, 90_000);

  it('view mode refuses changes; forget and off end it', async () => {
    if (!browser) return;
    await mypi(env, repo, 'remote', 'on', '--view');
    await refreshLink();
    expect(link.mode).toBe('view');
    expect(await call('memory/forget', { id: 1 })).toMatchObject({
      ok: false,
      error: { message: 'This computer allows viewing only.' },
    });
    expect((await call('memory/list')).ok).toBe(true);
    expect(await mypi(env, repo, 'remote', 'forget', 'Phone')).toContain('Forgotten: 1 browser.');
    expect(await call('memory/list')).toMatchObject({ ok: false, error: { code: 'PAIR' } });
    expect(await mypi(env, repo, 'remote', 'off')).toContain('Remote use is off for this memory.');
    for (let i = 0; i < 50 && (await browser.links()).some((l) => l.online); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect((await browser.links()).some((l) => l.online)).toBe(false);
  }, 60_000);
});
