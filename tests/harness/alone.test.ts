import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answersAlone } from '@mypi/harness';
import { tempDir } from '../helpers/tmp.js';

// 0.35 (STEP3 A2): Codex adds AGENTS.md (or AGENTS.override.md) of its own folder to every call. It
// may answer a teammate by itself only while neither holds anything.
let dir: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => {
  dir = await tempDir('mypi-alone-');
});
afterEach(async () => {
  await dir.cleanup();
});
const codex = (env: NodeJS.ProcessEnv = {}) =>
  answersAlone('codex/default', { HOME: dir.path, ...env });
const put = (name: string, text: string, folder = '.codex') => {
  mkdirSync(join(dir.path, folder), { recursive: true });
  writeFileSync(join(dir.path, folder, name), text);
};

describe('which agent answers alone', () => {
  it('Pi and Claude Code always, whatever is in Codex’s folder', () => {
    put('AGENTS.md', 'Mine');
    for (const ref of [null, undefined, '', 'openai/gpt-6.1-sol', 'openai-codex/x', 'codex'])
      expect(answersAlone(ref, { HOME: dir.path }), String(ref)).toBe(true);
    expect(answersAlone('claude-code/default', { HOME: dir.path })).toBe(true);
    expect(answersAlone('claude-code/opus', { HOME: dir.path })).toBe(true);
  });

  it('Codex when both files are missing or have no size', () => {
    expect(codex()).toBe(true);
    put('AGENTS.md', '');
    put('AGENTS.override.md', '');
    expect(codex()).toBe(true);
  });

  for (const name of ['AGENTS.md', 'AGENTS.override.md'])
    it(`not Codex when ${name} holds one character, though the other is empty`, () => {
      put('AGENTS.md', '');
      put('AGENTS.override.md', '');
      put(name, '\n');
      expect(codex()).toBe(false);
      expect(answersAlone('codex/gpt-6.2-sol', { HOME: dir.path })).toBe(false);
    });

  it('a link counts as what it leads to; a folder in its place is not empty', () => {
    put('mine.md', 'Mine', 'notes');
    mkdirSync(join(dir.path, '.codex'));
    symlinkSync(join(dir.path, 'notes', 'mine.md'), join(dir.path, '.codex', 'AGENTS.md'));
    expect(codex()).toBe(false);
    mkdirSync(join(dir.path, 'other', 'AGENTS.md'), { recursive: true });
    expect(codex({ CODEX_HOME: join(dir.path, 'other') })).toBe(false);
  });

  it('looks in CODEX_HOME when it is set, and nowhere when it cannot tell', () => {
    put('AGENTS.md', 'Mine', 'elsewhere');
    expect(codex({ CODEX_HOME: join(dir.path, 'elsewhere') })).toBe(false);
    expect(codex()).toBe(true);
    put('AGENTS.md', 'Mine');
    expect(codex({ CODEX_HOME: join(dir.path, 'empty') })).toBe(true);
    // Codex reads an empty value as none.
    expect(codex({ CODEX_HOME: '' })).toBe(false);
    expect(codex({ CODEX_HOME: 'codex' })).toBe(false);
  });
});
