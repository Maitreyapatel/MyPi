// The three first steps with MyPi (0.32), worded once for every place that shows them: Today's Get
// started, `mypi status`, the installer's last lines and the Get started guide (tests check the
// last two). Also copied into MyPi Cloud (its Get started uses the same words), so it imports only
// types. The ids are the protocol's: `connect` and `research` took on the new steps' meaning.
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
const IN_REPO = 'in a repository';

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
      id: 'connect',
      label: 'An agent to do the work',
      how: `MyPi uses Claude Code or Codex when you are signed in to one, or Pi with a model. For Pi, run \`${c}\` and type \`/login\`.`,
      commands: [{ command: 'claude auth login' }, { command: 'codex login' }],
      doc: 'get-started',
    },
    {
      id: 'research',
      label: 'Pick a repository and a goal',
      how: 'MyPi finds goals it can measure, shows their noise, and starts a small run.',
      commands: [{ command: `${c} try`, where: IN_REPO }],
      doc: 'get-started',
    },
  ];
}

/**
 * What makes someone's MyPi answer teammates (0.35.1): for a person in a team, on Today of their computers and of
 * MyPi Cloud. Turned on without a note in a shared project it passes every question on, and nobody new
 * would guess why. It is done once a teammate can get an answer.
 */
export const askedStep = (command: string) => ({
  id: 'asked' as const,
  label: 'Let teammates ask you',
  how: 'Your MyPi answers from your notes in the projects you share. What it cannot answer comes to you.',
  commands: [
    // First the note: what is shared by hand goes at once, and a later one after a while.
    {
      command: `${command} remember "Staging runs on port 4310"`,
      where: `${IN_REPO}: what they would ask you`,
    },
    { command: `${command} team share`, where: 'there too: it shows what goes, and asks' },
    { command: `${command} team agent on` },
  ] satisfies QuickCommand[],
  doc: 'team',
});
