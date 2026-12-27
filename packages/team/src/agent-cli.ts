// `mypi team agent …` (0.35, STEP3 A1, A7): Your MyPi from the terminal: your page, the switch for
// each team, and the rules for who gets what.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  AGENT_USES,
  ago,
  dayHere,
  EVERYONE,
  truncate,
  UserError,
  type AgentUse,
  type MyPiAllowView,
  type MyPiOpens,
  type MyPiProjectView,
  type MyPiView,
} from '@mypi/shared';
import type { AllowAnswer, Unsent, UseAnswer } from './agent-routes.js';
import type { Cli } from './cli.js';
import { readLink } from './credentials.js';

/** Who gets an answer from a project, as the pages and the terminal say it. */
export const USE_WORDS: Record<AgentUse, string> = {
  people: 'its people',
  team: 'anyone in the team',
  ask: 'ask me first',
  never: 'never',
};
/** The line above your page while you edit it. It is taken out again before the page is saved. */
export const PAGE_NOTE =
  "> Teammates' answers can use this page. Leave out anything they should not learn. (This line is not saved.)";

const day = (at: number | null) => (at ? dayHere(at) : 'no date   ');
/** What a rule is about, in a few words. */
const what = (rule: MyPiAllowView) =>
  [
    ...(rule.notes ? [`private notes and session summaries of ${rule.projectName}`] : []),
    ...(rule.about ? ['notes about you'] : []),
  ].join(', and ');
const projectLines = (projects: MyPiProjectView[]) =>
  projects.map((p) => `  ${p.name.padEnd(24)} ${USE_WORDS[p.use]}`);

/**
 * What your MyPi may do in a team that you just turned it on for (0.35.5). It is more than answering, and nobody
 * should learn that from what it did.
 */
function mayLine(team: MyPiView['teams'][number], command: string): string[] {
  const may = [
    ...(team.answers ? ['answer questions'] : []),
    ...(team.code ? ['look in your code'] : []),
    ...(team.work ? ['take on work that you approve'] : []),
  ];
  const last = may.pop();
  if (!last) return [];
  return [
    `It may ${may.length ? `${may.join(', ')} and ` : ''}${last}. See and change that: \`${command} team agent\`.`,
  ];
}
/** The page, each team's switch and the rules, as `mypi team agent` prints them. */
export function agentLines(view: MyPiView, command = 'mypi'): string[] {
  const lines = view.page
    ? [
        `Your page (saved ${ago(view.page.at)}, ${view.page.text.length.toLocaleString('en-US')} characters):`,
        ...view.page.text.split('\n').map((line) => (line ? `  ${line}` : '')),
      ]
    : [
        'You have no page yet.',
        `Write one with \`${command} team agent edit\`, or start from a draft: \`${command} team agent draft\`.`,
      ];
  for (const team of view.teams) {
    const does = [
      ...(team.answers ? ['answers questions'] : []),
      ...(team.code ? ['looks in your code'] : []),
      ...(team.work ? ['takes on work'] : []),
    ];
    lines.push(
      '',
      team.on
        ? `${team.name}: on (${does.join(', ') || 'nothing ticked'})`
        : `${team.name}: off. Turn it on: \`${command} team agent on${view.teams.length > 1 ? ` --team ${team.name.includes(' ') ? JSON.stringify(team.name) : team.name}` : ''}\`.`,
    );
    lines.push(...projectLines(team.projects));
    if (team.allow.length) lines.push('  Who gets more:');
    for (const rule of team.allow)
      lines.push(
        `    ${rule.name}${rule.person === EVERYONE ? '' : ` (${rule.person})`}: ${what(rule)}${rule.holds ? '' : ' (opens nothing now)'}`,
      );
  }
  if (view.own.length) lines.push('', 'Your private workspace:', ...projectLines(view.own));
  if (!view.synced) lines.push('', 'Your page and rules stay on this computer.');
  const missing = missingLines(view);
  if (missing.length) lines.push('', ...missing);
  return lines;
}
/** What keeps your MyPi from answering from this computer now, with what to do about each. */
export const missingLines = (view: MyPiView): string[] => {
  const lines = (view.ready?.lines ?? [])
    .filter((line) => !line.ok)
    .map((line) => [line.text, line.fix].filter(Boolean).join(' '));
  // While it is off everywhere nothing else is told of it, and the server may not know that it is off.
  return [...new Set([...unsentLines(view), ...lines])];
};
/** That what you changed did not reach your server, with what to do. */
const unsentLines = ({ unsent }: Pick<MyPiView, 'unsent'> | Unsent): string[] =>
  unsent ? [`${unsent.text} ${unsent.fix}`] : [];
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Everything a rule opens, for the person to read before they say yes. */
export function opensLines(opened: MyPiOpens, rule: MyPiAllowView): string[] {
  const lines: string[] = [];
  if (rule.notes) {
    lines.push(
      `${count(opened.notes.length, 'private note', 'private notes')} of ${rule.projectName}${opened.notes.length ? ':' : '.'}`,
      ...opened.notes.map((note) => `  #${note.id} ${note.text}`),
      `${count(opened.summaries.length, 'session summary', 'session summaries')} of ${rule.projectName}${opened.summaries.length ? ':' : '.'}`,
      ...opened.summaries.map(
        (s) =>
          `  ${day(s.at)} ${[s.goal, truncate(s.summary.replace(/\s+/g, ' '), 200)].filter(Boolean).join(': ')}`,
      ),
    );
  }
  if (rule.about)
    lines.push(
      `${count(opened.about.length, 'note', 'notes')} about you${opened.about.length ? ':' : '.'}`,
      ...opened.about.map((note) => `  #${note.id} ${note.text}`),
    );
  return lines;
}

