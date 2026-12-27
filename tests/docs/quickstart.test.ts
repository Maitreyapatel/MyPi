import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { quickstart } from '@mypi/shared';

// The three first steps are worded once (packages/shared/src/quickstart.ts). The guide and the
// installer say them too; these checks keep the commands the same in all three.
const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
/** The lines inside the guide's ```sh blocks. */
const shellLines = (text: string) =>
  [...text.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) => m[1]!.trim().split('\n'));

describe('the three first steps', () => {
  const steps = quickstart('mypi', 'https://mypi.orqira.dev/install.sh');
  it('are the three the guide is built around, in order', () => {
    expect(steps.map((s) => s.label)).toEqual([
      'Install',
      'An agent to do the work',
      'Pick a repository and a goal',
    ]);
    // The protocol's ids: no new ones (0.32).
    expect(steps.map((s) => s.id)).toEqual(['install', 'connect', 'research']);
    const guide = read('docs/user/get-started.md');
    const headings = [...guide.matchAll(/^## (\d)\. (.+)$/gm)].map((m) => m[2]);
    expect(headings).toEqual(steps.map((s) => s.label));
  });

  it('give the guide every command, in a block with a Copy button', () => {
    const lines = shellLines(read('docs/user/get-started.md'));
    for (const step of steps)
      for (const { command } of step.commands) expect(lines, step.id).toContain(command);
  });

  it('end the installer with the next step, the browser view and the check', () => {
    const tail = read('scripts/install.sh')
      .split('Next steps')[1]!
      .replace(/\$command_name/g, 'mypi');
    // The agent's sign-in is its own program's: the installer points at `mypi try`, which says it.
    for (const step of steps.filter((s) => s.id === 'research'))
      expect(tail, step.id).toContain(step.commands[0]!.command);
    for (const command of ['mypi login', 'mypi ui', 'mypi doctor']) expect(tail).toContain(command);
    // It is the last thing someone reads who was invited to a team's own server (0.35.5).
    expect(tail).toContain('mypi team login ADDRESS');
  });
});
