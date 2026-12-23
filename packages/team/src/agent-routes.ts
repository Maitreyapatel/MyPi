// The routes of Your MyPi (0.35, STEP3 A1): the page, each team's switch and the rules. Reading and
// the page's text are for a paired browser too; who gets what is chosen at this computer only
// (`OPS` in packages/remote/src/ops.ts), and never by an agent.
import {
  AGENT_USES,
  cleanLines,
  EVERYONE,
  findSecret,
  LIMITS,
  UserError,
  type AgentAllow,
  type AgentUse,
  type MyPiAllowView,
  type MyPiOpens,
  type MyPiProjectView,
} from '@mypi/shared';
import {
  allowed,
  allowView,
  agentView,
  findPerson,
  findProject,
  findTeam,
  forgetOpened,
  knownTeams,
  openedElsewhere,
  opens,
  pageOf,
  rulePlace,
  rulesFor,
  stamp,
  teamPeople,
  unsentProblem,
  useOf,
  writeAgent,
} from './agent.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';

type Body = Record<string, unknown>;
const bad = (message: string, fix?: string) => new UserError(message, fix, 'BAD_REQUEST');
/** An agent never changes what your MyPi may tell a teammate. */
const personOnly = (b: Body) => {
  if (b.agent !== undefined && b.agent !== null)
    throw bad(
      'Only you change your page and your rules.',
      'Run `mypi team agent` yourself, in a terminal.',
    );
};
const named = (b: Body, key: string): string => {
  const value = b[key];
  if (typeof value !== 'string' || !value.trim()) throw bad(`Missing "${key}".`);
  return value.trim();
};
const optional = (b: Body, key: string): string | undefined =>
  b[key] === undefined || b[key] === null || b[key] === '' ? undefined : named(b, key);
/** A yes or no, or `undefined` when the call says neither. */
const yes = (b: Body, key: string): boolean | undefined => {
  if (b[key] === undefined) return undefined;
  if (typeof b[key] !== 'boolean') throw bad(`"${key}" is true or false.`);
  return b[key];
};

/**
 * The page as it is kept: cleaned of what nobody sees, and refused when it is too long or holds a
 * secret, naming the line. The whole text is judged too, as the server judges it: a secret can
 * start on one line and end on the next.
 */
export function pageText(raw: string): string {
  const text = cleanLines(raw);
  if (text.length > LIMITS.agentPage)
    throw bad(
      `Your page has ${text.length.toLocaleString('en-US')} characters. It can have ${LIMITS.agentPage.toLocaleString('en-US')}.`,
      'Shorten it, then save again.',
    );
  if (!findSecret(text)) return text;
  const lines = text.split('\n');
  const alone = lines.findIndex((line) => findSecret(line));
  const at =
    alone >= 0 ? alone : lines.findIndex((_, i) => findSecret(lines.slice(0, i + 1).join('\n')));
  const secret = findSecret(alone >= 0 ? lines[alone]! : text);
  throw bad(
    `Not saved: line ${at + 1} seems to contain ${secret}.`,
    'Take it out, then save again.',
  );
}

/** What a rule about one more person says it did, and what it opens. */
export interface AllowAnswer extends Unsent {
  rule: MyPiAllowView;
  opens: MyPiOpens;
  /** False for a preview: nothing was changed. */
  saved: boolean;
  /** Who gets an answer from the project without this rule. */
  use: AgentUse;
  /** The team's name, and whether your MyPi is on there. */
  team: string;
  on: boolean;
}
export interface UseAnswer extends Unsent {
  project: MyPiProjectView;
  /** People who still get more from it, by a rule of their own. */
  still: MyPiAllowView[];
}

/** How long a change waits to hear whether the server has it. Without an answer it is on its way. */
const HEARD_MS = 2000;
/** What a change says besides: it holds here, and did not reach the server, with what to do. */
export interface Unsent {
  unsent?: { text: string; fix: string };
}

