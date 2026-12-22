import type { EvidencePost } from '@mypi/memory';
import { pullLink, serverText, UserError, type CardStatus } from '@mypi/shared';
import type { EvidenceChoice, EvidenceSent } from '@mypi/team';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import type { EvidenceAnswer } from '../daemon/evidence-route.js';
import { emit, flag, out, parseFlags, type Flags } from '../output.js';
import { COMMAND } from '../version.js';

/** What `/evidence/get` answers where the team plugin runs (0.33): the answer, and the last post. */
type Answer = EvidenceAnswer & {
  choice?: EvidenceChoice;
  posted?: {
    state: string;
    status: CardStatus | null;
    pr: number | null;
    url: string | null;
    marked: boolean;
  } | null;
};
type PostAnswer = EvidenceSent & { choice: EvidenceChoice };

/** Only a person at a terminal answers the question or posts: never an agent, never a script. */
export const terminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

/**
 * `mypi evidence` (0.33, STEP1 E2 and E4): the card of the work on this branch, as markdown. In a
 * terminal, it also posts the card on the pull request, where the person said yes for the project;
 * the first time, it asks. `--print` and `--json` post nothing; neither does anything but a
 * terminal.
 */
export async function evidenceCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['print', 'yes', 'json']);
  if (flags.positionals[0] === 'choose') return chooseCommand(contexts, flags);
  if (flags.positionals[0] === 'repeat') {
    const { repeatCommand } = await import('./evidence-repeat.js');
    return repeatCommand(contexts, flags);
  }
  const usage = `Usage: ${COMMAND} evidence [--print] [--json] [--run NAME] [--session ID]`;
  const run = flag(flags, 'run');
  const session = flag(flags, 'session');
  if (
    flags.positionals.length ||
    (flags.values.has('run') && !run) ||
    (flags.values.has('session') && !session)
  )
    throw new UserError(usage);
  if (run && session) throw new UserError('Name a run or a session, not both.', usage);
  const context = await contexts.require(flag(flags, 'context'));
  const named = { ...(run ? { run } : {}), ...(session ? { session } : {}) };
  const answer = await call<Answer>(
    context,
    '/evidence/get',
    { cwd: process.cwd(), ...named },
    60_000,
  );
  if (flags.json)
    return out(
      JSON.stringify(
        {
          status: answer.status,
          why: answer.why,
          evidence: answer.evidence,
          // What the server last said of this card, once one was sent.
          ...(answer.posted ? { posted: answer.posted } : {}),
        },
        null,
        2,
      ),
    );
  // Nothing to show is no error: say why, and what makes evidence.
  if (!answer.evidence || !answer.card) return out(answer.summary.join(' '));
  out(answer.card.trimEnd());
  const choice = answer.choice;
  // `--print` shows the card only; an older background service knows nothing of posting.
  if (flags.values.has('print') || !choice) return;
  const off = offLine(choice);
  if (off !== undefined) return off && out(`\n${off}`);
  if (!terminal()) {
    // An agent, or a script: it never answers for the person, and never posts.
    if (choice.may === 'ask')
      out(
        `\nTo post this card on the pull request, run \`${COMMAND} evidence\` yourself in a terminal.`,
      );
    return;
  }
  if (choice.open) {
    const post = await ask();
    if (!post) return out(`Nothing was posted. Run \`${COMMAND} evidence\` again to answer.`);
    const chosen = await call<EvidenceChoice>(context, '/evidence/choose', {
      ...(choice.project ? { project: choice.project } : { cwd: process.cwd() }),
      post,
    });
    if (chosen.may === 'no') return out(offLine(chosen) || 'Nothing was posted.');
  }
  const sent = await call<PostAnswer>(
    context,
    '/evidence/post',
    { cwd: process.cwd(), ...named },
    90_000,
  );
  out(sentLines(sent, answer.evidence.repo).join('\n'));
  if (sent.state === 'refused' || (sent.state === 'held' && sent.why === 'not-valid'))
    process.exitCode = 1;
}

/** Why nothing is posted here, in one sentence; '' to say nothing; undefined when it may be. */
export function offLine(choice: Pick<EvidenceChoice, 'off' | 'choice'>): string | undefined {
  switch (choice.off) {
    case null:
      return undefined;
    case 'never':
      return choice.choice === 'never'
        ? `You chose never to post evidence for this project. Change it with \`${COMMAND} evidence choose ask\`.`
        : `Your setting evidence-post is never, so no card is posted. Change it with \`${COMMAND} evidence choose ask\`.`;
    case 'not-offered':
      return "Posting cards on pull requests is not set up on this project's MyPi server.";
    // Work that syncs to no MyPi server, or a folder with no remote: posting is not a thing here.
    default:
      return '';
  }
}

