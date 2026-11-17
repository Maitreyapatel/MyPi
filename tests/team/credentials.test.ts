import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  deleteToken,
  keychainStoreLine,
  keyringFor,
  loadToken,
  saveToken,
  tokenPlace,
} from '@mypi/team';
import { tempDir } from '../helpers/tmp.js';

// Stand-ins for macOS `security` and libsecret's `secret-tool` on a temporary PATH. Each keeps its
// secrets as files in $FAKE_KEYRING and logs its arguments, so a test can see which tool was used
// and that a token was never an argument.
const SECURITY = `#!/bin/sh
echo "security $*" >>"$FAKE_KEYRING/calls.log"
item() { echo "$FAKE_KEYRING/keychain-$(printf '%s' "$1" | cksum | cut -d' ' -f1)"; }
case "$1" in
  -i)
    if [ -n "\${FAKE_SECURITY_DROPS:-}" ]; then cat >/dev/null; exit 0; fi
    while read -r command _u _s service _a account _w password; do
      [ "$command" = add-generic-password ] && [ "$service" = mypi-team ] || exit 1
      printf '%s\\n' "$password" >"$(item "$account")"
    done
    ;;
  find-generic-password) [ -f "$(item "$5")" ] || exit 44; cat "$(item "$5")" ;;
  delete-generic-password) [ -f "$(item "$5")" ] || exit 44; rm "$(item "$5")" ;;
  *) exit 2 ;;
esac
`;
const SECRET_TOOL = `#!/bin/sh
echo "secret-tool $*" >>"$FAKE_KEYRING/calls.log"
case "$1" in
  store) cat >"$FAKE_KEYRING/libsecret" ;;
  lookup) [ -f "$FAKE_KEYRING/libsecret" ] || exit 1; cat "$FAKE_KEYRING/libsecret" ;;
  clear) rm -f "$FAKE_KEYRING/libsecret" ;;
esac
`;
const SERVER = 'https://team.example.com:8443';
const TOKEN = 'mpt_fake_0123456789abcdef';
// A bare `security` is looked up on PATH, where the stand-in is; MyPi itself uses /usr/bin/security.
const mac = { platform: 'darwin', security: 'security' } as const;
const linux = { platform: 'linux' } as const;

let dir: Awaited<ReturnType<typeof tempDir>>;
let ring: string;
let config: string;
let round = 0;
const saved = { ...process.env };
const calls = () =>
  existsSync(join(ring, 'calls.log')) ? readFileSync(join(ring, 'calls.log'), 'utf8') : '';
const tokenFiles = () =>
  existsSync(join(config, 'team')) ? readdirSync(join(config, 'team')) : [];

beforeAll(async () => {
  dir = await tempDir('mypi-credentials-');
  const bin = join(dir.path, 'bin');
  mkdirSync(bin);
  for (const [name, script] of [
    ['security', SECURITY],
    ['secret-tool', SECRET_TOOL],
  ] as const) {
    writeFileSync(join(bin, name), script);
    chmodSync(join(bin, name), 0o755);
  }
  process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
});
beforeEach(() => {
  // A fresh keyring and config folder for each test.
  round += 1;
  ring = join(dir.path, `ring-${round}`);
  config = join(dir.path, `config-${round}`);
  mkdirSync(ring);
  process.env.FAKE_KEYRING = ring;
  delete process.env.FAKE_SECURITY_DROPS;
  delete process.env.MYPI_TEAM_KEYRING;
  delete process.env.MYPI_TEAM_TOKEN;
});
afterAll(async () => {
  process.env = saved;
  await dir.cleanup();
});

test('the platform picks the keyring: the Keychain on macOS, libsecret elsewhere, none when off', () => {
  expect(keyringFor({ platform: 'darwin' }, {})).toEqual({
    kind: 'keychain',
    command: '/usr/bin/security',
  });
  expect(keyringFor({ platform: 'linux' }, {})).toEqual({
    kind: 'libsecret',
    command: 'secret-tool',
  });
  for (const platform of ['darwin', 'linux'] as const)
    expect(keyringFor({ platform }, { MYPI_TEAM_KEYRING: 'off' })).toBeNull();
  expect(tokenPlace('keychain')).toBe('the macOS Keychain');
});

