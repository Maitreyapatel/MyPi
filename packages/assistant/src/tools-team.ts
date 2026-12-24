// `ask_teammate` (0.35, STEP3 A7): Ask MyPi writes a question for a teammate's MyPi, and the person
// sends it with a click, or does not. A model never sends one: what it read may have led it to ask.
import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  agentLine,
  ASK_ONLY_WHEN,
  cleanLines,
  findSecret,
  THREAD_LIMITS,
  UserError,
  type Named,
  type ThreadPeople,
  type ThreadPerson,
} from '@mypi/shared';
import type { Undo } from './actions.js';
import { toolText, type TurnEnv } from './tools-memory.js';
import type { Call } from './tools-research.js';

interface Found {
  person: ThreadPerson;
  team: Named;
}
/** The one teammate a name stands for: by their whole name, else by their first. */
function findTeammate(teams: ThreadPeople[], wanted: string, inTeam?: string): Found {
  const name = wanted.trim().toLowerCase();
  const team = inTeam?.trim().toLowerCase();
  const everyone = teams
    .filter((t) => !team || t.team.name.toLowerCase() === team || t.team.id === inTeam)
    .flatMap(({ team, people }) =>
      people.filter((p) => !p.you).map((person) => ({ person, team })),
    );
  const whole = everyone.filter(
    ({ person }) => person.name.toLowerCase() === name || person.id === wanted.trim(),
  );
  const found = whole.length
    ? whole
    : everyone.filter(({ person }) => person.name.toLowerCase().split(/\s+/)[0] === name);
  if (found.length === 1) return found[0]!;
  const who = (list: Found[]) =>
    list
      .map(({ person, team }) => `${agentLine(person.name)} (${agentLine(team.name)})`)
      .join(', ');
  if (found.length)
    throw new UserError(
      `More than one person fits ${agentLine(wanted)}: ${who(found)}. Give the whole name, and the team.`,
    );
  throw new UserError(
    everyone.length
      ? `Nobody in the person's teams is called ${agentLine(wanted)}. There are: ${who(everyone)}.`
      : 'The person has no teammates here yet.',
  );
}
/** The person clicked: the question goes, in their name. */
export async function applyTeam(
  call: Call,
  op: { op: string } & Record<string, unknown>,
): Promise<{ summary: string; undo: Undo; thread: string }> {
  const { op: _op, ...body } = op;
  const { id, person, sent } = (await call('/threads/ask', body)) as {
    id: string;
    person: string;
    sent: boolean;
  };
  return {
    summary: sent
      ? `Asked ${person}'s MyPi`
      : `Asked ${person}'s MyPi: it goes when your server answers`,
    undo: null,
    thread: id,
  };
}
export function askTeammateTool(call: Call, env: () => TurnEnv) {
  return defineTool({
    name: 'ask_teammate',
    label: 'Ask a teammate',
    description:
      `Write a question for a teammate's MyPi, for the person to send with one click. ${ASK_ONLY_WHEN} ` +
      'Nothing is sent before the click, and the answer comes on a page of its own, not here. ' +
      'Put into the question only what the teammate may read: never a private note.',
    parameters: Type.Object({
      person: Type.String({ minLength: 1, maxLength: 200, description: "The teammate's name." }),
      question: Type.String({ minLength: 1, maxLength: THREAD_LIMITS.text }),
      project: Type.Optional(
        Type.String({ maxLength: 300, description: 'The project it is about, when there is one.' }),
      ),
      team: Type.Optional(Type.String({ maxLength: 200, description: 'Which team, when needed.' })),
    }),
    async execute(_call, p) {
      const { teams } = (await call('/threads/people', {})) as { teams: ThreadPeople[] };
      const { person, team } = findTeammate(teams, p.person, p.team);
      if (!person.on)
        throw new UserError(
          `${agentLine(person.name)}'s MyPi is not answering in this team yet.`,
          'That person turns it on with `mypi team agent on`.',
        );
      const question = cleanLines(p.question).trim();
      const secret = findSecret(question);
      if (!question) throw new UserError('Write the question.');
      if (secret) throw new UserError(`The question seems to contain ${secret}. Take it out.`);
      const e = env();
      // A question written again replaces the one that waits for the same person.
      for (const old of e.actions.list(e.chat)) {
        const op = old.payload.op as { person?: unknown } | undefined;
        if (old.status === 'proposed' && old.kind === 'team.ask' && op?.person === person.id)
          e.actions.set(old.id, 'dismissed');
      }
      const project = p.project?.trim();
      const action = e.actions.record({
        chat: e.chat,
        turn: e.turn,
        kind: 'team.ask',
        summary: `Ask ${person.name}'s MyPi${project ? ` about ${project}` : ''}`,
        status: 'proposed',
        payload: {
          tool: 'team',
          op: {
            op: 'ask',
            person: person.id,
            team: team.id,
            question,
            ...(project ? { project } : {}),
          },
          // All of it, as it will go: the person reads this before the click.
          detail: question,
        },
      });
      return toolText(
        `Shown to the person as action ${action.id}. It goes to ${agentLine(person.name)} only after their click.`,
      );
    },
  });
}
