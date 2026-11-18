import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { quickstart } from '@mypi/shared';

// The six first steps are worded once (packages/shared/src/quickstart.ts). The guide and the
// installer say them too; these checks keep the commands the same in all three.
const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
/** The lines inside the guide's ```sh blocks. */
const shellLines = (text: string) =>
  [...text.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) => m[1]!.trim().split('\n'));

describe('the six first steps', () => {
  const steps = quickstart('mypi', 'https://cloud.orqira.dev/install.sh');
  it('are the six the guide is built around, in order', () => {
    expect(steps.map((s) => s.label)).toEqual([
      'Install',
      'Start a session',
      'Learn something',
      'Set up the cloud and invite a teammate',
      'Connect Claude Code or Codex',
      'Try a research run',
    ]);
    const guide = read('docs/user/get-started.md');
    const headings = [...guide.matchAll(/^## (\d)\. (.+)$/gm)].map((m) => m[2]);
    expect(headings).toEqual(steps.map((s) => s.label));
  });

  it('give the guide every command, in a block with a Copy button', () => {
    const lines = shellLines(read('docs/user/get-started.md'));
    for (const step of steps)
      for (const { command } of step.commands) expect(lines, step.id).toContain(command);
  });

  it('end the installer with a command for each step after the install', () => {
    const tail = read('scripts/install.sh')
      .split('Next steps')[1]!
      .replace(/\$command_name/g, 'mypi');
    for (const step of steps.filter((s) => s.id !== 'install' && s.id !== 'cloud'))
      expect(tail, step.id).toContain(step.commands[0]!.command);
    expect(tail).toContain('mypi login');
  });
});