test('macOS: the token goes to the Keychain through standard input, never as an argument', async () => {
  expect(await saveToken(config, SERVER, TOKEN, mac)).toBe('keychain');
  expect(tokenFiles()).toEqual([]);
  expect(await loadToken(config, SERVER, mac)).toBe(TOKEN);
  expect(calls()).toContain('security -i\n');
  expect(calls()).toContain(`security find-generic-password -s mypi-team -a ${SERVER} -w\n`);
  expect(calls()).not.toContain(TOKEN);
  expect(calls()).not.toContain('secret-tool');
  // Another server has its own item.
  expect(await loadToken(config, 'https://other.example.com', mac)).toBeNull();
  await deleteToken(config, SERVER, mac);
  expect(calls()).toContain(`security delete-generic-password -s mypi-team -a ${SERVER}\n`);
  expect(await loadToken(config, SERVER, mac)).toBeNull();
});

test('Linux: the token goes to libsecret as before, and `security` is never run', async () => {
  expect(await saveToken(config, SERVER, TOKEN, linux)).toBe('keyring');
  expect(readFileSync(join(ring, 'libsecret'), 'utf8')).toBe(TOKEN);
  expect(tokenFiles()).toEqual([]);
  expect(await loadToken(config, SERVER, linux)).toBe(TOKEN);
  expect(calls()).toContain(
    `secret-tool store --label=MyPi team service mypi-team server ${SERVER}\n`,
  );
  expect(calls()).not.toContain(TOKEN);
  expect(calls()).not.toMatch(/^security /m);
  await deleteToken(config, SERVER, linux);
  expect(await loadToken(config, SERVER, linux)).toBeNull();
});

test('the private file takes over when the keyring is off, missing or did not keep the token', async () => {
  const cases = [
    { name: 'off', options: mac, env: { MYPI_TEAM_KEYRING: 'off' } },
    { name: 'off on Linux', options: linux, env: { MYPI_TEAM_KEYRING: 'off' } },
    { name: 'no such program', options: { ...mac, security: join(dir.path, 'missing') }, env: {} },
    // `security -i` ended cleanly but stored nothing (a locked Keychain, say).
    { name: 'silent failure', options: mac, env: { FAKE_SECURITY_DROPS: '1' } },
  ];
  for (const { name, options, env } of cases) {
    Object.assign(process.env, env);
    const server = `https://${name.replace(/\W+/g, '-')}.example.com`;
    expect(await saveToken(config, server, TOKEN, options), name).toBe('file');
    const [file] = tokenFiles();
    expect(statSync(join(config, 'team', file!)).mode & 0o777, name).toBe(0o600);
    expect(statSync(join(config, 'team')).mode & 0o777, name).toBe(0o700);
    expect(await loadToken(config, server, options), name).toBe(TOKEN);
    if (name.startsWith('off')) expect(calls(), name).toBe('');
    await deleteToken(config, server, options);
    expect(tokenFiles(), name).toEqual([]);
    for (const key of Object.keys(env)) delete process.env[key];
  }
});

test('macOS: a token that would need quoting stays in the private file', async () => {
  for (const odd of ['two words', `quo'te`, 'dou"ble', 'back\\slash', 'line\nbreak', 'end\n', ''])
    expect(keychainStoreLine(SERVER, odd), odd).toBeNull();
  expect(keychainStoreLine('https://a b.example.com', TOKEN)).toBeNull();
  expect(keychainStoreLine(SERVER, 'x'.repeat(3000))).toBeNull();
  expect(keychainStoreLine(SERVER, TOKEN)).toBe(
    `add-generic-password -U -s mypi-team -a ${SERVER} -w ${TOKEN}\n`,
  );
  // An older plain token is in the Keychain; the new one cannot go there.
  expect(await saveToken(config, SERVER, TOKEN, mac)).toBe('keychain');
  expect(await saveToken(config, SERVER, 'two words', mac)).toBe('file');
  expect(calls()).not.toContain('two words');
  // The older Keychain item is gone, so it cannot be read in place of the file.
  expect(await loadToken(config, SERVER, mac)).toBe('two words');
});

test('MYPI_TEAM_TOKEN wins over every store', async () => {
  await saveToken(config, SERVER, TOKEN, mac);
  process.env.MYPI_TEAM_TOKEN = 'from-the-environment';
  expect(await loadToken(config, SERVER, mac)).toBe('from-the-environment');
});