export function agentRoutes(
  host: TeamHost,
  sync: TeamSync,
  onChange: () => Promise<void> | void = () => {},
) {
  const { routes } = host;
  /**
   * The server hears of a change at once: it refuses a computer whose rules are older. What it says comes
   * back with the answer, so a person who turned something off knows when that did not get there.
   */
  const changed = async (): Promise<Unsent> => {
    // A push that runs already has nothing of what was written since it began: another follows it.
    const push = async () => {
      for (let i = 0; i < 2 && sync.api; i++) await sync.push();
    };
    const told = Promise.all([onChange(), push()]).catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([told, new Promise((resolve) => (timer = setTimeout(resolve, HEARD_MS)))]);
    clearTimeout(timer);
    host.emit('team.changed', {});
    const unsent = unsentProblem(sync);
    return unsent ? { unsent } : {};
  };
  /** The team a rule is for: the project's own, else the one named, else your only one. */
  const teamFor = (b: Body, project: ReturnType<typeof findProject>) => {
    const asked = optional(b, 'team');
    if (project.personal || !project.team) return findTeam(sync, asked);
    const own = knownTeams(sync).find((t) => t.id === project.team);
    if (!own)
      throw bad(
        `You are a guest in ${project.name}, not in its team.`,
        'A rule is for people of a team you are in.',
      );
    if (asked && findTeam(sync, asked).id !== own.id)
      throw bad(
        `${project.name} is a project of ${own.name}.`,
        'A team never gets anything from another team’s project.',
      );
    return own;
  };

  routes.set('/team/agent', (b) => agentView(sync, optional(b, 'team')));
  routes.set('/team/agent/page', async (b) => {
    personOnly(b);
    if (typeof b.text !== 'string') throw bad('Missing "text".');
    writeAgent(sync, { what: 'page', text: pageText(b.text) });
    return { page: pageOf(sync), stamp: stamp(sync), ...(await changed()) };
  });
  routes.set('/team/agent/switch', async (b) => {
    personOnly(b);
    const team = findTeam(sync, optional(b, 'team'));
    const now = rulesFor(sync, team.id);
    const next = {
      on: yes(b, 'on') ?? now.on,
      answers: yes(b, 'answers') ?? now.answers,
      code: yes(b, 'code') ?? now.code,
      work: yes(b, 'work') ?? now.work,
    };
    writeAgent(sync, { what: 'team', team: team.id, ...next });
    return { ...team, ...next, ...(await changed()) };
  });
  routes.set('/team/agent/use', async (b): Promise<UseAnswer> => {
    personOnly(b);
    const project = findProject(sync, named(b, 'project'));
    const use = AGENT_USES.find((u) => u === b.use);
    if (!use) throw bad('Choose people, team, ask or never.');
    // Kept for later, this would open the project the day it moves into a team.
    if (project.personal && (use === 'people' || use === 'team'))
      throw bad(
        `${project.name} is in your private workspace, so no team has it.`,
        'Choose ask or never, or share the project with a team first.',
      );
    writeAgent(sync, { what: 'project', project: project.key, use });
    const heard = await changed();
    return {
      ...heard,
      project: {
        key: project.key,
        name: project.name,
        use: useOf(sync, project.key),
        chosen: true,
      },
      still:
        use === 'never'
          ? []
          : allowed(sync)
              .filter((rule) => rule.project === project.key)
              .map((rule) => allowView(sync, rule, []))
              .filter((rule) => rule.holds),
    };
  });
  routes.set('/team/agent/allow', async (b): Promise<AllowAnswer> => {
    personOnly(b);
    const project = findProject(sync, named(b, 'project'));
    const team = teamFor(b, project);
    const wanted = named(b, 'person');
    const people = await teamPeople(sync, team.id);
    const person = wanted === EVERYONE ? EVERYONE : findPerson(people, wanted, team.name).id;
    const rule: AgentAllow = {
      what: 'allow',
      team: team.id,
      person,
      project: project.key,
      notes: yes(b, 'notes') ?? true,
      about: yes(b, 'about') ?? false,
      at: 0,
    };
    if (!rule.notes && !rule.about) throw bad('Say what to open: notes, or notes about you.');
    if (!rulePlace(sync, rule))
      throw bad(
        `Only you are in ${project.name}, so name one person.`,
        'It is in your private workspace.',
      );
    if (useOf(sync, project.key) === 'never')
      throw bad(
        `${project.name} is set to never, so nothing of it can be opened.`,
        `Change that first: \`mypi team agent use ${project.name} ask\`.`,
      );
    const preview = yes(b, 'preview') === true;
    let heard: Unsent = {};
    if (!preview) {
      const { at: _, ...record } = rule;
      rule.at = writeAgent(sync, record);
      heard = await changed();
    }
    return {
      ...heard,
      rule: allowView(sync, rule, people),
      opens: opens(sync, rule),
      saved: !preview,
      use: useOf(sync, project.key),
      team: team.name,
      on: rulesFor(sync, team.id).on,
    };
  });
  /** Rules that open more and were made on another computer, for Today; `dismiss`: one was seen. */
  routes.set('/team/agent/opened', (b) => {
    personOnly(b);
    if (b.dismiss !== undefined) forgetOpened(sync, named(b, 'dismiss'));
    return { opened: openedElsewhere(sync) };
  });
  // Taking a rule back needs no server, and works for someone who has left the team.
  routes.set('/team/agent/disallow', async (b) => {
    personOnly(b);
    const wanted = named(b, 'person');
    const place = named(b, 'project').toLowerCase();
    const team = optional(b, 'team');
    const teamId = team ? findTeam(sync, team).id : null;
    const rules = allowed(sync).filter((rule) => !teamId || rule.team === teamId);
    const views = await Promise.all(
      rules.map(async (rule) => ({
        rule,
        view: allowView(sync, rule, await teamPeople(sync, rule.team)),
      })),
    );
    const names = (view: MyPiAllowView) => {
      const name = view.name.toLowerCase();
      return [view.person.toLowerCase(), name, name.split(/\s+/)[0]];
    };
    const found = views.filter(
      ({ view }) =>
        (wanted === EVERYONE || view.person === EVERYONE
          ? view.person === wanted
          : names(view).includes(wanted.toLowerCase())) &&
        (view.project.toLowerCase() === place ||
          view.project.toLowerCase().endsWith(`/${place}`) ||
          view.projectName.toLowerCase() === place),
    );
    if (!found.length)
      throw bad('You have no such rule.', 'See the ones you have with `mypi team agent`.');
    if (found.length > 1)
      throw bad(
        'More than one rule fits that.',
        `Use an id and an address, or add --team NAME: ${found.map(({ view }) => `${view.person} (${view.name}), ${view.project}`).join('; ')}.`,
      );
    const { rule, view } = found[0]!;
    const { at: _, ...record } = rule;
    writeAgent(sync, record, true);
    return { rule: view, ...(await changed()) };
  });
}
