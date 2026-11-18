// The six first steps with MyPi, worded once for every place that shows them: Home's Get started,
// `mypi status`, the installer's last lines and the Get started guide (tests check the last two).
// Also copied into MyPi Cloud (its Get started uses the same words), so it imports only types.
import type { ProgressStep } from '@mypi/protocol';

export type QuickStepId = ProgressStep;
/** A command to copy as it is; `where` says where to run it when that matters. */
export interface QuickCommand {
  command: string;
  where?: string;
}
export interface QuickStep {
  id: QuickStepId;
  label: string;
  /** One or two sentences: what the step does and anything to type after the command. */
  how: string;
  commands: QuickCommand[];
  /** The guide page with more (docs/user/NAME.md). */
  doc: string;
}
const IN_PROJECT = 'in a project folder';

/** The steps, for a MyPi called `command` that installs with `install` (an install.sh address). */
export function quickstart(command: string, install: string): QuickStep[] {
  const c = command;
  return [
    {
      id: 'install',
      label: 'Install',
      how: 'One line. It checks the download and finds Node 24.',
      commands: [{ command: `curl -fsSL ${install} | sh` }],
      doc: 'install',
    },
    {
      id: 'session',
      label: 'Start a session',
      how: 'The first time, type `/login` and pick OpenAI → Sign in with ChatGPT, or another provider.',
      commands: [{ command: c, where: IN_PROJECT }],
      doc: 'get-started',
    },
    {
      id: 'learn',
      label: 'Learn something',
      how: 'Tell MyPi something worth keeping, then ask for it back. It also learns by itself when a session goes quiet.',
      commands: [
        { command: `${c} remember "We deploy on Tuesdays"`, where: IN_PROJECT },
        { command: `${c} recall "deploy"`, where: IN_PROJECT },
      ],
      doc: 'memory',
    },
    {
      id: 'cloud',
      label: 'Set up the cloud and invite a teammate',
      how: 'Sign in to MyPi Cloud, make a team, move this project into it, and make an invite link to send.',
      commands: [
        { command: `${c} login` },
        { command: `${c} team create "My team"` },
        { command: `${c} team share --team "My team"`, where: IN_PROJECT },
        { command: `${c} team invite`, where: IN_PROJECT },
      ],
      doc: 'team',
    },
    {
      id: 'connect',
      label: 'Connect Claude Code or Codex',
      how: 'Your notes and MyPi’s tools in Claude Code and Codex, and MyPi learns from their sessions.',
      commands: [{ command: `${c} connect` }],
      doc: 'other-agents',
    },
    {
      id: 'research',
      label: 'Try a research run',
      how: 'An agent agrees on a goal and a number with you, then tries changes in its own copies and keeps what helps.',
      commands: [{ command: `${c} research setup "make the tests faster"`, where: IN_PROJECT }],
      doc: 'research',
    },
  ];
}
