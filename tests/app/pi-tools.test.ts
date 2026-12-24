// Before Pi's first start MyPi says what Pi is about to get from the internet, and from where (0.35.1).
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { piToolsNote } from '../../apps/mypi/src/pi-tools.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let agent: string;
let bin: string;
const has = async (folder: string, name: string) => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), '');
};
beforeEach(async () => {
  dir = await tempDir('mypi-pi-tools-');
  agent = join(dir.path, 'agent');
  bin = join(dir.path, 'usr-bin');
});
afterEach(() => dir.cleanup());
const note = (env: NodeJS.ProcessEnv = {}) =>
  piToolsNote(agent, { PATH: [join(dir.path, 'nothing'), bin].join(delimiter), ...env });

it('names what is missing, and where it comes from', async () => {
  expect(note()).toBe(
    'Pi searches files with fd and ripgrep. It gets them from github.com now, once.',
  );
  // Debian and Ubuntu call fd fdfind.
  await has(bin, 'fdfind');
  expect(note()).toBe('Pi searches files with ripgrep. It gets it from github.com now, once.');
});

it('says nothing when Pi has both, on this computer or from its last start, or may not get them', async () => {
  expect(note({ PI_OFFLINE: '1' })).toBeNull();
  await has(bin, 'rg');
  await has(join(agent, 'bin'), 'fd');
  expect(note()).toBeNull();
});