/** Text from the person's own editor. The file is theirs alone, and `done` removes it. */
export function editText(text: string, env: NodeJS.ProcessEnv = process.env) {
  const editor = env.EDITOR?.trim();
  if (!editor)
    throw new UserError(
      'No editor is set.',
      'Set EDITOR to your editor, or give a file: `mypi team agent edit --file FILE`.',
    );
  const folder = mkdtempSync(join(tmpdir(), 'mypi-page-'));
  const file = join(folder, 'your-page.txt');
  const done = () => rmSync(folder, { recursive: true, force: true });
  writeFileSync(file, `${PAGE_NOTE}\n\n${text}\n`, { mode: 0o600 });
  // Through a shell, as git does: EDITOR may hold arguments (`code --wait`).
  const ran = spawnSync('sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit', env });
  if (ran.error || ran.status !== 0) {
    done();
    throw new UserError(
      'Your editor ended with an error, so nothing was saved.',
      'Check EDITOR, then try again.',
    );
  }
  const edited = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== PAGE_NOTE)
    .join('\n')
    .trim();
  return { text: edited, file, done };
}
async function standardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}
async function savePage(cli: Cli, text: string) {
  const { page, unsent } = await cli.call<{ page: { text: string } | null } & Unsent>(
    '/team/agent/page',
    { text },
  );
  for (const line of unsentLines({ unsent: unsent ?? null })) cli.out(line);
  cli.out(
    page
      ? `Saved your page (${page.text.length.toLocaleString('en-US')} characters). Teammates' answers can use it.`
      : 'Saved. Your page is empty now, so nothing uses it.',
  );
}
/** Edit in the person's editor, then save; a text that is refused is kept for another try. */
async function editPage(cli: Cli, text: string, draft: { replaces: boolean } | null) {
  const edited = editText(text);
  if (!draft && edited.text === text.trim()) {
    edited.done();
    return cli.out('Nothing changed.');
  }
  if (draft) {
    const question = draft.replaces
      ? 'Save this in place of the page you have?'
      : 'Save this as your page?';
    if (!(await cli.confirm(question, cli.flags.values.has('yes')))) {
      cli.out(`Nothing saved. Your text is in ${edited.file}.`);
      return;
    }
  }
  try {
    await savePage(cli, edited.text);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const fix = (error as { fix?: string }).fix;
    throw new UserError(
      error.message,
      `${fix ? `${fix} ` : ''}Your text is kept in ${edited.file}.`,
    );
  }
  edited.done();
}

const terminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
/**
 * `mypi team agent [on|off|edit|draft|use|allow|disallow]`. What opens something is only for a
 * person at a terminal, as `mypi evidence choose` is: a teammate's words may have reached the agent
 * that runs the command. Closing works from anywhere.
 */
