// Threads in the terminal (0.35, STEP3 A7): `mypi team ask | request | threads | thread | reply`, and what
// a request's person does with it: `start | decline` (request-cli.ts).
import {
  ago,
  dayHere,
  hasLook,
  sourceWords,
  truncate,
  UserError,
  withoutHidden,
  type RequestView,
  type ThreadItem,
  type ThreadPage,
  type ThreadView,
} from '@mypi/shared';
import type { Cli } from './cli.js';
import { declineCli, planLines, shortId, startCli } from './request-cli.js';

/** How long `mypi team ask` waits for an answer, in seconds. */
const ASK_WAIT = 60;
const ASK_TURN = 10;
const day = (at: number | null) => (at ? dayHere(at) : 'no date');
/** A teammate's text on a terminal: its lines, with nothing that steers the screen. */
const lines = (text: string, indent = '  ') =>
  text.split('\n').map((line) => `${indent}${withoutHidden(line)}`);

const message = (m: ThreadView['messages'][number], t: ThreadView): string[] => [
  `${m.by}, ${ago(m.at)}${m.sending ? ' (on its way)' : ''}:`,
  ...lines(m.text),
  ...m.sources.map((s) => `    from ${sourceWords(s, m.mine ? 'your' : `${t.with.name}'s`)}`),
];
const quotes = (t: ThreadView) =>
  t.quotes.length
    ? [
        '',
        `${t.with.name} wrote these, which may answer it:`,
        ...t.quotes.map((q) => `  ${q.project}, ${day(q.at)}: ${withoutHidden(q.text)}`),
      ]
    : [];
/** What came of a question, as `mypi team ask` prints it. */
export function askedLines(t: ThreadView): string[] {
  const answer = t.messages.findLast((m) => !m.mine);
  if (t.state === 'answered' && answer) return message(answer, t);
  if (t.notSent) return [`Not sent: ${t.notSent.why}`];
  if (t.sending) return ['It goes when your server answers. You will see the answer in Today.'];
  return [
    `${t.words} You'll see the answer in Today.`,
    ...(t.state === 'waiting' ? quotes(t) : []),
  ];
}
/** One thread, whole. With the draft, or the plan of a request, only where the caller has it. */
export function threadLines(
  t: ThreadPage | ThreadView,
  command = 'mypi',
  plan: RequestView | null = null,
): string[] {
  const draft = 'draft' in t ? t.draft : null;
  const out = [
    `${t.mine ? `You asked ${t.with.name}` : `${t.with.name} asked you`} in ${t.team.name}${t.project ? `, about ${t.project.name}` : ''}. ${t.words}`,
    ...t.messages.flatMap((m) => ['', ...message(m, t)]),
    ...quotes(t),
  ];
  if (t.notSent) out.push('', `Not sent: ${t.notSent.why}`, ...lines(t.notSent.text));
  if (plan) out.push(...planLines(plan, t, command));
  else if (draft?.state === 'writing') out.push('', 'Your MyPi is writing a draft.');
  if (draft?.state === 'ready') {
    out.push(
      '',
      // After an answer that went by itself, a draft is more to say (STEP3 A3b).
      t.state === 'answered'
        ? 'Your MyPi answered this. You may want to add (only you see this):'
        : 'Your draft (only you see this):',
      ...lines(draft.text),
    );
    for (const { path, text } of draft.copied)
      out.push(`  It holds ${text.split('\n').length} lines copied from ${path}.`);
    if (draft.used.length || draft.page) out.push('  It read:');
    if (draft.page) out.push('    your page');
    for (const u of draft.used)
      out.push(
        `    ${u.private ? 'private' : 'shared'}, ${[u.project, day(u.at)].filter(Boolean).join(', ')}: ${truncate(withoutHidden(u.text.replace(/\s+/g, ' ')), 160)}`,
      );
    for (const path of draft.files) out.push(`    ${path}`);
    out.push(
      ...(draft.names.length
        ? [
            `  ${t.with.name} would read under it:`,
            ...draft.names.map((s) => `    ${sourceWords(s, 'your')}`),
          ]
        : []),
      `  Send it as it is: \`${command} team reply ${shortId(t.id)} --draft\`.`,
    );
  }
  if (t.needsYou)
    out.push(
      ...(plan ? [] : ['']),
      `Answer${plan ? ' instead' : ''}: \`${command} team reply ${shortId(t.id)} "…"\`.`,
    );
  return out;
}

const terminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
/**
 * The commands. Asking works from anywhere. A request for work, an answer and a draft are the
 * person's, at a terminal: a teammate's words may have reached the agent that runs the command, and an
 * agent has no tool for them either.
 */
export async function threadCli(sub: string, cli: Cli, atTerminal: () => boolean = terminal) {
  const { flags, command } = cli;
  const usage = (text: string) => new UserError(`Usage: ${command} team ${text}`);
  const personOnly = (what: string) => {
    if (!atTerminal())
      throw new UserError(
        `Only you ${what}, in a terminal.`,
        `Run \`${command} team ${sub}\` there, or open ${sub === 'request' ? 'People' : 'Today'} with \`${command} ui\`.`,
      );
  };
  const [first, ...rest] = flags.positionals;
  const text = rest.join(' ');
  const about = {
    ...(cli.flag('project') ? { project: cli.flag('project') } : {}),
    ...(cli.flag('team') ? { team: cli.flag('team') } : {}),
  };
  switch (sub) {
    case 'ask': {
      if (!first || !text) throw usage('ask NAME "QUESTION" [--project NAME]');
      const { id, person, sent } = await cli.call<{ id: string; person: string; sent?: boolean }>(
        '/threads/ask',
        { person: first, question: text, ...about },
      );
      // Without a server nobody answers within a minute. It is said, and the terminal is free again soon.
      const down = sent === false;
      if (!flags.json)
        cli.out(`Asking ${person}'s MyPi${down ? '. Your server does not answer right now' : ''}…`);
      // In short turns: after Ctrl-C the question stays asked, and the service soon knows that nobody
      // waits here, so the answer comes as an alert.
      let t: ThreadView;
      const until = Date.now() + (down ? ASK_TURN : ASK_WAIT) * 1000;
      do {
        const wait = Math.min(ASK_TURN, Math.max(1, (until - Date.now()) / 1000));
        t = await cli.call<ThreadView>('/threads/read', { id, wait }, 30_000);
      } while (t.state === 'waiting' && !t.notSent && Date.now() < until);
      // Read here, by the person: no page says again that it was answered.
      if (atTerminal() && t.state === 'answered') await cli.call('/threads/seen', { id });
      return cli.emit(flags, t, () => askedLines(t));
    }
    case 'request': {
      if (!first || !text) throw usage('request NAME "WHAT TO DO" [--project NAME]');
      personOnly('ask for work');
      const asked = await cli.call<{ id: string; person: string; sent: boolean }>(
        '/threads/request',
        { person: first, text, ...about },
      );
      return cli.emit(flags, asked, () => [
        asked.sent
          ? `Sent to ${asked.person}, who decides before anything starts.`
          : `It goes to ${asked.person} when your server answers.`,
        `Follow it with \`${command} team thread ${shortId(asked.id)}\`, or in Today.`,
      ]);
    }
    case 'threads': {
      const { threads } = await cli.call<{ threads: ThreadItem[] }>('/threads/list', {
        all: flags.values.has('all'),
      });
      // Whether there is a draft is for the person's own eyes.
      const shown = atTerminal() ? threads : threads.map(({ draft: _draft, ...t }) => t);
      return cli.emit(flags, shown, () =>
        threads.length
          ? threads.flatMap((t) => [
              `${shortId(t.id)}  ${t.mine ? `you → ${t.with.name}` : `${t.with.name} → you`}  ${ago(t.updated)}  ${truncate(withoutHidden(t.title), 70)}`,
              `             ${t.words}${atTerminal() && t.draft === 'ready' ? (hasLook(t) ? ' You may want to add something.' : ` A ${t.kind === 'work' ? 'plan' : 'draft'} is ready.`) : ''}`,
            ])
          : flags.values.has('all')
            ? [`No threads yet. Ask a teammate: \`${command} team ask NAME "…"\`.`]
            : [`Nothing open. \`${command} team threads --all\` lists every thread.`],
      );
    }
    case 'thread': {
      if (!first) throw usage('thread ID');
      const own = atTerminal();
      const t = await cli.call<ThreadPage | ThreadView>(own ? '/threads/get' : '/threads/read', {
        id: first,
      });
      if (own) await cli.call('/threads/seen', { id: t.id });
      // A request to you has a plan in place of a draft.
      const plan =
        own && t.kind === 'work' && !t.mine
          ? await cli.call<RequestView>('/threads/plan', { id: t.id })
          : null;
      return cli.emit(flags, plan ? { ...t, plan } : t, () => threadLines(t, command, plan));
    }
    case 'start':
    case 'decline': {
      if (!first) throw usage(sub === 'start' ? 'start ID' : 'decline ID ["WHY"]');
      personOnly(sub === 'start' ? 'start work' : 'decline a request');
      const t = await cli.call<ThreadPage>('/threads/get', { id: first });
      if (t.kind !== 'work' || t.mine)
        throw new UserError('That is no request for work that came to you.');
      return sub === 'start' ? startCli(cli, t) : declineCli(cli, t, text);
    }
    case 'reply': {
      const draft = flags.values.has('draft');
      if (!first || (draft ? !!text : !text)) throw usage('reply ID "TEXT", or reply ID --draft');
      personOnly('answer a teammate');
      const { sent } = await cli.call<{ sent: boolean }>(
        draft ? '/threads/send' : '/threads/reply',
        { id: first, ...(draft ? {} : { text }) },
      );
      return cli.emit(flags, { sent }, () =>
        sent ? 'Sent.' : 'It goes when your server answers.',
      );
    }
  }
  throw usage('ask|request|threads|thread|reply|start|decline');
}