const ANSWERS: { post: EvidencePost; text: string }[] = [
  { post: 'always', text: 'Always: MyPi posts and updates the cards of this project by itself' },
  { post: 'ask', text: `Ask each time: MyPi posts only when you run \`${COMMAND} evidence\`` },
  { post: 'never', text: 'Never, for this project' },
];
/** What a card may also hold (0.34), said wherever a person chooses to post by itself. */
const NAMES_TEAM =
  'On a private repository, it may also name team rules for these files, and teammates.';
/** The one-time question for a project (T14). No answer, or one not on the list, posts nothing. */
export async function ask(): Promise<EvidencePost | null> {
  out('');
  out('Post this card on the pull request?');
  out('Everyone who can see the pull request can read the card.');
  out(
    'It holds check commands, numbers, short lines on what was tried, first lines of shared notes, and the paths of changed files.',
  );
  out(NAMES_TEAM);
  out("Your code, its changes, your sessions and the checks' output never leave this computer.");
  ANSWERS.forEach((a, i) => out(`  ${i + 1}) ${a.text}`));
  process.stdout.write(`Choose [1-${ANSWERS.length}]: `);
  const line = await new Promise<string>((resolve) => {
    process.stdin.once('data', (data) => resolve(String(data)));
    process.stdin.once('end', () => resolve(''));
  });
  process.stdin.pause();
  const picked = Number(line.trim());
  return Number.isInteger(picked) && picked >= 1 && picked <= ANSWERS.length
    ? ANSWERS[picked - 1]!.post
    : null;
}

/**
 * The address the server gave for a pull request, as a terminal shows it (0.33). The project's
 * own pull request as it is, so the terminal makes it a link. Anything else as plain text, with
 * no `https://` anywhere in it that a terminal would make a link of.
 */
export function addressLine(url: unknown, key: string | null | undefined): string | null {
  const text = serverText(url);
  if (!text) return null;
  return (
    pullLink(text, key) ??
    `MyPi's server gave another address, not this project's pull request: ${text.replace(/[a-z][\w+.-]*:\/\//gi, '')}`
  );
}

/** What became of a card the person posted, in their words. */
export function sentLines(sent: PostAnswer, key: string | null): string[] {
  switch (sent.state) {
    case 'posted':
      return [
        `${sent.same ? 'Already posted' : 'Posted'} on pull request ${sent.pr}: ${sent.status}.`,
        ...[addressLine(sent.url, key)].filter((line) => line !== null),
      ];
    case 'waiting':
      return ["No pull request for this branch yet. MyPi's server posts the card when one opens."];
    // The server's own sentence, as text: no control character reaches the terminal.
    case 'refused':
      return [serverText(sent.message) || "MyPi's server refused it, and gave no reason."];
    case 'held':
      switch (sent.why) {
        case 'no-code':
          return [
            "MyPi could not compare the card with this branch's code, so nothing was posted.",
          ];
        case 'not-valid':
          return [
            `Nothing was posted: ${serverText(sent.message) || 'the card is not one a server takes.'}`,
          ];
        case 'question':
          return [`Nothing was posted. Run \`${COMMAND} evidence\` in a terminal to answer first.`];
        default:
          return [offLine(sent.choice) || 'Nothing was posted.'];
      }
  }
}

/** `mypi evidence choose always|ask|never`: the person's answer for this project. */
async function chooseCommand(contexts: Contexts, flags: Flags) {
  const usage = `Usage: ${COMMAND} evidence choose always|ask|never`;
  const [, post, ...more] = flags.positionals;
  if (!post || more.length || !ANSWERS.some((a) => a.post === post)) throw new UserError(usage);
  if (!terminal())
    throw new UserError(
      'Only you answer this, in a terminal.',
      `Run \`${COMMAND} evidence choose ${post}\` there.`,
    );
  const context = await contexts.require(flag(flags, 'context'));
  const choice = await call<EvidenceChoice>(context, '/evidence/choose', {
    cwd: process.cwd(),
    post,
  });
  emit(flags, choice, () => {
    const said =
      post === 'always'
        ? 'MyPi now posts and updates the evidence cards of this project by itself. On a private repository, a card may name team rules and teammates.'
        : post === 'ask'
          ? `MyPi now posts this project's cards only when you run \`${COMMAND} evidence\`.`
          : 'MyPi will not post evidence for this project.';
    const off =
      post === 'never'
        ? ''
        : choice.off === 'no-server'
          ? 'This project does not sync to a MyPi server yet, so nothing is posted.'
          : choice.off === 'no-repository'
            ? 'This folder has no git remote, so it has no pull requests.'
            : offLine(choice);
    return off ? [said, off] : said;
  });
}