export async function agentCli(cli: Cli, atTerminal: () => boolean = terminal) {
  const { flags } = cli;
  const [act = 'show', ...rest] = flags.positionals;
  const team = cli.flag('team');
  const named = team ? { team } : {};
  const usage = (text: string) => new UserError(`Usage: ${cli.command} team agent ${text}`);
  const personOnly = () => {
    if (!atTerminal())
      throw new UserError(
        'Only you open something to teammates, in a terminal.',
        `Run \`${cli.command} team agent ${act}\` there. Closing works from anywhere.`,
      );
  };
  if (!(await readLink(cli.state)))
    throw new UserError(
      'This computer is not signed in.',
      `Run \`${cli.command} login\`, or \`${cli.command} team join LINK\` with a teammate's invite link.`,
    );
  switch (act) {
    case 'show': {
      const view = await cli.call<MyPiView>('/team/agent', named);
      return cli.emit(flags, view, () => agentLines(view, cli.command));
    }
    case 'on':
    case 'off': {
      if (act === 'on') personOnly();
      const now = await cli.call<{ name: string; on: boolean }>('/team/agent/switch', {
        ...named,
        on: act === 'on',
      });
      cli.emit(flags, now, () => `${now.on ? 'On' : 'Off'} for ${now.name}.`);
      if (flags.json) return;
      // Off everywhere, nothing here needs MyPi to run while nobody is at the computer.
      const view = await cli.call<MyPiView>('/team/agent', {});
      const team = view.teams.find((t) => t.on && t.name === now.name);
      if (now.on && team) for (const line of mayLine(team, cli.command)) cli.out(line);
      for (const line of now.on ? missingLines(view) : unsentLines(view)) cli.out(line);
      if (now.on || !view.teams.some((t) => t.on)) await cli.stayUp?.(now.on);
      return;
    }
    case 'edit': {
      const file = cli.flag('file');
      if (file && file !== '-') return savePage(cli, readFileSync(resolve(file), 'utf8'));
      if (file === '-' || !process.stdin.isTTY) return savePage(cli, await standardInput());
      const { page } = await cli.call<MyPiView>('/team/agent', {});
      return editPage(cli, page?.text ?? '', null);
    }
    case 'draft': {
      cli.out('Writing a draft from your notes, your last 30 days of sessions and your projects…');
      const draft = await cli.call<{ text: string; teams: string[] }>(
        '/team/agent/draft',
        {},
        180_000,
      );
      if (draft.teams.length > 1)
        cli.out(
          `One page is used in all your teams (${draft.teams.join(', ')}). Leave out what one should not learn of another.`,
        );
      if (!process.stdin.isTTY || !process.env.EDITOR) {
        cli.out(`\n${draft.text}\n`);
        return cli.out(
          `Nothing is saved. Save your own version with \`${cli.command} team agent edit --file FILE\`.`,
        );
      }
      const { page } = await cli.call<MyPiView>('/team/agent', {});
      return editPage(cli, draft.text, { replaces: !!page });
    }
    case 'use': {
      const use = rest.at(-1);
      const project = rest.slice(0, -1).join(' ');
      if (!project || !(AGENT_USES as readonly string[]).includes(use ?? ''))
        throw usage(`use PROJECT ${AGENT_USES.join('|')}`);
      if (use !== 'never') personOnly();
      const done = await cli.call<UseAnswer>('/team/agent/use', { project, use });
      return cli.emit(flags, done, () => [
        `${done.project.name}: ${USE_WORDS[done.project.use]}.`,
        ...unsentLines(done),
        // "Ask me first" is for everyone but the people you made a rule for.
        ...(done.project.use === 'ask'
          ? done.still.map(
              (rule) =>
                `${rule.name} still gets ${what(rule)}, by a rule. Take it back: \`${cli.command} team agent disallow ${rule.person} --project ${rule.project}\`.`,
            )
          : []),
      ]);
    }
    case 'allow': {
      const project = cli.flag('project');
      const person = rest.join(' ');
      if (!person || !project) throw usage('allow NAME --project NAME [--about-me]');
      personOnly();
      const body = { ...named, person, project, about: flags.values.has('about-me') };
      const look = await cli.call<AllowAnswer>('/team/agent/allow', { ...body, preview: true });
      const { rule } = look;
      if (!flags.json) {
        cli.out(
          `${rule.name}${rule.person === EVERYONE ? '' : ` (${rule.person})`} would get answers from these, without you:`,
        );
        cli.out(opensLines(look.opens, rule).join('\n'));
        if (look.opens.shared)
          cli.out(
            `And ${count(look.opens.shared, 'note', 'notes')} you shared in ${rule.projectName}, which its people have.`,
          );
        cli.out('What you add there later is opened too.');
        if (look.opens.personal)
          cli.out(
            `${count(look.opens.personal, 'more private note', 'more private notes')} of ${rule.projectName} ${look.opens.personal === 1 ? 'looks personal: it opens' : 'look personal: they open'} only with --about-me.`,
          );
        if (!rule.about) cli.out('Notes about you stay closed (--about-me opens them).');
        if (look.use === 'ask') cli.out(`For everyone else, ${rule.projectName} asks you first.`);
        if (!look.on) cli.out(`Your MyPi is off for ${look.team}, so nothing goes yet.`);
      }
      if (!(await cli.confirm(`Open these to ${rule.name}?`, flags.values.has('yes'))))
        return cli.out('Nothing changed. Run it again with --yes to answer yes.');
      const done = await cli.call<AllowAnswer>('/team/agent/allow', {
        ...body,
        person: rule.person,
        project: rule.project,
      });
      return cli.emit(flags, done, () => [
        `Done. ${rule.name} gets more from ${rule.projectName}.`,
        ...unsentLines(done),
      ]);
    }
    case 'disallow': {
      const project = cli.flag('project');
      const person = rest.join(' ');
      if (!person || !project) throw usage('disallow NAME --project NAME');
      const done = await cli.call<{ rule: MyPiAllowView } & Unsent>('/team/agent/disallow', {
        ...named,
        person,
        project,
      });
      return cli.emit(flags, done, () => [
        `Done. ${done.rule.name} no longer gets more from ${done.rule.projectName}.`,
        ...unsentLines(done),
      ]);
    }
  }
  throw usage('[on|off|edit|draft|use|allow|disallow]');
}
